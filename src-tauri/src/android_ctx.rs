//! Android JavaVM + application `Context`, captured once at startup.
//!
//! tao 0.35 stores the Android context in its own statics and no longer populates the
//! `ndk_context` global, so `ndk_context::android_context()` panics here — and a panic
//! across the `Java_..._ipc` JNI boundary (no-unwind) aborts the whole process (SIGABRT).
//! Instead `VoltiusKeychain.nativeInit(context)` (called from `MainActivity.onCreate`,
//! after the native lib is loaded) hands us the Context, from which we derive the VM.
//!
//! Any JNI consumer (keychain store, ANDROID_ID machine fingerprint) goes through
//! [`with_env`] rather than touching `ndk_context`.

use std::sync::{Mutex, OnceLock};

use jni::errors::LogErrorAndDefault;
use jni::objects::{JClass, JObject, JString, JValue};
use jni::refs::Global;
use jni::strings::JNIString;
use jni::{jni_sig, jni_str, Env, EnvUnowned, JavaVM};
use tokio::sync::oneshot;

struct AndroidCtx {
    vm: JavaVM,
    context: Global<JObject<'static>>,
    class_loader: Global<JObject<'static>>,
}

// JavaVM and Global are both Send + Sync, so this is too.
static CTX: OnceLock<AndroidCtx> = OnceLock::new();
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn set_app(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
}

pub fn app() -> Option<&'static tauri::AppHandle> {
    APP.get()
}

/// Runs the body of a JNI native method. An error is logged, never thrown into Java, and a
/// panic is caught before it can cross the no-unwind JNI boundary.
pub fn native<'local, T: Default + 'local>(
    env: &mut EnvUnowned<'local>,
    body: impl FnOnce(&mut Env<'local>) -> Result<T, jni::errors::Error>,
) -> T {
    env.with_env(body).resolve::<LogErrorAndDefault>()
}

/// JNI entry point for `VoltiusKeychain.nativeInit(context)`. Idempotent; stores the VM and
/// a global ref to the application Context. Named for the Kotlin class that declares the
/// `external fun`, but the captured context serves all native consumers.
#[no_mangle]
pub extern "system" fn Java_com_voltius_app_VoltiusKeychain_nativeInit<'local>(
    mut env: EnvUnowned<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
) {
    native(&mut env, |env| {
        let vm = env.get_java_vm()?;
        let global = env.new_global_ref(&context)?;
        // Capture the app class loader: native (async-command) threads attach with only the
        // system class loader, whose FindClass can't see app dex classes (see `load_class`).
        let loader = env
            .call_method(
                &context,
                jni_str!("getClassLoader"),
                jni_sig!("()Ljava/lang/ClassLoader;"),
                &[],
            )?
            .l()?;
        let class_loader = env.new_global_ref(&loader)?;
        let _ = CTX.set(AndroidCtx {
            vm,
            context: global,
            class_loader,
        });
        Ok(())
    })
}

/// Run `f` with an attached `Env` and the application `Context`. Returns `Err` (never
/// panics) if `nativeInit` hasn't run or the attach fails. On a Java exception, describes it
/// to logcat, clears it so the VM stays usable, and names it in the error.
pub fn with_env<T>(
    op: &str,
    f: impl FnOnce(&mut Env<'_>, &JObject<'static>) -> Result<T, jni::errors::Error>,
) -> Result<T, String> {
    let ctx = CTX
        .get()
        .ok_or_else(|| format!("{op}: android context not initialized (nativeInit not called)"))?;
    // The exception is read inside the attachment: on leaving it jni clears whatever is pending.
    let outcome = ctx
        .vm
        .attach_current_thread(|env| -> Result<Result<T, String>, jni::errors::Error> {
            Ok(
                f(env, ctx.context.as_obj()).map_err(|e| match take_java_exception(env) {
                    Some(thrown) => format!("{op}: {thrown}"),
                    None => format!("{op}: {e}"),
                }),
            )
        })
        .map_err(|e| format!("{op}: attach: {e}"))?;
    outcome
}

/// Clears the pending Java exception and renders it with its causes.
fn take_java_exception(env: &mut Env<'_>) -> Option<String> {
    if !env.exception_check() {
        return None;
    }
    let thrown = env.exception_occurred();
    env.exception_describe();
    env.exception_clear();
    let mut current: JObject = thrown?.into();
    let mut parts = Vec::new();
    for _ in 0..4 {
        match throwable_text(env, &current) {
            Some(text) => parts.push(text),
            None => break,
        }
        let cause = env
            .call_method(
                &current,
                jni_str!("getCause"),
                jni_sig!("()Ljava/lang/Throwable;"),
                &[],
            )
            .and_then(|v| v.l());
        match cause {
            Ok(next) if !next.is_null() && !env.is_same_object(&next, &current).unwrap_or(true) => {
                current = next;
            }
            _ => break,
        }
    }
    env.exception_clear();
    (!parts.is_empty()).then(|| parts.join(", caused by: "))
}

fn throwable_text(env: &mut Env<'_>, thrown: &JObject) -> Option<String> {
    let text = env
        .call_method(
            thrown,
            jni_str!("toString"),
            jni_sig!("()Ljava/lang/String;"),
            &[],
        )
        .and_then(|v| v.l())
        .ok()?;
    let text = env.cast_local::<JString>(text).ok()?;
    let text = text.try_to_string(env).ok()?;
    Some(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// A `String` returned from Java, `None` when it is null.
pub fn opt_string(
    env: &mut Env<'_>,
    obj: JObject<'_>,
) -> Result<Option<String>, jni::errors::Error> {
    if obj.is_null() {
        return Ok(None);
    }
    let text = env.cast_local::<JString>(obj)?;
    Ok(Some(text.try_to_string(env)?))
}

/// Resolve an app class by dotted binary name (e.g. `com.voltius.app.VoltiusDownloads`) via
/// the application class loader captured at `nativeInit`. Use this instead of
/// `env.find_class`/`call_static_method(<str>, ..)` from threads Rust attaches itself (async
/// Tauri commands run on tokio workers), where the default `FindClass` only sees the system
/// class loader and raises `ClassNotFoundException` for app classes.
pub fn load_class<'a>(
    env: &mut Env<'a>,
    dotted_name: &str,
) -> Result<JClass<'a>, jni::errors::Error> {
    let ctx = CTX.get().ok_or(jni::errors::Error::JavaException)?;
    let name = env.new_string(dotted_name)?;
    let cls = env
        .call_method(
            ctx.class_loader.as_obj(),
            jni_str!("loadClass"),
            jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"),
            &[(&name).into()],
        )?
        .l()?;
    env.cast_local::<JClass>(cls)
}

/// Call a static `(Z)V` method on an app class (dotted name), resolved via [`load_class`]. Logs a
/// warning instead of failing: these are fire-and-forget UI nudges from Tauri commands.
pub fn call_static_bool(class: &str, method: &str, value: bool) {
    let args = [JValue::Bool(value)];
    let res = with_env(method, |env, _ctx| {
        let cls = load_class(env, class)?;
        env.call_static_method(&cls, JNIString::from(method), jni_sig!("(Z)V"), &args)?
            .v()
    });
    if let Err(e) = res {
        log::warn!("{class}.{method}: {e}");
    }
}

pub struct PickSlot(Mutex<Option<oneshot::Sender<Option<String>>>>);

impl PickSlot {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    // `class` must expose a static `launchPicker(): Boolean` and later call back into `fulfil`.
    pub async fn pick(&self, what: &str, class: &str) -> Result<Option<String>, String> {
        let (tx, rx) = oneshot::channel();
        *self.0.lock().unwrap() = Some(tx);
        let launched = with_env(what, |env, _ctx| {
            let cls = load_class(env, class)?;
            env.call_static_method(&cls, jni_str!("launchPicker"), jni_sig!("()Z"), &[])?
                .z()
        });
        if !matches!(launched, Ok(true)) {
            let _ = self.0.lock().unwrap().take();
            launched?;
            return Err(format!("could not open the {what} (app not in foreground)"));
        }
        rx.await.map_err(|_| format!("{what} cancelled"))
    }

    pub fn fulfil(&self, env: &mut Env<'_>, value: &JString) {
        let val = if value.is_null() {
            None
        } else {
            value.try_to_string(env).ok()
        };
        if let Some(tx) = self.0.lock().unwrap().take() {
            let _ = tx.send(val);
        }
    }
}
