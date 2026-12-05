use crate::android_ctx::with_env;
use jni::objects::JObject;
use jni::refs::Global;
use std::sync::{Mutex, MutexGuard};

static MULTICAST_LOCK: Mutex<Option<Global<JObject<'static>>>> = Mutex::new(None);

fn held() -> MutexGuard<'static, Option<Global<JObject<'static>>>> {
    super::lock(&MULTICAST_LOCK)
}

pub fn acquire_multicast_lock() -> Result<(), String> {
    let mut held = held();
    if held.is_some() {
        return Ok(());
    }
    let lock = with_env("multicast lock acquire", |env, ctx| {
        let service = env.new_string("wifi")?;
        let wifi = env
            .call_method(
                ctx,
                jni::jni_str!("getSystemService"),
                jni::jni_sig!("(Ljava/lang/String;)Ljava/lang/Object;"),
                &[(&service).into()],
            )?
            .l()?;
        let tag = env.new_string("voltius-lan-sync")?;
        let lock = env
            .call_method(
                &wifi,
                jni::jni_str!("createMulticastLock"),
                jni::jni_sig!("(Ljava/lang/String;)Landroid/net/wifi/WifiManager$MulticastLock;"),
                &[(&tag).into()],
            )?
            .l()?;
        env.call_method(
            &lock,
            jni::jni_str!("setReferenceCounted"),
            jni::jni_sig!("(Z)V"),
            &[false.into()],
        )?;
        env.call_method(&lock, jni::jni_str!("acquire"), jni::jni_sig!("()V"), &[])?;
        env.new_global_ref(lock)
    })?;
    *held = Some(lock);
    Ok(())
}

pub fn release_multicast_lock() {
    let Some(lock) = held().take() else {
        return;
    };
    let released = with_env("multicast lock release", |env, _ctx| {
        env.call_method(
            lock.as_obj(),
            jni::jni_str!("release"),
            jni::jni_sig!("()V"),
            &[],
        )
        .map(drop)
    });
    if let Err(e) = released {
        log::warn!("lan-sync: {e}");
    }
}
