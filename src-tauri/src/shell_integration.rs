// Per-shell setup for invisible OSC 7 emission. Used by both local PTY spawn
// (via temp rcfile + custom shell args) and remote SSH (via an exec wrapper
// script that detects the user's shell at runtime).
//
// The strategy mirrors iTerm/ghostty/kitty shell integration: rather than
// echoing setup commands into a running shell (visible), we control the
// shell's *spawn* so it starts already-hooked.

use std::path::{Path, PathBuf};

/// Private OSC emitted only by a local prompt hook when a startup command is
/// waiting. Deliberately not OSC 133;B: that means "prompt finished", and the
/// command history anchors there before the prompt has been printed.
pub const PROMPT_READY_MARKER: &[u8] = b"\x1b]7770;voltius-ready\x07";

/// Files/dirs to clean up when the session ends.
pub struct LocalIntegration {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub tempfiles: Vec<PathBuf>,
    /// Set when the local rc file was given the prompt-ready hook.
    pub prompt_marker: Option<&'static [u8]>,
}

/// Appended to the local rc file only when a startup command is waiting.
const BASH_READY_RC: &str = r##"__voltius_ready() { printf '\e]7770;voltius-ready\a'; }
case ";${PROMPT_COMMAND-};" in
  *"__voltius_ready"*) ;;
  *) PROMPT_COMMAND="${PROMPT_COMMAND:+${PROMPT_COMMAND}
}__voltius_ready" ;;
esac
"##;

const ZSH_READY_HOOKS: &str = r##"__voltius_ready() { printf '\e]7770;voltius-ready\a'; }
typeset -ag precmd_functions
(($precmd_functions[(I)__voltius_ready])) || precmd_functions+=(__voltius_ready)
"##;

const PWSH_READY_HOOK: &str = r##"$global:__voltiusReadyPrompt = $function:prompt
function global:prompt {
  $text = & $global:__voltiusReadyPrompt
  [Console]::Write([char]27 + ']7770;voltius-ready' + [char]7)
  $text
}
"##;

/// Inspect a shell path and prepare a local PTY spawn that injects OSC 7
/// emission on every prompt. Returns `Ok(None)` for shells that need no
/// injection (fish already emits OSC 7) or can't be hooked (cmd, wsl).
// Spawns a local desktop shell; Android has no local shell to hook.
#[allow(clippy::disallowed_methods)]
pub fn prepare_local(
    shell: &str,
    session_id: &str,
    prompt_ready: bool,
) -> std::io::Result<Option<LocalIntegration>> {
    let marker = prompt_ready.then_some(PROMPT_READY_MARKER);
    let with = |base: &str, extra: &str| {
        let mut script = base.to_string();
        if prompt_ready {
            script.push_str(extra);
        }
        script
    };
    let shell_name = Path::new(shell)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let temp_dir =
        crate::local::flatpak::host_visible_temp_dir().unwrap_or_else(std::env::temp_dir);

    match shell_name.as_str() {
        "bash" | "sh" => {
            let rc_path = temp_dir.join(format!("voltius-bashrc-{session_id}"));
            std::fs::write(&rc_path, with(BASH_RC, BASH_READY_RC))?;
            Ok(Some(LocalIntegration {
                program: shell.to_string(),
                // GNU bash requires long options before short options;
                // `bash -i --rcfile FILE` errors with "--: invalid option".
                args: vec![
                    "--rcfile".into(),
                    rc_path.to_string_lossy().into_owned(),
                    "-i".into(),
                ],
                env: vec![],
                tempfiles: vec![rc_path],
                prompt_marker: marker,
            }))
        }
        "zsh" => {
            let zdotdir = temp_dir.join(format!("voltius-zdotdir-{session_id}"));
            std::fs::create_dir_all(&zdotdir)?;
            std::fs::write(zdotdir.join(".zshenv"), with(ZSH_ZSHENV, ZSH_READY_HOOKS))?;
            let orig = std::env::var("ZDOTDIR")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_default();
            Ok(Some(LocalIntegration {
                program: shell.to_string(),
                args: vec!["-l".into(), "-i".into()],
                env: vec![
                    ("ZDOTDIR".into(), zdotdir.to_string_lossy().into_owned()),
                    ("ZDOTDIR_ORIG".into(), orig),
                ],
                tempfiles: vec![zdotdir],
                prompt_marker: marker,
            }))
        }
        "pwsh" | "powershell" => {
            let script_path = temp_dir.join(format!("voltius-pwsh-{session_id}.ps1"));
            std::fs::write(&script_path, with(PWSH_SCRIPT, PWSH_READY_HOOK))?;
            Ok(Some(LocalIntegration {
                program: shell.to_string(),
                args: vec![
                    "-NoExit".into(),
                    "-File".into(),
                    script_path.to_string_lossy().into_owned(),
                ],
                env: vec![],
                tempfiles: vec![script_path],
                prompt_marker: marker,
            }))
        }
        "cmd" => {
            // cmd's PROMPT command supports $E (escape) and $P (cwd with
            // backslashes). We emit OSC 7 via the prompt directly — no
            // function hook needed. $E\ is ESC + backslash = ST terminator.
            let bat_path = temp_dir.join(format!("voltius-cmd-{session_id}.bat"));
            std::fs::write(&bat_path, CMD_BAT)?;
            Ok(Some(LocalIntegration {
                program: shell.to_string(),
                args: vec!["/k".into(), bat_path.to_string_lossy().into_owned()],
                env: vec![],
                tempfiles: vec![bat_path],
                prompt_marker: None,
            }))
        }
        "wsl" => {
            // wsl.exe spawns the user's default WSL distro. The WSL wrapper
            // differs from the SSH one only in its printf format: paths are
            // emitted with host=wsl.localhost and the distro as the first
            // path segment so the frontend can build a UNC path that
            // Windows' fs API can read (`\\wsl.localhost\<distro>\path`).
            // The rcfile lives inside the WSL filesystem; no Windows-side
            // temp files.
            Ok(Some(LocalIntegration {
                program: shell.to_string(),
                args: vec!["--".into(), "sh".into(), "-c".into(), wsl_exec_command()],
                env: vec![],
                tempfiles: vec![],
                prompt_marker: None,
            }))
        }
        // fish already emits OSC 7 on every prompt. Unknown shells fall
        // through with no integration.
        _ => Ok(None),
    }
}

/// Best-effort cleanup. Files may already be gone if user wiped /tmp.
pub fn cleanup(tempfiles: &[PathBuf]) {
    for p in tempfiles {
        if p.is_dir() {
            let _ = std::fs::remove_dir_all(p);
        } else {
            let _ = std::fs::remove_file(p);
        }
    }
}

// D (last exit status) and A (prompt start) ride on the OSC 7 printf, so each
// prompt is still one write and nothing touches PS1.
macro_rules! pwd_fn {
    ($lead_fmt:literal, $lead_args:literal, $url:literal, $host:literal) => {
        concat!(
            r##"__voltius_pwd() { printf '"##,
            $lead_fmt,
            r##"\e]133;D;%s\a\e]133;A\a\e]7;"##,
            $url,
            r##"\a' "##,
            $lead_args,
            r##""$?" ""##,
            $host,
            r##"" "$PWD"; }
"##
        )
    };
}

// PS0 is bash's only pre-exec point that needs no DEBUG trap; bash < 4.4
// ignores it, so those hosts send no C.
macro_rules! bash_hooks {
    ($url:literal, $host:literal) => {
        concat!(
            // zsh's PROMPT_SP: readline assumes column 0. Skipped until bash knows COLUMNS,
            // which checkwinsize keeps fresh.
            pwd_fn!(
                r##"%b%*s%b"##,
                r##""${COLUMNS:+\e[7m%\e[m}" "$((${COLUMNS:-1}-1))" '' "${COLUMNS:+\r\e[K}" "##,
                $url,
                $host
            ),
            r##"case ";${PROMPT_COMMAND-};" in
  *";__voltius_pwd;"*) ;;
  *) PROMPT_COMMAND="__voltius_pwd${PROMPT_COMMAND:+;${PROMPT_COMMAND}}" ;;
esac
shopt -s checkwinsize
PS0='\e]133;C\a'"${PS0-}"
__voltius_pwd 2>/dev/null
"##
        )
    };
}

// --rcfile skips bash's own startup files, so replay the login chain: PS1 and
// profile-driven welcome text live there.
macro_rules! bash_login_chain {
    () => {
        r##"if [ -r /etc/profile ]; then . /etc/profile; fi
if [ -r "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"
elif [ -r "$HOME/.bash_login" ]; then . "$HOME/.bash_login"
elif [ -r "$HOME/.profile" ]; then . "$HOME/.profile"
else
  [ -r /etc/bash.bashrc ] && . /etc/bash.bashrc
  [ -r "$HOME/.bashrc" ] && . "$HOME/.bashrc"
fi
"##
    };
}

macro_rules! zsh_hooks {
    ($url:literal, $host:literal) => {
        concat!(
            pwd_fn!("", "", $url, $host),
            r##"__voltius_run() { printf '\e]133;C\a'; }
typeset -ag precmd_functions preexec_functions
(($precmd_functions[(I)__voltius_pwd])) || precmd_functions+=(__voltius_pwd)
(($preexec_functions[(I)__voltius_run])) || preexec_functions+=(__voltius_run)
__voltius_pwd 2>/dev/null
"##
        )
    };
}

// .zshenv trampoline (kitty/ghostty technique): restores ZDOTDIR from
// ZDOTDIR_ORIG then sources the real .zshenv so zsh continues startup with
// the user's files. Fixes configs like zsh4humans that define functions in
// ~/.zshenv before .zshrc runs. The hooks install at .zshenv time, so rc
// files that overwrite precmd_functions or preexec_functions (instead of
// appending) drop them — accepted trade-off shared with kitty/ghostty.
macro_rules! zsh_env {
    ($url:literal, $host:literal) => {
        concat!(
            r##"if [ -n "${ZDOTDIR_ORIG-}" ]; then ZDOTDIR="$ZDOTDIR_ORIG"; else unset ZDOTDIR; fi
unset ZDOTDIR_ORIG
[ -f "${ZDOTDIR:-$HOME}/.zshenv" ] && source "${ZDOTDIR:-$HOME}/.zshenv"
"##,
            zsh_hooks!($url, $host)
        )
    };
}

// POSIX sh has no pre-exec or pre-prompt hook, so it reports the cwd only.
macro_rules! sh_hooks {
    () => {
        r##"__voltius_pwd() { printf '\033]7;file://%s%s\007' "${HOSTNAME:-}" "$PWD"; }
PS1='$(__voltius_pwd)'"${PS1:-$ }"
"##
    };
}

const BASH_RC: &str = concat!(bash_login_chain!(), bash_hooks!("file://%s%s", "$HOSTNAME"));

const ZSH_ZSHENV: &str = zsh_env!("file://%s%s", "${HOST}");

// $E = ESC, $P = path with backslashes, $G = >, $S = space. The $E\\ sequence
// is ESC + backslash = ST (string terminator), closing the OSC 7. The path
// uses backslashes; the frontend OSC handler normalizes to forward slashes.
const CMD_BAT: &str = "@echo off\r\nprompt $E]7;file://localhost/$P$E\\$P$G$S\r\n";

// PSReadLine defines PSConsoleHostReadLine only once it has loaded, so the C
// wrapper is installed from the first prompt. Every variable is set or tested
// before it is read: a profile may turn strict mode on.
const PWSH_SCRIPT: &str = r##"if (Test-Path $PROFILE) { . $PROFILE }
$global:__voltiusOldPrompt = if (Test-Path Function:\prompt) { $function:prompt } else { $null }
$global:__voltiusReadLine = $null
function global:prompt {
  $code = if ($global:?) { 0 } elseif ((Test-Path Variable:\LASTEXITCODE) -and $global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 }
  if (-not $global:__voltiusReadLine -and (Test-Path Function:\PSConsoleHostReadLine)) {
    $global:__voltiusReadLine = $function:PSConsoleHostReadLine
    function global:PSConsoleHostReadLine {
      $line = & $global:__voltiusReadLine
      if ("$line".Trim()) { [Console]::Write([char]27 + ']133;C' + [char]7) }
      $line
    }
  }
  $cwd = (Get-Location).Path -replace '\\', '/'
  $hostName = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { 'localhost' }
  [Console]::Write([char]27 + ']133;D;' + $code + [char]7 + [char]27 + ']133;A' + [char]7 + [char]27 + ']7;file://' + $hostName + '/' + $cwd + [char]7)
  if ($global:__voltiusOldPrompt) { & $global:__voltiusOldPrompt } else { "PS $cwd> " }
}
"##;

/// POSIX wrapper that detects $SHELL at runtime, writes a per-session rcfile
/// under /tmp, and execs into a hooked interactive shell. NOT invoked
/// directly — `ssh_exec_command` wraps it in a printf bootstrap so it's
/// safe to send regardless of the remote login shell's syntax (fish/csh
/// would otherwise choke on POSIX case/heredoc).
///
/// The `<&2` on every exec is load-bearing: when run via
/// `printf '…' | sh`, the inner sh's stdin is the pipe from printf. After
/// exec, the new shell would inherit that already-closed pipe and
/// immediately exit on EOF (printing "exit" and looping reconnect).
/// Duplicating stderr — which still holds the pty file description sshd
/// created — restores the real PTY.
///
/// Do NOT reopen by path (`</dev/tty`): that creates a *different* file
/// description of the tty, and sudo's `use_pty` mode (default on modern
/// Ubuntu/Debian) then fails to recognize the shell's stdin as the user's
/// terminal. Input handling splits between sudo's pty relay and the command,
/// and most keystrokes are silently lost inside `sudo -i` (a key had to be
/// pressed several times for one to register). Same reasoning as the
/// persistent wrapper's `<&2` (see `persistent_exec_command`).
///
/// The temp file leaks intentionally — /tmp is cleared on reboot, and trying
/// to rm it from inside the rcfile races with bash/zsh reading it.
///
/// No bash (busybox/dash-only host): hook a POSIX sh through an `$ENV` file.
/// Without that branch `exec bash` fails with 127 and the session loops
/// disconnect/reconnect. A login sh reads `$ENV` only after /etc/profile, which
/// may repoint it (OpenWrt: /etc/shinit), so the file replays that chain.
///
/// Comments stay out of the script itself: every byte counts against
/// `MAX_EXEC_COMMAND_LEN`.
const SSH_WRAPPER: &str = concat!(
    r##"case "$(basename "${SHELL:-/bin/sh}")" in
zsh)
  ZDOTDIR_TMP=$(mktemp -d 2>/dev/null) || exec zsh -l -i <&2
  export ZDOTDIR_ORIG="${ZDOTDIR:-$HOME}"
  cat > "$ZDOTDIR_TMP/.zshenv" <<'EOF'
"##,
    zsh_env!("file://%s%s", "${HOST}"),
    r##"EOF
  ZDOTDIR="$ZDOTDIR_TMP" exec zsh -l -i <&2
  ;;
fish)
  exec fish -l -i <&2
  ;;
*)
  if command -v bash >/dev/null 2>&1; then
  RCFILE_TMP=$(mktemp 2>/dev/null) || exec bash -l -i <&2
  cat > "$RCFILE_TMP" <<'EOF'
"##,
    bash_login_chain!(),
    bash_hooks!("file://%s%s", "$HOSTNAME"),
    r##"EOF
  exec bash --rcfile "$RCFILE_TMP" -i <&2
  else
  ENVF=$(mktemp 2>/dev/null) || exec sh -l -i <&2
  cat > "$ENVF" <<'EOF'
__voltius_env=$ENV
[ -r /etc/profile ] && . /etc/profile
[ -r "$HOME/.profile" ] && . "$HOME/.profile"
[ "${ENV-}" != "$__voltius_env" ] && [ -r "${ENV-}" ] && . "$ENV"
unset __voltius_env
"##,
    sh_hooks!(),
    r##"EOF
  ENV="$ENVF" exec sh -i <&2
  fi
  ;;
esac
"##
);

/// sshd emits the MOTD only for an interactive `shell` request, not the `exec`
/// path integration/persistence use, so reproduce it. Single quote-free line so
/// it can embed in the persist inner; respects ~/.hushlogin.
pub const MOTD_PREAMBLE: &str = "[ ! -e $HOME/.hushlogin ] && { [ -r /run/motd.dynamic ] && cat /run/motd.dynamic; [ -r /etc/motd ] && cat /etc/motd; }";

/// Build the SSH exec payload. The remote login shell (whatever it may be:
/// bash, zsh, fish, csh, dash) only needs to parse `printf '...' | sh` — a
/// syntax common to every Unix shell. The decoded POSIX wrapper then
/// runs under /bin/sh and execs into the user's actual shell with OSC 7
/// emission hooked.
///
/// `prefix` (a `cd` into the session's starting directory, or empty) runs
/// inside the decoded wrapper. Prefixing the outer payload instead would put it
/// in front of the login shell, which may be csh or fish; inside, it is /bin/sh.
pub fn ssh_exec_command(prefix: &str) -> String {
    encode_wrapper(&format!("{prefix}\n{MOTD_PREAMBLE}\n{SSH_WRAPPER}"))
}

/// Longest `exec` payload we will put on the wire. dropbear's `MAX_STRING_LEN`
/// is `MAX(MAX_CMD_LEN, 2400)` = 9000, and passing it is not a rejected request
/// but `dropbear_exit("String too long")` — the connection dies right after
/// auth succeeds (#85). Kept under that with room for the session key.
pub const MAX_EXEC_COMMAND_LEN: usize = 8192;

macro_rules! tmux_cc_versions {
    () => {
        r#"*"tmux "3.[2-9]*|*"tmux "3.[1-9][0-9]*|*"tmux "[4-9]*|*"tmux "[1-9][0-9]*"#
    };
}

pub(crate) const TMUX_CC_VERSIONS: &str = tmux_cc_versions!();

/// `F KEY` finds KEY on `-L voltius` or `-L voltius-<ver>`, leaving `$T`/`$S` for `t`; `c BIN` leaves
/// `BIN -V` in `$W`. Exact `=KEY` only where `c` passes: tmux 1.8 reads `=` as part of the name.
macro_rules! tmux_helpers {
    () => {
        concat!(
            r#"t() { "$T" -L "$S" "$@"; }
c() { W=$("$1" -V 2>/dev/null) && case $W in "#,
            tmux_cc_versions!(),
            r#") ;; *) false ;; esac; }
"#
        )
    };
}

macro_rules! tmux_copy_socket {
    () => {
        "S=voltius${T##*tmux}"
    };
}

macro_rules! tmux_find {
    () => {
        concat!(
            tmux_helpers!(),
            r#"F() {
  for T in tmux "$HOME"/.voltius/bin/tmux-*; do
    "#,
            tmux_copy_socket!(),
            r#"
    { [ "$T" = tmux ] || [ -x "$T" ]; } && { c "$T" && E== || E=; } && t has-session -t "$E$1" 2>/dev/null && return
  done
  T=
  return 1
}
"#
        )
    };
}

const TMUX_FIND: &str = tmux_find!();
pub(crate) const TMUX_HELPERS: &str = tmux_helpers!();
pub(crate) const TMUX_COPY_SOCKET: &str = tmux_copy_socket!();

/// `P` picks the tmux for a new session (empty `$T` when there is none): system tmux 3.2+,
/// else the Voltius copy 3.2+ through its `tmux-<ver>` file (named as `F` names it), else any.
const TMUX_PICK: &str = r#"P() {
  T=tmux S=voltius U=$HOME/.voltius/bin/tmux
  c tmux || { c "$U" && U=$U-${W#tmux } && [ -x "$U" ] && T=$U S=voltius${U##*tmux}; } || command -v tmux >/dev/null 2>&1 || T=
}
"#;

pub const CONTROL_MODE_MARKER: &str = "VOLTIUS_CC";

const RAW_FN: &str = r#"R() { printf '\033P1000r%s\033\\' "$1"; }"#;
const TMUX_CC_OR_RAW: &str = r#"CC=; c "$T" && CC=-CC || R "$W""#;

fn tmux_gate(session_key: &str, arms: &str) -> String {
    format!(
        r#"{TMUX_FIND}command -v tmux >/dev/null 2>&1 || [ -d "$HOME/.voltius/bin" ] || exit 0
i=0
until F {session_key}; do
  [ $i -ge 15 ] && exit 0
  sleep 1
  i=$((i+1))
done
case "$("$T" -V 2>/dev/null)" in {arms} esac
"#
    )
}

fn mode_style(colors: &crate::ssh::control_mode::TerminalColors) -> String {
    format!("fg={},bg={}", colors.selection_fg, colors.selection_bg)
}

/// Prepended to the pane command so the session shell no longer looks like it
/// is inside a multiplexer (#159). The persistence wrapper is an implementation
/// detail, but tmux exports `$TMUX` into the shell it starts, and a tmux client
/// with no `-L`/`-S` takes its socket from `$TMUX` — so a user's own `tmux ls`
/// listed Voltius's private socket instead of their sessions, and `tmux attach`
/// refused outright ("sessions should be nested with care, unset $TMUX to
/// force"). Nothing in Voltius reads these back: every control path names the
/// socket and session explicitly.
const TMUX_ENV_STRIP: &str = "unset TMUX TMUX_PANE; ";

/// screen's equivalent of [`TMUX_ENV_STRIP`]. `screen -x` inside a session
/// would otherwise join the wrapper rather than the user's own session.
const SCREEN_ENV_STRIP: &str = "unset STY WINDOW; ";

/// tmux/screen session name for a session id, sanitized to `[A-Za-z0-9_-]`.
/// Stable across reconnect so the multiplexer re-attaches the live session.
pub fn tmux_session_key(session_id: &str) -> String {
    let sanitized: String = session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("voltius_{sanitized}")
}

/// Wrap `inner` (the existing exec bootstrap) in tmux, else screen, else a
/// plain shell. `inner` must contain no double quotes: it is embedded in the
/// double-quoted multiplexer command. The outer sh's stdin is the printf
/// pipe, so the pty is re-attached with `<&2`: stderr still holds the
/// original pty file description sshd created. Re-opening the device by path
/// (`</dev/tty` or the pts path) breaks modern tmux — 3.4+ rejects
/// `/dev/tty` outright ("can't use /dev/tty"), and a fresh open of the pts
/// makes the server's redraw writes vanish, leaving a connected-but-blank
/// terminal. Duplicating the inherited description avoids both.
///
/// The screen branch first self-heals: `screen -wipe` clears `Dead ???`
/// entries left by abrupt drops, and any same-named duplicates are collapsed to
/// one server. Unlike tmux's server-serialized `new-session -A`, `screen -D -R`
/// has no name-collision protection — concurrent connects can create duplicates,
/// and once two exist `-D -R` refuses to attach ("several suitable screens"),
/// which closes the channel and feeds the reconnect loop into spawning more.
///
/// It then version-gates `truecolor on`, which only screen 5.0+ understands:
/// older screens would print `unknown command 'truecolor'`. `persistent_attach_command` needs no such
/// gate — `screen -x` joins the running server, which keeps the setting this rc
/// gave it at create time.
///
/// Create path only: session keys derive from fresh UUIDs, so `-A`/`-D -R`
/// never meet a session another device is attached to. Re-attach and
/// cross-device join go through `persistent_attach_command`.
///
/// The screen branch gives up its escape key the same way the tmux branch gives
/// up its prefix, so a user's own screen inside ours keeps `C-a` (#159 follow-up:
/// a bare `C-a d` used to detach *our* wrapper, which the app then silently
/// reconnected). screen has no `prefix None` equivalent — `escape` always names
/// some key — so it is pointed at `\377`, a byte no key produces in a UTF-8
/// terminal. The one theoretical cost is a latin-1 session where 0xFF is `ÿ`;
/// that is worth trading for a wrapper the user's own screen can nest inside.
/// Unlike the tmux prefix this needs no version gate: `escape` and octal escapes
/// long predate any screen still in use, and a screen that did reject the line
/// would simply keep its default key.
///
/// Both multiplexer configs override the outer terminal's `cnorm` (cursor
/// normal) capability to plain `\E[?25h`. xterm-256color's stock cnorm is
/// `\E[?12l\E[?25h`, and the `?12l` half is "stop cursor blinking" — xterm.js
/// maps DECRST 12 straight onto `options.cursorBlink = false`, so every
/// multiplexer redraw silently turned off the user's cursor-blink setting in
/// SSH sessions (local sessions, with no multiplexer, kept blinking). Remote
/// apps that explicitly request a blinking cursor (cvvis / DECSCUSR) still
/// work; only the implicit blink-off on redraw is dropped.
///
/// The wrapper is meant to be invisible to whatever the user runs inside it, so
/// it also gives up the prefix key: `prefix None` leaves `C-b` to the user's own
/// tmux instead of being swallowed by ours (#159). Nothing here needs a prefix —
/// the status line is off and every Voltius command addresses the session by
/// name over its `-L voltius*` socket. It is set two ways because a config file
/// is only read when the server starts: `-f` covers a cold server, and the
/// `set -g` push covers one an earlier session already left running. Both are
/// version-gated to tmux 2.1+, the first release that accepts `None` as a key.
///
/// `inner` is bound once to `$V` rather than inlined at each of the five call
/// sites. Inlining made the exec payload ~21.7 KB, over dropbear's 9000-byte
/// `MAX_STRING_LEN`, so dropbear killed the channel with "String too long" the
/// instant authentication succeeded (#85). `V="…"` is double-quoted, so `inner`
/// still expands in this outer shell exactly as when it was inlined.
///
/// tmux writes to stderr only when it cannot start (no terminfo for `$TERM`); the session
/// then falls back to a plain shell instead of closing. That shell's own status is dropped:
/// a non-zero exit means the multiplexer was killed.
pub fn persistent_exec_command(session_key: &str, inner: &str) -> String {
    let script = format!(
        r#"{raw_fn}
{find}{pick}F {key} || P
V="{inner}"
if [ -n "$T" ]; then
  V="{tmux_strip}$V"
  {tmux_cc}
  TMUX_PREFIX_NONE=
  case $W in
    *"tmux "[3-9]*|*"tmux "[1-9][0-9]*|*"tmux "2.[1-9]*)
      t set -g prefix None >/dev/null 2>&1
      TMUX_PREFIX_NONE=1 ;;
  esac
  SZ=
  Z=$(stty size <&2 2>/dev/null)
  [ -n "$CC" ] && [ -n "$Z" ] && SZ="-x ${{Z#* }} -y ${{Z% *}}"
  TMUX_CONF=$(mktemp 2>/dev/null)
  if [ -n "$TMUX_CONF" ]; then
    cat > "$TMUX_CONF" <<'EOF'
set -g status off
set -g mouse on
set -g default-terminal "xterm-256color"
set -g history-limit 50000
set -sg escape-time 0
set -g destroy-unattached off
set -ga terminal-overrides ',*:cnorm=\E[?25h:Tc'
EOF
    [ -n "$TMUX_PREFIX_NONE" ] && echo "set -g prefix None" >> "$TMUX_CONF"
  fi
  E=$(mktemp 2>/dev/null) || E=/dev/null
  "$T" -L "$S" ${{TMUX_CONF:+-f "$TMUX_CONF"}} $CC new-session -A -s {key} $SZ "$V" <&2 2>"$E"
  X=$?
  if [ $X -ne 0 ] && [ -s "$E" ]; then
    [ -n "$CC" ] && R none
    cat "$E" >&2
    rm -f "$E"
    sh -c "$V" <&2
    exit 0
  fi
  [ "$E" = /dev/null ] || rm -f "$E"
  exit $X
elif command -v screen >/dev/null 2>&1; then
  R screen
  V="{screen_strip}$V"
  screen -wipe >/dev/null 2>&1
  for d in $(screen -ls 2>/dev/null | grep -F .{key} | awk '{{print $1}}' | tail -n +2); do
    screen -S "$d" -X quit >/dev/null 2>&1
  done
  SCREEN_RC=$(mktemp 2>/dev/null)
  if [ -n "$SCREEN_RC" ]; then
    cat > "$SCREEN_RC" <<'EOF'
startup_message off
msgwait 0
msgminwait 0
vbell off
defscrollback 50000
escape \377\377
termcapinfo xterm* ti@:te@:ve=\E[?25h
EOF
    case "$(screen --version 2>/dev/null)" in
      *"Screen version "[5-9]*|*"Screen version "[1-9][0-9]*)
        echo truecolor on >> "$SCREEN_RC" ;;
    esac
    exec screen -c "$SCREEN_RC" -S {key} -D -R sh -c "$V" <&2
  fi
  exec screen -S {key} -D -R sh -c "$V" <&2
else
  R none
  exec sh -c "$V" <&2
fi
"#,
        key = session_key,
        inner = inner,
        raw_fn = RAW_FN,
        find = TMUX_FIND,
        pick = TMUX_PICK,
        tmux_strip = TMUX_ENV_STRIP,
        tmux_cc = TMUX_CC_OR_RAW,
        screen_strip = SCREEN_ENV_STRIP,
    );
    encode_wrapper(&script)
}

/// Attach-only wrapper: co-attaches a live session (tmux plain attach, screen
/// `-x` multi-display) and NEVER creates one — `persistent_probe_command` runs
/// first, so reaching the fallthrough means the session died in between; the
/// exit just closes the channel and the caller re-probes.
pub fn persistent_attach_command(session_key: &str) -> String {
    let script = format!(
        r#"{RAW_FN}
{TMUX_FIND}if F {session_key}; then
  {TMUX_CC_OR_RAW}
  exec "$T" -L "$S" $CC attach-session -t {session_key} <&2
elif command -v screen >/dev/null 2>&1; then
  R screen
  exec screen -x -S {session_key} <&2
fi
R ""
printf '\r\n[voltius] session has ended\r\n'
exit 97
"#
    );
    encode_wrapper(&script)
}

/// One-shot existence probe mirroring the wrapper's tmux-first order. Prints
/// VOLTIUS_PRESENT when the session is alive, VOLTIUS_NOMUX when the host has
/// neither multiplexer (a Voltius-installed tmux counts as one); `screen -wipe` first so a
/// dead entry doesn't read as present. VOLTIUS_STOPPING: the host is going down.
pub fn persistent_probe_command(session_key: &str) -> String {
    let script = format!(
        r#"{TMUX_FIND}{TMUX_PICK}if F {session_key}; then
  printf VOLTIUS_PRESENT
elif command -v screen >/dev/null 2>&1; then
  screen -wipe >/dev/null 2>&1
  screen -ls 2>/dev/null | grep -qF .{session_key} && printf VOLTIUS_PRESENT
elif P; [ -z "$T" ]; then
  printf VOLTIUS_NOMUX
fi
[ "$(systemctl is-system-running 2>/dev/null)" = stopping ] && printf VOLTIUS_STOPPING
true"#
    );
    encode_wrapper(&script)
}

const LEGACY_TMUX_ARMS: &str =
    r#"*"tmux "3.[01]|*"tmux "3.[01][!0-9]*) NC=1 ;; *"tmux "2.[6-9]*) ;; *) exit 0 ;;"#;

/// Legacy tmux (< 3.2) only: Enter leaves wheel-entered copy-mode, a drag keeps
/// its highlight (3.0+), and the selection takes the theme colours.
pub fn persistent_legacy_setup_command(
    session_key: &str,
    colors: Option<&crate::ssh::control_mode::TerminalColors>,
) -> String {
    let style = colors
        .map(|c| {
            format!(
                "printf '%s\\n' \"set -g mode-style '{}'\" >> \"$M\"\n",
                mode_style(c)
            )
        })
        .unwrap_or_default();
    let script = format!(
        r#"NC=
{gate}M=$(mktemp 2>/dev/null) || exit 0
for m in copy-mode copy-mode-vi; do
  printf 'bind -T %s Enter send -X cancel \; send-keys Enter\n' $m
  [ -n "$NC" ] && printf 'bind -T %s MouseDragEnd1Pane send -X copy-selection-no-clear\n' $m
done > "$M"
{style}t source-file "$M"
rm -f "$M"
"#,
        gate = tmux_gate(session_key, LEGACY_TMUX_ARMS),
    );
    encode_wrapper(&script)
}

/// tmux < 3.2 fires `client-detached` only for `detach-client`, never for a lost client.
const TTL_TMUX_VERSIONS: &str = TMUX_CC_VERSIONS;

/// `voltius_idle PID...`: every process under the pane pids is allowlisted and not running
/// (prints the shell pids). `voltius_quiet PID...`: those shells' summed utime+stime.
macro_rules! ttl_idle_check {
    () => {
        r#"unset COLUMNS
voltius_idle() {
  o=$(ps -e -o pid= -o ppid= -o stat= -o comm= -o args=) && [ -n "$o" ] || return 1
  printf '%s\n' "$o" | awk -v r="$*" '
function sh(c) { return c ~ /^(sh|bash|zsh|fish|dash|ksh|mksh|ash|tcsh|csh|busybox)$/ }
function kind(l,  a, n, i) {
  n = split(l, a, " ")
  for (i = 6; i <= n; i++) {
    if (a[i] ~ /^--(rcfile|init-file)$/) i++
    else if (a[i] ~ /^-[^-]*c/ || a[i] ~ /^--command/) return "c"
    else if (a[i] ~ /^-[^-]*s/ || a[i] !~ /^[-+]/) return "x"
  }
  return "i"
}
$1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/ || NF < 5 { bad = 1 }
{ c = $4; sub(/^-/, "", c); C[$1] = c; S[$1] = $3; L[$1] = $0; K[$2] = K[$2] " " $1 }
END {
  if (bad || !(1 in C)) exit 1
  t = split(r, Q, " ")
  if (!t) exit 1
  for (h = 1; h <= t; h++) W[h] = 1
  for (h = 1; h <= t; h++) {
    x = Q[h]
    if (!(x in C) || S[x] ~ /^R/) exit 1
    if (x in V) continue
    V[x] = 1; c = C[x]; w = 0
    if (sh(c)) {
      k = kind(L[x])
      if (k == "x" || (k == "c" && !W[h])) exit 1
      w = k == "c"
      print x
    } else if (c !~ /^(login|sudo|su|doas)$/ && c !~ /^gitstatusd/) exit 1
    m = split(K[x], z, " ")
    for (j = 1; j <= m; j++) { Q[++t] = z[j]; W[t] = w }
  }
}'
}
voltius_quiet() {
  l=$(voltius_idle "$@") || return 1
  n=0
  for p in $l; do
    f=$(cat "${VOLTIUS_PROC:-/proc}/$p/stat" 2>/dev/null) || return 1
    set -- ${f##*)}
    case "${12}:${13}" in *[!0-9:]*|:*|*:) return 1 ;; esac
    n=$((n + ${12} + ${13}))
  done
  echo $n
}
"#
    };
}

#[cfg(test)]
const TTL_IDLE_CHECK: &str = ttl_idle_check!();

/// `$1` is the session; the hook decodes it from [`TTL_REAPER_OPTION`] (see [`ttl_reaper_option`]).
/// Every failed check exits 0 without killing.
pub(crate) const TTL_REAPER: &str = concat!(
    ttl_idle_check!(),
    tmux_find!(),
    r#"K=$1
case $K in voltius_*) ;; *) exit 0 ;; esac
F "$K" || exit 0
L=$(t show -v -t "=$K:" @voltius_ttl 2>/dev/null)
case $L in ''|0?*|*[!0-9]*|??????????*) exit 0 ;; esac
voltius_held() {
  t has-session -t "=$K" 2>/dev/null &&
  [ "$(t display -p -t "=$K:" '#{session_attached}' 2>/dev/null)" = 0 ] &&
  [ "$(t show -v -t "=$K:" @voltius_ttl 2>/dev/null)" = "$L" ] &&
  { [ -z "$D" ] || [ "$(t show -v -t "=$K:" @voltius_detached_at 2>/dev/null)" = "$D" ]; }
}
voltius_now() {
  N=$(date +%s 2>/dev/null)
  case $N in ''|*[!0-9]*|????????????*) exit 0 ;; esac
}
D=
voltius_held || exit 0
voltius_now
D="$N.$$"
E=$((N + L))
t set -t "=$K:" @voltius_detached_at "$D" 2>/dev/null || exit 0
while voltius_now; [ "$N" -lt "$E" ]; do
  w=$((E - N))
  [ "$w" -le 300 ] || w=300
  sleep "$w" || exit 0
  voltius_held || exit 0
done
voltius_held || exit 0
P=$(t list-panes -s -t "=$K:" -F '#{pane_pid}' 2>/dev/null) && [ -n "$P" ] || exit 0
c=
for i in 1 2 3; do
  [ $i = 1 ] || sleep 5 || exit 0
  n=$(voltius_quiet $P) || exit 0
  [ -z "$c" ] || [ "$n" = "$c" ] || exit 0
  c=$n
done
voltius_held || exit 0
t kill-session -t "=$K" 2>/dev/null
exit 0
"#
);

/// Versioned: hooks already armed by older clients keep calling the name they were given.
pub(crate) const TTL_REAPER_OPTION: &str = "@voltius_reap1";

/// tmux 3.4 stores `$` as `\$` and `show` turns newlines into `_` outside tmux, so the
/// option holds the reaper as a printf format of printable ASCII only.
fn ttl_reaper_option() -> String {
    printf_escape(TTL_REAPER)
}

/// The reaper rejects 10+ digit TTLs; `$((now + ttl))` must not overflow.
const MAX_TTL_SECS: u64 = 999_999_999;

pub fn persistent_ttl_command(session_key: &str, ttl_secs: Option<u64>) -> String {
    let action = match ttl_secs {
        // `H` repeats F's socket-to-binary mapping in a form the hook expands when it fires.
        Some(secs) => format!(
            r#"H=tmux
[ "$S" = voltius ] || H='\"\$HOME\"/.voltius/bin/tmux'"${{S#voltius}}"
t set -g {TTL_REAPER_OPTION} {reaper} &&
t set -t ={key}: @voltius_ttl {secs} &&
t set-hook -t ={key}: client-detached 'run-shell -b "sh -c \"\$(printf \"\$('"$H -L $S"' show -gv {TTL_REAPER_OPTION})\")\" voltius-reap #{{session_name}} >/dev/null 2>&1 || :"'
"#,
            reaper = crate::ssh::exec::shell_quote(&ttl_reaper_option()),
            secs = secs.min(MAX_TTL_SECS),
            key = session_key,
        ),
        None => format!(
            r#"t set-hook -u -t ={session_key}: client-detached 2>/dev/null
t set -u -t ={session_key}: @voltius_ttl 2>/dev/null
true
"#
        ),
    };
    let gate = tmux_gate(
        session_key,
        &format!("{TTL_TMUX_VERSIONS}) ;; *) exit 0 ;;"),
    );
    encode_wrapper(&format!("{gate}{action}"))
}

pub fn legacy_mode_style_command(
    session_key: &str,
    colors: &crate::ssh::control_mode::TerminalColors,
) -> String {
    let script = format!(
        r#"{TMUX_FIND}F {session_key} && ! c "$T" && t set -g mode-style '{style}' 2>/dev/null
true"#,
        style = mode_style(colors),
    );
    encode_wrapper(&script)
}

/// One-shot exec that dumps the scrollback history of a persistent session,
/// picking the backend at runtime to mirror `persistent_exec_command`.
///
/// tmux: `capture-pane -peJ -S -50000 -E -1` — history from 50k lines back up
/// to just above the visible screen (`-E -1`), which the attach redraw repaints
/// anyway. `-p` prints to stdout, `-e` preserves SGR attributes, `-J` joins
/// wrapped lines.
///
/// screen: no stdout dump exists, so `hardcopy -h` writes the scrollback (plus
/// the live screen) to a temp file. `-X` is async — the session backend writes
/// the file — so we poll until its size settles before reading. The dump is
/// plain text (screen strips SGR) and includes the visible viewport, so
/// `head -n -<rows>` trims the last `pty_rows` lines to match tmux's `-E -1`
/// and avoid duplicating the redraw. `head -n -N` is GNU coreutils; on BSD head
/// it no-ops harmlessly (no trim).
///
/// Exits silently when the multiplexer or session is gone (host rebooted): the
/// capture is empty and the caller skips replay.
pub fn capture_history_command(session_key: &str, pty_rows: u32) -> String {
    encode_wrapper(&format!(
        r#"{find}if F {key}; then
  c "$T" && {{ printf {CONTROL_MODE_MARKER}; exit 0; }}
  t capture-pane -t {key} -peJ -S -50000 -E -1 2>/dev/null
elif command -v screen >/dev/null 2>&1; then
  f=$(mktemp 2>/dev/null) || exit 0
  screen -S {key} -X hardcopy -h "$f" 2>/dev/null
  for i in $(seq 1 15); do
    a=$(wc -c <"$f" 2>/dev/null); sleep 0.1; b=$(wc -c <"$f" 2>/dev/null)
    [ "$a" = "$b" ] && break
  done
  head -n -{rows} "$f" 2>/dev/null
  rm -f "$f"
fi
true"#,
        find = TMUX_FIND,
        key = session_key,
        rows = pty_rows,
    ))
}

/// One-shot exec that resolves the current working directory of a persistent
/// session, used to drive the SFTP panel's "follow cwd" when the multiplexer
/// swallows the shell's OSC 7: GNU screen never forwards OSC 7 to the outer
/// terminal, and tmux consumes it for `#{pane_current_path}` rather than
/// passing it through. tmux is queried directly; screen has no cwd query, so we
/// descend the session's process tree to the foreground process and read
/// `/proc/<pid>/cwd` (Linux only — screen+cwd on macOS has no /proc and is
/// unsupported). Prints the absolute path on success, nothing otherwise.
pub fn cwd_probe_command(session_key: &str) -> String {
    let script = format!(
        r#"{find}if F {key}; then
  t display-message -p -t {key} '#{{pane_current_path}}'
elif command -v screen >/dev/null 2>&1; then
  spid=$(screen -ls 2>/dev/null | grep -F .{key} | head -n1 | awk '{{print $1}}' | cut -d. -f1)
  if [ -n "$spid" ]; then
    pid=$spid
{descent}
    [ -n "$cwd" ] && printf '%s\n' "$cwd"
  fi
fi
true"#,
        find = TMUX_FIND,
        key = session_key,
        descent = SCREEN_CWD_DESCENT,
    );
    encode_wrapper(&script)
}

/// Walks from `$pid` down to the foreground process, leaving the deepest usable
/// cwd in `$cwd`. The window's wrapper sh pipes into the real shell, so the
/// interactive shell is a grandchild — the direct child keeps a stale login cwd.
/// Only directories that still exist count: `/proc/<pid>/cwd` resolves to
/// `<path> (deleted)` once the directory is unlinked, so a long-lived program
/// pinned to a since-removed directory would otherwise report a path no `cd` can
/// reach, silently landing a session duplicated from it in the home directory.
const SCREEN_CWD_DESCENT: &str = r#"cwd=""
    while :; do
      c=$(pgrep -P "$pid" 2>/dev/null | tail -n1)
      [ -n "$c" ] || c=$(ps -o pid= --ppid "$pid" 2>/dev/null | tail -n1 | tr -d ' ')
      [ -n "$c" ] || break
      pid=$c
      cur=$(readlink /proc/$pid/cwd 2>/dev/null)
      [ -n "$cur" ] && [ -d "$cur" ] && cwd=$cur
    done"#;

/// Whether a cwd reported by [`cwd_probe_command`] can be handed to a `cd`.
/// The probe's own `[ -d ]` guard drops unlinked directories, but a host whose
/// `/proc` or `readlink` behaves differently can still surface the kernel's
/// `<path> (deleted)` form; taking it would strand a duplicated session in the
/// home directory rather than keeping the last live cwd.
pub fn is_live_probe_cwd(path: &str) -> bool {
    path.starts_with('/') && !path.ends_with(" (deleted)")
}

/// Conditional kill for a shared session. Kills only when at most
/// `max_clients` clients are attached (1 when the closer's own channel is
/// still attached, 0 when it already dropped) — another device's live attach
/// must survive a local tab close. Prints VOLTIUS_KILLED on confirmed kill,
/// and also when the session is already gone (host rebooted: tombstoning it
/// is accurate). No portable client count exists for screen; the frontend's
/// manifest gate is the only protection there. Socket/server flags MUST
/// mirror `persistent_exec_command`.
pub fn persistent_kill_command(session_key: &str, max_clients: usize) -> String {
    let script = format!(
        r#"{find}K=0
if F {key}; then
  if [ "$(t list-clients -t {key} 2>/dev/null | grep -c .)" -le {max} ]; then
    t kill-session -t {key} 2>/dev/null && K=1
  fi
elif command -v screen >/dev/null 2>&1 && screen -ls 2>/dev/null | grep -qF .{key}; then
  screen -S {key} -X quit >/dev/null 2>&1 && K=1
else
  K=1
fi
[ "$K" = "1" ] && printf VOLTIUS_KILLED
true"#,
        find = TMUX_FIND,
        key = session_key,
        max = max_clients,
    );
    encode_wrapper(&script)
}

/// Client count no real session reaches; keeps the `-le` guard in
/// `persistent_kill_command` always true so a manual kill destroys the
/// multiplexer regardless of who is attached. Stays under 2^63 for POSIX `[ ]`.
const FORCE_KILL_CLIENTS: usize = 1_000_000;

/// Unconditional variant of `persistent_kill_command` for an explicit,
/// user-initiated destroy of a session this device is not attached to.
pub fn force_kill_command(session_id: &str) -> String {
    persistent_kill_command(&tmux_session_key(session_id), FORCE_KILL_CLIENTS)
}

/// Same shape as `ssh_exec_command` but encodes the WSL-flavored wrapper,
/// which emits OSC 7 with the distro name so the frontend can route the
/// panel to a `\\wsl.localhost\<distro>\` UNC path.
pub fn wsl_exec_command() -> String {
    encode_wrapper(WSL_WRAPPER)
}

pub(crate) fn encode_wrapper(script: &str) -> String {
    format!("printf '{}' | sh", printf_escape(script))
}

/// `script` as a printf format any login shell passes through unchanged, inside
/// single or double quotes. busybox builds such as OpenWrt's ship no `base64`.
fn printf_escape(script: &str) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(script.len() * 5 / 4);
    for c in script.chars() {
        if !c.is_ascii() || c.is_ascii_alphanumeric() || " -_.,:;/=+(){}[]<>|&*?#@^~".contains(c) {
            out.push(c);
        } else {
            let _ = write!(out, "\\{:03o}", c as u32);
        }
    }
    out
}

/// Container wrapper (docker exec / pct exec). Like SSH_WRAPPER, but:
///   - It must survive minimal images: bash often isn't present, so the
///     fallback is a POSIX `sh` whose `$ENV` startup file hooks OSC 7 into PS1
///     via command substitution (`$(__voltius_pwd)` re-runs every prompt and
///     emits the sequence — portable across dash and busybox ash).
///   - No `</dev/tty` is needed: it's run via `eval "$(printf …)"`, so the
///     wrapping shell keeps the container TTY on stdin and `exec sh -i`
///     inherits it directly (no pipe to escape from).
const CONTAINER_WRAPPER: &str = concat!(
    r##"if command -v bash >/dev/null 2>&1; then
  RC=$(mktemp 2>/dev/null || echo /tmp/.voltius_rc)
  cat > "$RC" <<'EOF'
[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
"##,
    bash_hooks!("file://%s%s", "$HOSTNAME"),
    r##"EOF
  exec bash --rcfile "$RC" -i
else
  ENVF=$(mktemp 2>/dev/null || echo /tmp/.voltius_env)
  cat > "$ENVF" <<'EOF'
PROMPT_COMMAND="__voltius_pwd"
"##,
    sh_hooks!(),
    r##"EOF
  ENV="$ENVF" exec sh -i
fi
"##
);

/// The argument for `sh -c '<…>'` inside a container. `eval`s the wrapper so the
/// container TTY stays on stdin. Single-quote-free, so it can be wrapped as is.
fn container_exec_payload() -> String {
    format!(
        "eval \"$(printf \"{}\")\"",
        printf_escape(CONTAINER_WRAPPER)
    )
}

/// The interactive shell `prefix` (`docker exec -it <cid>`, `pct exec <vmid> --`) enters.
pub fn container_shell(prefix: &str) -> String {
    format!("{prefix} sh -c '{}'", container_exec_payload())
}

/// WSL flavor: same structure as SSH_WRAPPER but the printf format embeds
/// the distro into the OSC 7 path. The frontend recognizes the
/// `wsl.localhost` host and constructs a UNC path Windows can read.
const WSL_WRAPPER: &str = concat!(
    r##"WSL_DISTRO_NAME="${WSL_DISTRO_NAME:-Linux}"
export WSL_DISTRO_NAME
case "$(basename "${SHELL:-/bin/sh}")" in
zsh)
  ZDOTDIR_TMP=$(mktemp -d 2>/dev/null) || exec zsh -i <&2
  export ZDOTDIR_ORIG="${ZDOTDIR:-$HOME}"
  cat > "$ZDOTDIR_TMP/.zshenv" <<'EOF'
"##,
    zsh_env!("file://wsl.localhost/%s%s", "$WSL_DISTRO_NAME"),
    r##"EOF
  ZDOTDIR="$ZDOTDIR_TMP" exec zsh -i <&2
  ;;
fish)
  exec fish -i -C 'function __voltius_wsl_pwd --on-event fish_prompt; printf "\e]7;file://wsl.localhost/%s%s\a" "$WSL_DISTRO_NAME" "$PWD"; end' <&2
  ;;
*)
  RCFILE_TMP=$(mktemp 2>/dev/null) || exec bash -i <&2
  cat > "$RCFILE_TMP" <<'EOF'
[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc"
"##,
    bash_hooks!("file://wsl.localhost/%s%s", "$WSL_DISTRO_NAME"),
    r##"EOF
  exec bash --rcfile "$RCFILE_TMP" -i <&2
  ;;
esac
"##
);

#[cfg(test)]
#[allow(clippy::disallowed_methods)]
mod tests {
    use super::*;

    fn bootstrap_format(cmd: &str) -> &str {
        cmd.strip_prefix("printf '")
            .and_then(|s| s.strip_suffix("' | sh"))
            .expect("bootstrap shape")
    }

    fn decode_bootstrap(cmd: &str) -> String {
        unescape_printf(bootstrap_format(cmd))
    }

    fn unescape_printf(escaped: &str) -> String {
        let mut out = String::new();
        let mut rest = escaped;
        while let Some(i) = rest.find('\\') {
            out.push_str(&rest[..i]);
            out.push(u8::from_str_radix(&rest[i + 1..i + 4], 8).unwrap() as char);
            rest = &rest[i + 4..];
        }
        out.push_str(rest);
        out
    }

    #[test]
    fn session_key_sanitizes_unsafe_chars() {
        assert_eq!(tmux_session_key("abc-123"), "voltius_abc-123");
        assert_eq!(tmux_session_key("a.b:c d"), "voltius_a_b_c_d");
    }

    #[test]
    fn persistent_wrapper_embeds_inner_and_all_branches() {
        let inner = ssh_exec_command("");
        let cmd = persistent_exec_command("voltius_s1", &inner);
        let script = decode_bootstrap(&cmd);
        assert!(script.contains(TMUX_FIND));
        assert!(script.contains(TMUX_PICK));
        assert!(script.contains("F voltius_s1 || P\n"));
        assert!(script.contains("new-session -A -s voltius_s1"));
        // Shared sessions: creating must never detach another device's client.
        assert!(!script.contains(" -D -s"));
        assert!(script.contains("command -v screen"));
        assert!(script.contains("screen -S voltius_s1"));
        assert!(script.contains("screen -c"));
        assert!(script.contains(r#"echo truecolor on >> "$SCREEN_RC""#));
        assert!(script.contains(r#"*"Screen version "[5-9]*"#));
        // #159: the pane shell must not inherit multiplexer env, or the user's
        // own tmux talks to our socket and refuses to attach.
        assert!(script.contains(&format!(r#"V="{TMUX_ENV_STRIP}$V""#)));
        assert!(script.contains(&format!(r#"V="{SCREEN_ENV_STRIP}$V""#)));
        // #159: C-b belongs to whatever the user runs inside, not to us. Set on
        // both a cold server (via -f) and one left running by a past session.
        assert!(script.contains("t set -g prefix None"));
        assert!(script.contains(r#"echo "set -g prefix None" >> "$TMUX_CONF""#));
        assert!(script.contains(r#"*"tmux "2.[1-9]*"#));
        // #159 follow-up: screen's escape key belongs to whatever runs inside,
        // pointed at a byte no key produces rather than a real chord.
        assert!(script.contains(r"escape \377\377"));
        // Self-heal: wipe dead entries and collapse same-named duplicates so
        // -D -R can't fail into the "several suitable screens" reconnect loop.
        assert!(script.contains("screen -wipe"));
        assert!(script.contains("grep -F .voltius_s1"));
        assert!(script.contains("-X quit"));
        assert!(script.contains("msgwait 0"));
        // cnorm/ve stripped of ?12l so multiplexer redraws don't disable the
        // user's cursor-blink setting (xterm.js maps DECRST 12 to blink off).
        assert!(script.contains("cnorm=\\E[?25h"));
        assert!(script.contains(r"set -ga terminal-overrides ',*:cnorm=\E[?25h:Tc'"));
        assert!(script.contains("ti@:te@:ve=\\E[?25h"));
        assert!(!inner.contains('"'));
        assert!(script.contains(&inner));
    }

    fn exec_script() -> String {
        decode_bootstrap(&persistent_exec_command(
            "voltius_s1",
            &ssh_exec_command(""),
        ))
    }

    fn attach_script() -> String {
        decode_bootstrap(&persistent_attach_command("voltius_s1"))
    }

    #[test]
    fn screen_branch_reports_screen() {
        assert!(
            exec_script().contains("elif command -v screen >/dev/null 2>&1; then\n  R screen\n")
        );
        assert!(attach_script().contains("then\n  R screen\n  exec screen -x"));
    }

    #[test]
    fn old_tmux_branch_reports_version() {
        let reports = r#"CC=; c "$T" && CC=-CC || R "$W""#;
        assert!(exec_script().contains(reports));
        assert!(attach_script().contains(reports));
        assert!(TMUX_FIND.contains(r#"c() { W=$("$1" -V 2>/dev/null) && "#));
        assert!(exec_script().contains(r"R() { printf '\033P1000r%s\033\\' "));
    }

    /// `F voltius_k || P` on a host whose system tmux prints `system` (none when empty) and
    /// whose `~/.voltius/bin/tmux` is `copy`; `session_on` is the socket holding voltius_k.
    #[cfg(unix)]
    fn picked(system: &str, copy: &str, session_on: &str) -> String {
        use std::os::unix::fs::{symlink, PermissionsExt};
        use std::sync::atomic::{AtomicUsize, Ordering};
        static RUN: AtomicUsize = AtomicUsize::new(0);
        let dir = ttl_scratch(&format!("pick-{}", RUN.fetch_add(1, Ordering::Relaxed)));
        let (bin, home) = (dir.join("bin"), dir.join("h o"));
        let copies = home.join(".voltius/bin");
        let fake = |v: &str| {
            format!("#!/bin/sh\n[ \"$1\" = -V ] && {{ {v}; exit; }}\n[ \"$2\" = \"$ON\" ] && [ \"$3\" = has-session ]\n")
        };
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&copies).unwrap();
        if !system.is_empty() {
            fake_bin_path(&bin, &[("tmux", &fake(&format!("echo '{system}'")))]);
        }
        let target = match copy {
            "" => None,
            "dangling" => Some("tmux-9.9"),
            "3.1" => Some("tmux-3.1"),
            _ => Some("tmux-3.8"),
        };
        let reports = match copy {
            "" | "dangling" => None,
            "fails" => Some("false"),
            "3.1" => Some("echo 'tmux 3.1'"),
            "mismatch" => Some("echo 'tmux 3.9'"),
            _ => Some("echo 'tmux 3.8'"),
        };
        if let (Some(target), Some(reports)) = (target, reports) {
            fake_bin_path(&copies, &[(target, &fake(reports))]);
            if copy == "noexec" {
                let mode = std::fs::Permissions::from_mode(0o644);
                std::fs::set_permissions(copies.join(target), mode).unwrap();
            }
        }
        if let Some(target) = target {
            symlink(target, copies.join("tmux")).unwrap();
        }
        let out = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!(
                "{TMUX_FIND}{TMUX_PICK}F voltius_k || P\nprintf '%s|%s' \"${{T#$HOME}}\" \"${{T:+$S}}\""
            ))
            .env("PATH", &bin)
            .env("HOME", &home)
            .env("ON", session_on)
            .output()
            .expect("sh runs");
        let _ = std::fs::remove_dir_all(&dir);
        String::from_utf8(out.stdout).unwrap()
    }

    #[cfg(unix)]
    const VERSIONED: &str = "/.voltius/bin/tmux-3.8|voltius-3.8";

    #[test]
    fn exec_prefers_voltius_copy_when_system_tmux_too_old() {
        let script = exec_script();
        let copy = script.find("U=$HOME/.voltius/bin/tmux").unwrap();
        assert!(copy < script.find("elif command -v screen").unwrap());
        assert!(TMUX_PICK.contains(
            r#"c tmux || { c "$U" && U=$U-${W#tmux } && [ -x "$U" ] && T=$U S=voltius${U##*tmux}; }"#
        ));
        #[cfg(unix)]
        {
            assert_eq!(picked("tmux 3.4", "3.8", ""), "tmux|voltius");
            assert_eq!(picked("tmux 3.0a", "3.8", ""), VERSIONED);
            assert_eq!(picked("", "3.8", ""), VERSIONED);
            assert_eq!(picked("", "", ""), "|");
        }
    }

    #[test]
    fn dangling_voltius_tmux_is_skipped() {
        assert!(TMUX_PICK.contains(r#"[ -x "$U" ] && T=$U"#));
        assert!(TMUX_FIND.contains(r#"c() { W=$("$1" -V 2>/dev/null) && case $W in "#));
        assert!(TMUX_FIND.contains(r#"{ [ "$T" = tmux ] || [ -x "$T" ]; } && { c "$T""#));
        #[cfg(unix)]
        {
            for copy in ["dangling", "noexec", "fails", "3.1", "mismatch"] {
                assert_eq!(picked("tmux 3.0a", copy, ""), "tmux|voltius", "{copy}");
            }
            assert_eq!(picked("", "dangling", ""), "|");
            assert_eq!(picked("", "mismatch", ""), "|");
            assert_eq!(picked("", "noexec", "voltius-3.8"), "|");
        }
    }

    #[test]
    fn attach_searches_versioned_sockets() {
        let key = "voltius_s1";
        for script in [
            attach_script(),
            decode_bootstrap(&persistent_probe_command(key)),
            decode_bootstrap(&persistent_kill_command(key, 1)),
            decode_bootstrap(&cwd_probe_command(key)),
            decode_bootstrap(&capture_history_command(key, 40)),
            decode_bootstrap(&persistent_legacy_setup_command(key, None)),
            decode_bootstrap(&legacy_mode_style_command(key, &test_colors())),
            decode_bootstrap(&persistent_ttl_command(key, None)),
            TTL_REAPER.to_string(),
        ] {
            assert!(script.contains(TMUX_FIND), "{script}");
            assert!(!script.contains("tmux -L voltius"), "{script}");
        }
        assert!(TMUX_FIND.contains(r#"for T in tmux "$HOME"/.voltius/bin/tmux-*; do"#));
        assert!(TMUX_FIND.contains("S=voltius${T##*tmux}\n"));
        #[cfg(unix)]
        {
            assert_eq!(picked("tmux 3.4", "3.8", "voltius-3.8"), VERSIONED);
            assert_eq!(picked("", "3.8", "voltius-3.8"), VERSIONED);
        }
    }

    #[cfg(unix)]
    #[test]
    fn create_keeps_a_session_on_the_socket_it_already_lives_on() {
        assert_eq!(picked("tmux 3.0a", "3.8", "voltius"), "tmux|voltius");
        assert_eq!(picked("tmux 3.4", "3.8", "voltius-3.8"), VERSIONED);
    }

    #[test]
    fn no_mux_branch_reports_none() {
        assert!(exec_script().contains("else\n  R none\n  exec sh -c"));
        assert!(attach_script().contains("fi\nR \"\"\n"));
        assert!(!attach_script().contains("R none"));
    }

    #[test]
    fn ssh_wrapper_reproduces_motd() {
        let decoded = decode_bootstrap(&ssh_exec_command(""));
        assert!(decoded.contains("/run/motd.dynamic"));
        assert!(decoded.contains("/etc/motd"));
        assert!(decoded.contains(".hushlogin"));
        // Quote-free so it can also be embedded in the persist inner.
        assert!(!MOTD_PREAMBLE.contains('"'));
    }

    #[test]
    fn ssh_wrapper_runs_the_cd_prefix_before_the_shell() {
        let decoded = decode_bootstrap(&ssh_exec_command("cd '/srv/app' 2>/dev/null; "));
        let cd = decoded
            .find("cd '/srv/app'")
            .expect("prefix is in the wrapper");
        // Inside the decoded /bin/sh wrapper, and before it execs the login shell.
        assert!(cd < decoded.find(SSH_WRAPPER).unwrap());
        assert!(!decode_bootstrap(&ssh_exec_command("")).contains("cd '"));
    }

    fn bootstrap_payloads() -> Vec<String> {
        let key = tmux_session_key("s1");
        vec![
            ssh_exec_command("cd '/srv/app' 2>/dev/null; "),
            persistent_exec_command(&key, &ssh_exec_command("")),
            persistent_attach_command(&key),
            persistent_probe_command(&key),
            persistent_legacy_setup_command(&key, Some(&test_colors())),
            legacy_mode_style_command(&key, &test_colors()),
            capture_history_command(&key, 40),
            cwd_probe_command(&key),
            force_kill_command("s1"),
            wsl_exec_command(),
            persistent_ttl_command(&key, Some(86400)),
            persistent_ttl_command(&key, None),
        ]
    }

    #[test]
    fn bootstrap_escapes_survive_any_login_shell_quoting() {
        let mut escaped: Vec<String> = bootstrap_payloads()
            .iter()
            .map(|cmd| bootstrap_format(cmd).to_string())
            .collect();
        escaped.push(printf_escape(CONTAINER_WRAPPER));
        for e in escaped {
            for bad in ['\'', '"', '$', '`', '!', '%', '\n', '\t'] {
                assert!(!e.contains(bad), "{bad:?} must be octal-escaped");
            }
            for (i, _) in e.match_indices('\\') {
                assert!(
                    e.as_bytes()[i + 1..i + 4]
                        .iter()
                        .all(|b| (b'0'..=b'7').contains(b)),
                    "backslash must open a three-digit octal escape"
                );
            }
        }
        assert!(!container_exec_payload().contains('\''));
    }

    #[cfg(unix)]
    #[test]
    fn bootstrap_decodes_with_plain_sh_printf() {
        for cmd in bootstrap_payloads() {
            let printf = cmd.strip_suffix(" | sh").unwrap();
            let out = std::process::Command::new("sh")
                .arg("-c")
                .arg(printf)
                .output()
                .expect("sh runs");
            assert_eq!(
                String::from_utf8(out.stdout).unwrap(),
                decode_bootstrap(&cmd)
            );
        }
    }

    #[test]
    fn persistent_attach_joins_without_stealing_or_creating() {
        let script = decode_bootstrap(&persistent_attach_command("voltius_s1"));
        assert!(script.contains(&format!("{TMUX_FIND}if F voltius_s1; then")));
        assert!(script.contains("attach-session -t voltius_s1"));
        // Co-attach: never detach the other device, never create a session.
        assert!(!script.contains("new-session"));
        assert!(!script.contains("-D"));
        assert!(script.contains("screen -x -S voltius_s1"));
        // Re-attach over the stderr pty (`<&2`); modern tmux rejects `</dev/tty`.
        assert!(script.contains("<&2"));
    }

    #[test]
    fn persistent_probe_detects_both_multiplexers() {
        let script = decode_bootstrap(&persistent_probe_command("voltius_s1"));
        assert!(script.contains(&format!("{TMUX_FIND}{TMUX_PICK}if F voltius_s1; then")));
        // No multiplexer means none a new session could use, the Voltius copy included.
        assert!(script.contains("elif P; [ -z \"$T\" ]; then\n  printf VOLTIUS_NOMUX"));
        // Dead screen entries must not read as present (attach -x would fail).
        assert!(script.contains("screen -wipe"));
        assert!(script.contains("grep -qF .voltius_s1"));
        assert!(script.contains("VOLTIUS_PRESENT"));
        assert!(script.contains("VOLTIUS_NOMUX"));
        assert!(script.trim_end().ends_with("true"));
    }

    #[cfg(unix)]
    #[test]
    fn persistent_probe_reports_a_host_that_is_shutting_down() {
        let dir = ttl_scratch("stopping");
        let path = fake_bin_path(
            &dir.join("bin"),
            &[
                ("tmux", "#!/bin/sh\n[ \"$1\" = -V ] && echo 'tmux 3.4'\n"),
                ("systemctl", "#!/bin/sh\necho \"$STATE\"\n"),
            ],
        );
        for (state, stopping) in [("stopping", true), ("running", false), ("degraded", false)] {
            let out = std::process::Command::new("sh")
                .arg("-c")
                .arg(decode_bootstrap(&persistent_probe_command("voltius_s1")))
                .env("PATH", &path)
                .env("HOME", &dir)
                .env("STATE", state)
                .output()
                .expect("sh runs");
            let out = String::from_utf8_lossy(&out.stdout).into_owned();
            assert_eq!(out.contains("VOLTIUS_STOPPING"), stopping, "{state}: {out}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn test_colors() -> crate::ssh::control_mode::TerminalColors {
        crate::ssh::control_mode::TerminalColors {
            fg: "#101820".into(),
            bg: "#fafaf0".into(),
            selection_fg: "#101820".into(),
            selection_bg: "#c8d0e0".into(),
        }
    }

    #[test]
    fn persistent_wrapper_attaches_in_control_mode_on_tmux_3_2_and_later() {
        let script = decode_bootstrap(&persistent_exec_command(
            "voltius_s1",
            &ssh_exec_command(""),
        ));
        assert!(script.contains(&format!("case $W in {TMUX_CC_VERSIONS})")));
        assert!(script.contains(TMUX_CC_OR_RAW));
        assert!(script.contains("Z=$(stty size <&2 2>/dev/null)"));
        assert!(script.contains(r#"[ -n "$CC" ] && [ -n "$Z" ] && SZ="-x ${Z#* } -y ${Z% *}""#));
        assert!(script.contains(
            r#""$T" -L "$S" ${TMUX_CONF:+-f "$TMUX_CONF"} $CC new-session -A -s voltius_s1 $SZ "$V" <&2 2>"$E""#
        ));
    }

    #[test]
    fn persistent_wrapper_falls_back_to_a_shell_when_tmux_cannot_start() {
        let script = exec_script();
        let run = script
            .find(r#"new-session -A -s voltius_s1 $SZ "$V" <&2 2>"$E""#)
            .unwrap();
        let failed = script
            .find(r#"if [ $X -ne 0 ] && [ -s "$E" ]; then"#)
            .unwrap();
        let shell = script[failed..]
            .find("sh -c \"$V\" <&2\n    exit 0")
            .unwrap()
            + failed;
        let screen = script.find("elif command -v screen").unwrap();
        assert!(run < failed && shell < screen, "{script}");
        assert!(script[failed..shell].contains(r#"[ -n "$CC" ] && R none"#));
        assert!(script[shell..screen].contains("exit $X"));
    }

    #[test]
    fn every_branch_but_control_mode_announces_raw_output() {
        for script in [exec_script(), attach_script()] {
            let reports = script
                .lines()
                .map(str::trim_start)
                .filter(|l| l.starts_with("R ") || l.contains(" || R "))
                .count();
            assert_eq!(reports, 3, "{script}");
            assert!(script.contains(r#"c "$T" && CC=-CC || R "$W""#));
        }
    }

    #[test]
    fn persistent_attach_uses_control_mode_on_tmux_3_2_and_later() {
        let script = attach_script();
        assert!(script.contains(TMUX_CC_VERSIONS));
        assert!(script.contains(r#"exec "$T" -L "$S" $CC attach-session -t voltius_s1 <&2"#));
    }

    #[test]
    fn capture_history_defers_to_the_control_mode_sync() {
        let cmd = decode_bootstrap(&capture_history_command("voltius_s1", 40));
        let marker = cmd.find("printf VOLTIUS_CC").expect("marker");
        assert!(marker < cmd.find("capture-pane").unwrap());
        assert!(cmd.contains(TMUX_CC_VERSIONS));
    }

    #[test]
    fn legacy_setup_only_touches_tmux_below_3_2() {
        let script = decode_bootstrap(&persistent_legacy_setup_command(
            "voltius_s1",
            Some(&test_colors()),
        ));
        assert!(script.contains(LEGACY_TMUX_ARMS));
        assert!(script.contains(&format!("{TMUX_FIND}command -v tmux")));
        assert!(script.contains("until F voltius_s1; do"));
        assert!(script.contains(r#"case "$("$T" -V 2>/dev/null)" in"#));
        assert!(
            script.contains(r"printf 'bind -T %s Enter send -X cancel \; send-keys Enter\n' $m")
        );
        assert!(script.contains("MouseDragEnd1Pane send -X copy-selection-no-clear"));
        assert!(script.contains("set -g mode-style 'fg=#101820,bg=#c8d0e0'"));
        assert!(script.contains(r#"t source-file "$M""#));
        let plain = decode_bootstrap(&persistent_legacy_setup_command("voltius_s1", None));
        assert!(!plain.contains("mode-style"));
    }

    #[cfg(unix)]
    #[test]
    fn legacy_setup_sorts_tmux_versions() {
        for (version, arm) in [
            ("3.0a", "nc=1"),
            ("3.1", "nc=1"),
            ("3.1c", "nc=1"),
            ("2.9a", "nc="),
            ("3.2", ""),
            ("3.10", ""),
            ("3.10a", ""),
            ("3.11", ""),
            ("2.5", ""),
        ] {
            let out = std::process::Command::new("sh")
                .arg("-c")
                .arg(format!(
                    "NC=\ncase 'tmux {version}' in {LEGACY_TMUX_ARMS} esac\necho nc=$NC"
                ))
                .output()
                .expect("sh runs");
            assert_eq!(
                String::from_utf8_lossy(&out.stdout).trim(),
                arm,
                "{version}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn find_matches_the_exact_session_where_tmux_can() {
        const PREFIX_TMUX: &str = r#"#!/bin/sh
[ "$1" = -V ] && { echo "$TV"; exit; }
[ "$3" = has-session ] || exit 1
case $EXACT$5 in
  1=*) [ "$LIVE" = "${5#=}" ] ;;
  *) case $LIVE in "$5"*) ;; *) exit 1 ;; esac ;;
esac
"#;
        let dir = ttl_scratch("exact");
        let path = fake_bin_path(&dir.join("bin"), &[("tmux", PREFIX_TMUX)]);
        for (version, exact, live, found) in [
            ("tmux 1.8", "", "voltius_k", true),
            ("tmux 3.1c", "", "voltius_k", true),
            ("tmux 3.4", "1", "voltius_k", true),
            ("tmux 3.4", "1", "voltius_k2", false),
            ("tmux 3.10", "1", "voltius_k2", false),
        ] {
            let ok = std::process::Command::new("sh")
                .arg("-c")
                .arg(format!("{TMUX_FIND}F voltius_k"))
                .env("PATH", &path)
                .env("HOME", &dir)
                .env("TV", version)
                .env("EXACT", exact)
                .env("LIVE", live)
                .status()
                .expect("sh runs")
                .success();
            assert_eq!(ok, found, "{version} {live}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_mode_style_skips_control_mode_hosts() {
        let script = decode_bootstrap(&legacy_mode_style_command("voltius_s1", &test_colors()));
        assert!(script.starts_with(TMUX_FIND));
        assert!(script.contains(
            r#"F voltius_s1 && ! c "$T" && t set -g mode-style 'fg=#101820,bg=#c8d0e0'"#
        ));
    }

    #[test]
    fn persistent_kill_is_conditional_and_reports() {
        let key = tmux_session_key("s1");
        let attached = decode_bootstrap(&persistent_kill_command(&key, 1));
        let detached = decode_bootstrap(&persistent_kill_command(&key, 0));
        // Kill only when no client beyond the closer's own is attached.
        assert!(attached.contains("-le 1"));
        assert!(detached.contains("-le 0"));
        assert!(attached.contains(&format!("{TMUX_FIND}K=0\nif F voltius_s1; then")));
        assert!(attached.contains("t list-clients -t voltius_s1"));
        assert!(attached.contains("t kill-session -t voltius_s1"));
        assert!(attached.contains("screen -S voltius_s1 -X quit"));
        // Confirmed kill (or already gone) prints the sentinel for the tombstone.
        assert!(attached.contains("VOLTIUS_KILLED"));
        assert!(attached.trim_end().ends_with("true"));
    }

    #[test]
    fn force_kill_command_ignores_attached_clients() {
        let decoded = decode_bootstrap(&force_kill_command("s1"));
        // Unconditional: the client-count guard uses the force threshold.
        assert!(decoded.contains("-le 1000000"));
        assert!(decoded.contains("t kill-session -t voltius_s1"));
        assert!(decoded.contains("screen -S voltius_s1 -X quit"));
        assert!(decoded.contains("VOLTIUS_KILLED"));
    }

    #[test]
    fn persistent_wrapper_keeps_pty_redirects() {
        let inner = ssh_exec_command("");
        let cmd = persistent_exec_command("voltius_s1", &inner);
        let script = decode_bootstrap(&cmd);
        // The multiplexer re-attaches over the stderr pty (`<&2`), not `/dev/tty`.
        assert!(script.contains("<&2"));
        assert!(script.contains("exec sh -c \"$V\" <&2"));
        assert!(script.contains(&format!("V=\"{}\"", inner)));
    }

    #[test]
    fn ssh_wrapper_zsh_uses_zshenv_trampoline() {
        let decoded = decode_bootstrap(&ssh_exec_command(""));
        assert!(
            decoded.contains("$ZDOTDIR_TMP/.zshenv"),
            "SSH wrapper zsh branch must write .zshenv, got:\n{decoded}"
        );
        assert!(
            !decoded.contains("$ZDOTDIR_TMP/.zshrc"),
            "SSH wrapper must not write .zshrc, got:\n{decoded}"
        );
        assert!(
            decoded.contains("ZDOTDIR=\"$ZDOTDIR_ORIG\""),
            "SSH wrapper must restore ZDOTDIR from ZDOTDIR_ORIG, got:\n{decoded}"
        );
        assert!(
            decoded.contains("${ZDOTDIR:-$HOME}/.zshenv"),
            "SSH wrapper must source real .zshenv, got:\n{decoded}"
        );
        assert!(
            !decoded.contains("${ZDOTDIR_ORIG}/.zshrc"),
            "SSH wrapper must not manually source user .zshrc, got:\n{decoded}"
        );
        assert!(
            decoded.contains("file://%s%s") && decoded.contains("${HOST}"),
            "SSH wrapper must use HOST-based OSC 7 printf, got:\n{decoded}"
        );
    }

    #[test]
    fn wsl_wrapper_zsh_uses_zshenv_trampoline() {
        let decoded = decode_bootstrap(&wsl_exec_command());
        assert!(
            decoded.contains("$ZDOTDIR_TMP/.zshenv"),
            "WSL wrapper zsh branch must write .zshenv, got:\n{decoded}"
        );
        assert!(
            !decoded.contains("$ZDOTDIR_TMP/.zshrc"),
            "WSL wrapper must not write .zshrc, got:\n{decoded}"
        );
        assert!(
            decoded.contains("ZDOTDIR=\"$ZDOTDIR_ORIG\""),
            "WSL wrapper must restore ZDOTDIR from ZDOTDIR_ORIG, got:\n{decoded}"
        );
        assert!(
            decoded.contains("${ZDOTDIR:-$HOME}/.zshenv"),
            "WSL wrapper must source real .zshenv, got:\n{decoded}"
        );
        assert!(
            !decoded.contains("${ZDOTDIR_ORIG}/.zshrc"),
            "WSL wrapper must not manually source user .zshrc, got:\n{decoded}"
        );
        assert!(
            decoded.contains("wsl.localhost"),
            "WSL wrapper must keep wsl.localhost printf, got:\n{decoded}"
        );
    }

    #[test]
    fn capture_history_dumps_tmux_history_excluding_visible_screen() {
        let cmd = decode_bootstrap(&capture_history_command("voltius_s1", 40));
        assert!(cmd.contains("t capture-pane -t voltius_s1"));
        // History only: from 50k lines back (-S) to just above the visible
        // screen (-E -1) so the live redraw after attach doesn't duplicate.
        assert!(cmd.contains("-S -50000"));
        assert!(cmd.contains("-E -1"));
        // -p print to stdout, -e keep SGR colors, -J join wrapped lines.
        assert!(cmd.contains("-peJ"));
        // Only run tmux when the session actually exists on the socket.
        assert!(cmd.contains(&format!("{TMUX_FIND}if F voltius_s1; then")));
        // Missing multiplexer/session must not error the channel.
        assert!(cmd.contains("2>/dev/null"));
        assert!(cmd.trim_end().ends_with("true"));
    }

    #[test]
    fn cwd_probe_queries_tmux_and_descends_screen_proc() {
        let script = decode_bootstrap(&cwd_probe_command("voltius_s1"));
        // tmux: query pane_current_path on our private socket/session.
        assert!(script.contains(&format!("{TMUX_FIND}if F voltius_s1; then")));
        assert!(script.contains("t display-message -p -t voltius_s1 '#{pane_current_path}'"));
        // screen has no cwd query: find the server pid, descend the process
        // tree, and read /proc/<pid>/cwd.
        assert!(script.contains("screen -ls"));
        assert!(script.contains("grep -F .voltius_s1"));
        assert!(script.contains("pgrep -P"));
        assert!(script.contains("ps -o pid= --ppid"));
        assert!(script.contains("readlink /proc/$pid/cwd"));
        // Track the last readable cwd so wrapper shells (stale login cwd) and
        // transient/dead leaves don't win over the real interactive shell, and
        // only count directories that still exist.
        assert!(script.contains("[ -n \"$cur\" ] && [ -d \"$cur\" ] && cwd=$cur"));
        // Never errors the channel; ends clean for the caller's read loop.
        assert!(script.contains("2>/dev/null"));
        assert!(script.trim_end().ends_with("true"));
    }

    /// The descent run for real against a three-level process tree whose deepest
    /// process sits in a directory that is then removed under it: `/proc/<pid>/cwd`
    /// starts resolving to `<path> (deleted)`, and reporting that would send a
    /// duplicated session's `cd` somewhere it can never reach.
    #[cfg(target_os = "linux")]
    #[test]
    fn descent_ignores_a_descendant_whose_directory_was_removed() {
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};

        fn descend(start: u32) -> String {
            let out = Command::new("sh")
                .arg("-c")
                .arg(format!(
                    "pid={start}\n{SCREEN_CWD_DESCENT}\nprintf '%s' \"$cwd\""
                ))
                .output()
                .expect("descent runs");
            String::from_utf8_lossy(&out.stdout).into_owned()
        }

        let root = std::env::temp_dir().join(format!("voltius-descent-{}", std::process::id()));
        let live = root.join("live");
        let doomed = root.join("doomed");
        std::fs::create_dir_all(&live).unwrap();
        std::fs::create_dir_all(&doomed).unwrap();

        // start -> shell in `live` -> sleep in `doomed`, mirroring screen's
        // wrapper -> interactive shell -> foreground program.
        let mut start = Command::new("sh")
            .arg("-c")
            .arg(format!(
                "sh -c 'cd \"{live}\"; sh -c \"cd \\\"{doomed}\\\"; exec sleep 30\"'\n:",
                live = live.display(),
                doomed = doomed.display(),
            ))
            .process_group(0)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("tree spawns");

        // The tree comes up asynchronously; it is fully built once the descent
        // reaches the deepest process. Reaching it is also what makes the rest
        // of this test meaningful.
        let mut built = false;
        for _ in 0..100 {
            if descend(start.id()) == doomed.to_string_lossy() {
                built = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }

        let result = if built {
            std::fs::remove_dir(&doomed).unwrap();
            Some(descend(start.id()))
        } else {
            None
        };

        // `process_group(0)` made the child its own group leader, so one signal
        // reaps the whole tree. `--` keeps the negative pgid out of kill's flags.
        let _ = Command::new("kill")
            .arg("--")
            .arg(format!("-{}", start.id()))
            .status();
        let _ = start.wait();
        let _ = std::fs::remove_dir_all(&root);

        assert!(built, "descent never reached the deepest process");
        // The removed directory is skipped, so the shell's live cwd stands.
        assert_eq!(result.unwrap(), live.to_string_lossy());
    }

    #[test]
    fn probe_cwd_must_be_an_absolute_live_path() {
        assert!(is_live_probe_cwd("/home/user/project"));
        // The kernel's marker for an unlinked directory — no `cd` can reach it.
        assert!(!is_live_probe_cwd("/home/user/worktrees/gone (deleted)"));
        // Probe output when the multiplexer or session is missing.
        assert!(!is_live_probe_cwd(""));
        assert!(!is_live_probe_cwd("screen: command not found"));
    }

    #[test]
    fn capture_history_falls_back_to_screen_hardcopy() {
        let cmd = decode_bootstrap(&capture_history_command("voltius_s1", 40));
        // screen has no stdout dump; hardcopy -h writes scrollback to a temp file.
        assert!(cmd.contains("screen -S voltius_s1 -X hardcopy -h"));
        // Trim the live viewport (pty_rows) so the attach redraw isn't duplicated.
        assert!(cmd.contains("head -n -40"));
        // Gated behind screen availability, after the tmux branch.
        assert!(cmd.contains("elif command -v screen >/dev/null 2>&1; then"));
    }

    #[test]
    fn prepare_local_zsh_writes_zshenv() {
        let session_id = format!("test-zshenv-{}", std::process::id());
        let result = prepare_local("/bin/zsh", &session_id, false).expect("prepare_local failed");
        let integration = result.expect("expected Some(LocalIntegration) for zsh");

        let zdotdir = integration
            .env
            .iter()
            .find(|(k, _)| k == "ZDOTDIR")
            .map(|(_, v)| std::path::PathBuf::from(v))
            .expect("ZDOTDIR env var not set");

        let zshenv_path = zdotdir.join(".zshenv");
        assert!(
            zshenv_path.exists(),
            ".zshenv must be written at {zshenv_path:?}"
        );
        assert!(
            !zdotdir.join(".zshrc").exists(),
            ".zshrc must not be written, got it at {:?}",
            zdotdir.join(".zshrc")
        );

        let content = std::fs::read_to_string(&zshenv_path).expect("failed to read .zshenv");
        assert!(
            content.contains("${ZDOTDIR:-$HOME}/.zshenv"),
            ".zshenv must source real .zshenv, got:\n{content}"
        );
        assert!(
            content.contains("ZDOTDIR=\"$ZDOTDIR_ORIG\""),
            ".zshenv must restore ZDOTDIR, got:\n{content}"
        );

        cleanup(&integration.tempfiles);
        assert!(!zdotdir.exists(), "cleanup must remove temp dir");
    }

    #[test]
    fn prompt_ready_marker_is_only_in_local_scripts_when_asked() {
        let id = format!("test-ready-{}", std::process::id());
        let plain = prepare_local("/bin/zsh", &id, false)
            .unwrap()
            .expect("zsh integration");
        assert_eq!(plain.prompt_marker, None);
        let dir = plain
            .env
            .iter()
            .find(|(k, _)| k == "ZDOTDIR")
            .map(|(_, v)| std::path::PathBuf::from(v))
            .unwrap();
        assert!(!std::fs::read_to_string(dir.join(".zshenv"))
            .unwrap()
            .contains("7770"));
        cleanup(&plain.tempfiles);

        let ready = prepare_local("/bin/zsh", &format!("{id}-z"), true)
            .unwrap()
            .expect("zsh integration");
        assert_eq!(ready.prompt_marker, Some(PROMPT_READY_MARKER));
        let dir = ready
            .env
            .iter()
            .find(|(k, _)| k == "ZDOTDIR")
            .map(|(_, v)| std::path::PathBuf::from(v))
            .unwrap();
        let script = std::fs::read_to_string(dir.join(".zshenv")).unwrap();
        assert!(script.contains("7770;voltius-ready"), "{script}");
        cleanup(&ready.tempfiles);

        for shell in ["/bin/bash", "pwsh"] {
            let shell_id = format!("{id}-{}", shell.trim_start_matches('/').replace('/', "-"));
            let integration = prepare_local(shell, &shell_id, true).unwrap().unwrap();
            assert_eq!(integration.prompt_marker, Some(PROMPT_READY_MARKER));
            let path = integration
                .args
                .iter()
                .find(|a| a.contains(&shell_id) && std::path::Path::new(a).exists())
                .expect("script path in args");
            assert!(std::fs::read_to_string(path)
                .unwrap()
                .contains("7770;voltius-ready"));
            cleanup(&integration.tempfiles);
        }
    }

    #[test]
    fn bash_ready_hook_survives_a_trailing_semicolon_in_prompt_command() {
        let available = std::process::Command::new("bash")
            .arg("--version")
            .output()
            .is_ok_and(|out| out.status.success());
        if !available {
            return;
        }
        use std::io::Write as _;
        use std::process::{Command, Stdio};
        let rc_path =
            std::env::temp_dir().join(format!("voltius-ready-bash-{}", uuid::Uuid::new_v4()));
        let script = format!(
            "{}\n{}",
            bash_hooks!("file://%s%s", "$HOSTNAME"),
            BASH_READY_RC
        );
        std::fs::write(&rc_path, script).unwrap();
        let rc_arg = rc_path.to_string_lossy().replace('\\', "/");
        let mut child = Command::new("bash")
            .args(["--rcfile", &rc_arg, "-i"])
            .env("PROMPT_COMMAND", "true; ")
            .env("PS1", "$ ")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("bash starts");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"true\nexit\n")
            .unwrap();
        let out = child.wait_with_output().unwrap();
        let _ = std::fs::remove_file(&rc_path);
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(text.contains("7770;voltius-ready"), "{text:?}");
        assert!(text.contains("133;D;"), "{text:?}");
        assert!(!text.contains("syntax error"), "{text:?}");
    }

    #[test]
    fn pwsh_ready_hook_preserves_the_failed_command_status() {
        if std::process::Command::new("pwsh")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "exit 0",
            ])
            .status()
            .is_err()
        {
            return;
        }
        let id = uuid::Uuid::new_v4();
        let script = format!(
            r#"$PROFILE = Join-Path ([IO.Path]::GetTempPath()) 'voltius-no-profile-{id}.ps1'
{PWSH_SCRIPT}
{PWSH_READY_HOOK}
$global:LASTEXITCODE = 0
Get-Item -ErrorAction SilentlyContinue -Path (Join-Path ([IO.Path]::GetTempPath()) 'voltius-missing-{id}') | Out-Null
prompt | Out-Null
"#
        );
        let out = std::process::Command::new("pwsh")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &script,
            ])
            .output()
            .expect("pwsh runs");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(text.contains("7770;voltius-ready"), "{text:?}");
        assert!(text.contains("133;D;1"), "{text:?}");
        assert!(!text.contains("133;D;0"), "{text:?}");
    }

    #[test]
    fn prepare_local_bash_passes_long_option_before_short() {
        // GNU bash rejects a `--long` option that appears after a short option
        // (`bash -i --rcfile FILE` => "bash: --: invalid option"). The rcfile
        // long option must come before `-i`.
        let session_id = format!("test-bashrc-{}", std::process::id());
        let integration = prepare_local("/usr/bin/bash", &session_id, false)
            .expect("prepare_local failed")
            .expect("expected Some(LocalIntegration) for bash");

        let rcfile_pos = integration
            .args
            .iter()
            .position(|a| a == "--rcfile")
            .expect("--rcfile arg missing");
        let i_pos = integration
            .args
            .iter()
            .position(|a| a == "-i")
            .expect("-i arg missing");
        assert!(
            rcfile_pos < i_pos,
            "--rcfile must precede -i, got args: {:?}",
            integration.args
        );

        cleanup(&integration.tempfiles);
    }

    #[test]
    fn wrappers_reattach_pty_via_stderr_not_dev_tty() {
        // Reopening the tty by path (`</dev/tty`) yields a *different* file
        // description that sudo's `use_pty` relay fails to recognize, silently
        // losing most keystrokes inside `sudo -i`. Duplicating stderr (`<&2`)
        // keeps sshd's original pty fd. Mirrors `persistent_exec_command`.
        for (name, wrapper) in [("SSH_WRAPPER", SSH_WRAPPER), ("WSL_WRAPPER", WSL_WRAPPER)] {
            assert!(
                wrapper.contains("<&2"),
                "{name} must re-attach the pty via `<&2`"
            );
            assert!(
                !wrapper.contains("</dev/tty"),
                "{name} must not reopen the tty by path (`</dev/tty`) — it breaks sudo -i"
            );
        }
    }

    #[test]
    fn bash_and_zsh_wrappers_carry_prompt_marks() {
        let container = unescape_printf(&printf_escape(CONTAINER_WRAPPER));
        for script in [
            BASH_RC.to_string(),
            ZSH_ZSHENV.to_string(),
            decode_bootstrap(&ssh_exec_command("")),
            decode_bootstrap(&wsl_exec_command()),
            container,
        ] {
            assert!(script.contains(r"\e]133;D;%s\a\e]133;A\a\e]7;file://"));
            assert!(script.contains(r"\e]133;C\a"));
        }
        assert!(BASH_RC.contains("PS0="));
        assert!(ZSH_ZSHENV.contains("preexec_functions+=(__voltius_run)"));
        assert!(!BASH_RC.contains("133;B"));
        assert!(!ZSH_ZSHENV.contains("133;B"));
        assert!(!PWSH_SCRIPT.contains("133;B"));
        assert!(!sh_hooks!().contains("133;"));
        assert!(PWSH_SCRIPT.contains("']133;D;' + $code"));
        assert!(PWSH_SCRIPT.contains("']133;C'"));
        assert!(!BASH_RC.contains("7770"));
        assert!(!PWSH_SCRIPT.contains("7770"));
    }

    #[cfg(target_os = "linux")]
    fn run_hooked(shell_command: &str, hooks: &str, rc_name: &str, input: &str) -> String {
        static RUN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "voltius-marks-{}-{}",
            std::process::id(),
            RUN.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(rc_name), hooks).unwrap();
        let out = std::process::Command::new("sh")
            .arg("-c")
            .arg(format!("printf '{input}' | {shell_command} 2>&1"))
            .env("RC_DIR", &dir)
            .output()
            .expect("sh runs");
        let _ = std::fs::remove_dir_all(&dir);
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[cfg(target_os = "linux")]
    fn prompt_marks(shell_command: &str, hooks: &str, rc_name: &str) -> Vec<String> {
        run_hooked(shell_command, hooks, rc_name, "true\\nfalse\\n\\n")
            .split("\x1b]133;")
            .skip(1)
            .filter_map(|rest| rest.split('\x07').next().map(str::to_string))
            .collect()
    }

    // One D;A pair from the rc's own call, then per line: C when a command
    // ran, and the D/A that reports it. The empty line re-reports the last status.
    #[cfg(target_os = "linux")]
    const EXPECTED_MARKS: [&str; 12] = [
        "D;0", "A", "D;0", "A", "C", "D;0", "A", "C", "D;1", "A", "D;1", "A",
    ];

    #[cfg(target_os = "linux")]
    #[test]
    fn bash_hooks_mark_each_command() {
        let marks = prompt_marks(
            r#"bash --rcfile "$RC_DIR/rc" -i"#,
            bash_hooks!("file://%s%s", "$HOSTNAME"),
            "rc",
        );
        assert_eq!(marks, EXPECTED_MARKS);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bash_prompt_starts_on_a_fresh_line_after_unterminated_output() {
        let run = |columns: &str| {
            run_hooked(
                &format!(r#"env {columns} bash --rcfile "$RC_DIR/rc" -i"#),
                bash_hooks!("file://%s%s", "$HOSTNAME"),
                "rc",
                "printf x\\n",
            )
        };
        let sized = run("COLUMNS=10");
        assert!(
            sized.contains("x\x1b[7m%\x1b[m         \r\x1b[K\x1b]133;D;0\x07"),
            "{sized:?}"
        );
        // Readline sets COLUMNS at the first prompt; only the rc's own call can lack it.
        let unknown = run("-u COLUMNS");
        let rc_call = unknown.split("\x1b]133;D").next().unwrap_or_default();
        assert!(!rc_call.contains('%'), "{unknown:?}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn zsh_hooks_mark_each_command() {
        let has_zsh = std::process::Command::new("sh")
            .args(["-c", "command -v zsh"])
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_zsh {
            return;
        }
        let marks = prompt_marks(
            r#"ZDOTDIR="$RC_DIR" zsh -i"#,
            zsh_hooks!("file://%s%s", "${HOST}"),
            ".zshenv",
        );
        assert_eq!(marks, EXPECTED_MARKS);
    }

    #[test]
    fn persistent_exec_command_fits_dropbear_max_string_len() {
        // dropbear exits the connection with "String too long" past 9000 bytes,
        // which surfaces as a hang just after auth (#85). Inlining `inner` at
        // each branch put this at ~21.7 KB against OpenWrt/ImmortalWrt routers.
        let key = tmux_session_key("0f8b1c22-4d7e-4a19-9f3b-2c6d5e8a7b41");
        for inner in [
            ssh_exec_command(""),
            format!("{MOTD_PREAMBLE}; exec ${{SHELL:-/bin/sh}} -l"),
        ] {
            let cmd = persistent_exec_command(&key, &inner);
            assert!(
                cmd.len() <= MAX_EXEC_COMMAND_LEN,
                "exec payload {} exceeds {MAX_EXEC_COMMAND_LEN}",
                cmd.len()
            );
        }
    }

    #[test]
    fn persistent_exec_command_binds_inner_once() {
        // The size fix only holds while `inner` is referenced through `$V`;
        // re-inlining it at the five branches silently restores the overflow.
        let inner = "printf voltius-inner-marker";
        let decoded = decode_bootstrap(&persistent_exec_command(&tmux_session_key("abc"), inner));
        assert_eq!(
            decoded.matches(inner).count(),
            1,
            "inner must appear once (bound to $V), got:\n{decoded}"
        );
        assert!(
            decoded.matches("\"$V\"").count() >= 5,
            "each branch uses $V"
        );
    }

    #[test]
    fn ttl_command_arms_hook_with_seconds() {
        let s = decode_bootstrap(&persistent_ttl_command("voltius_s1", Some(86400)));
        assert!(s.contains("set -t =voltius_s1: @voltius_ttl 86400 "));
        assert!(s.contains("set-hook -t =voltius_s1: client-detached"));
        assert!(s.contains(&format!("set -g {TTL_REAPER_OPTION} ")));
        assert!(s.contains(&format!("{TMUX_FIND}command -v tmux")));
        assert!(s.contains("until F voltius_s1; do"));
        assert!(!s.contains("set-hook -u"));
    }

    #[test]
    fn ttl_command_clamps_ttl_to_nine_digits() {
        let s = decode_bootstrap(&persistent_ttl_command("voltius_s1", Some(u64::MAX)));
        assert!(s.contains("@voltius_ttl 999999999 "));
    }

    #[test]
    fn ttl_command_off_disarms() {
        let s = decode_bootstrap(&persistent_ttl_command("voltius_s1", None));
        assert!(s.contains("set-hook -u -t =voltius_s1: client-detached"));
        assert!(s.contains("set -u -t =voltius_s1: @voltius_ttl"));
        assert!(!s.contains(TTL_REAPER_OPTION));
    }

    #[test]
    fn ttl_command_fits_dropbear_max_string_len() {
        let key = tmux_session_key("0f8b1c22-4d7e-4a19-9f3b-2c6d5e8a7b41");
        let len = persistent_ttl_command(&key, Some(u64::MAX)).len();
        assert!(len <= MAX_EXEC_COMMAND_LEN, "ttl payload is {len} bytes");
    }

    #[test]
    fn ttl_reaper_is_self_contained_and_never_ends_a_tmux_argument_with_a_semicolon() {
        assert!(TTL_REAPER.starts_with(TTL_IDLE_CHECK));
        assert!(TTL_REAPER.trim_end().ends_with("\nexit 0"));
        assert!(TTL_REAPER.contains(&format!("{TMUX_FIND}K=$1\n")));
        assert!(TTL_REAPER.contains("F \"$K\" || exit 0\n"));
        assert!(!TTL_REAPER.contains("$TMUX"));
    }

    #[cfg(unix)]
    fn ttl_scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("voltius-ttl-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn ps_fixture(dir: &std::path::Path, ps: &str) -> String {
        let path = dir.join("ps");
        std::fs::write(&path, format!("1 0 S init init\n{ps}")).unwrap();
        format!("cat {}", path.display())
    }

    #[cfg(unix)]
    const FAKE_PS: &str = "#!/bin/sh\nexec sh -c \"$FAKE_PS\"\n";

    #[cfg(unix)]
    fn fake_bin_path(dir: &std::path::Path, bins: &[(&str, &str)]) -> String {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        for (name, body) in bins {
            let bin = dir.join(name);
            std::fs::write(&bin, body).unwrap();
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        format!(
            "{}:{}",
            dir.display(),
            std::env::var("PATH").unwrap_or_default()
        )
    }

    #[cfg(unix)]
    fn ttl_check(ps_cmd: &str, proc_dir: &std::path::Path, call: &str) -> std::process::Command {
        let mut cmd = std::process::Command::new("sh");
        cmd.arg("-c")
            .arg(format!("{TTL_IDLE_CHECK}\n{call}"))
            .env(
                "PATH",
                fake_bin_path(&proc_dir.join("bin"), &[("ps", FAKE_PS)]),
            )
            .env("FAKE_PS", ps_cmd)
            .env("VOLTIUS_PROC", proc_dir);
        cmd
    }

    #[cfg(unix)]
    fn run_ttl_check(ps_cmd: &str, proc_dir: &std::path::Path, call: &str) -> std::process::Output {
        ttl_check(ps_cmd, proc_dir, call).output().expect("sh runs")
    }

    #[cfg(unix)]
    #[test]
    fn idle_check_classifies_process_trees() {
        let wrapper = "10 1 S bash bash -c unset TMUX TMUX_PANE; printf '\\043!/bin/sh' | sh\n";
        let rcfile = "11 10 S bash bash --rcfile /tmp/tmp.Xy12 -i\n";
        #[rustfmt::skip]
        let cases = [
            ("10 1 S -bash -bash\n".to_string(), "10", true),
            ("10 1 S sh sh -c V\n11 10 S bash bash -l\n".into(), "10", true),
            ("10 1 S bash -bash\n11 10 S sudo sudo -i\n12 11 S bash -bash\n".into(), "10", true),
            ("10 1 S zsh -zsh\n11 10 S gitstatusd-linu gitstatusd-linux-x86_64 -s 1\n".into(), "10", true),
            ("10 1 S bash -bash\n11 10 S claude claude\n".into(), "10", false),
            ("10 1 S bash -bash\n11 10 S sleep sleep 1000\n".into(), "10", false),
            ("10 1 S bash -bash\n11 10 S bash bash backup.sh\n".into(), "10", false),
            ("10 1 S bash -bash\n11 10 S sh sh -c rsync\n".into(), "10", false),
            ("10 1 S bash -bash\n11 10 S backup.sh /bin/bash ./backup.sh\n".into(), "10", false),
            ("10 1 R bash -bash\n".into(), "10", false),
            ("10 1 S bash -bash\n11 10 S sudo sudo -i\n12 11 S bash -bash\n13 12 S make make\n".into(), "10", false),
            ("99 1 S bash -bash\n".into(), "10", false),
            (format!("{wrapper}{rcfile}"), "10", true),
            (format!("{wrapper}12 10 S bash bash -c unset TMUX\n{rcfile}"), "10", true),
            (format!("{wrapper}11 10 S zsh zsh -l -i\n"), "10", true),
            (format!("{wrapper}{rcfile}12 11 S bash bash backup.sh\n"), "10", false),
            (format!("{wrapper}{rcfile}12 11 S bash bash -ic true\n"), "10", false),
            (format!("{wrapper}{rcfile}12 11 S sh sh -c V\n13 12 S bash -bash\n"), "10", false),
            (format!("{wrapper}11 10 S bash bash backup.sh\n"), "10", false),
            (format!("{wrapper}11 10 S vim vim\n"), "10", false),
            ("10 1 S bash -bash\n20 1 S bash -bash\n".into(), "10 20", true),
            ("10 1 S bash -bash\n20 1 S bash -bash\n21 20 S top top\n".into(), "10 20", false),
            ("10 1 S bash -bash\n".into(), "10 20", false),
            ("10 1 S bash -bash\n".into(), "", false),
            ("10 root 0:00 -bash\n11 root 0:00 sleep 100\n".into(), "10", false),
            ("PID PPID STAT COMMAND COMMAND\n10 1 S bash -bash\n".into(), "10", false),
            (format!("{wrapper}{rcfile}12 11 S fish fish --command=make\n"), "10", false),
            (format!("{wrapper}{rcfile}12 11 S bash bash -s\n"), "10", false),
        ];
        let dir = ttl_scratch("idle");
        for (ps, panes, idle) in &cases {
            let out = run_ttl_check(
                &ps_fixture(&dir, ps),
                &dir,
                &format!("voltius_idle {panes}"),
            );
            assert_eq!(out.status.success(), *idle, "panes {panes:?} over:\n{ps}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn idle_check_treats_unreadable_ps_as_busy() {
        let dir = ttl_scratch("ps-fail");
        for ps in [
            "false",
            "true",
            "printf 'PID USER TIME COMMAND\\n'",
            "printf '10 1 S bash -bash\\n'",
        ] {
            let out = run_ttl_check(ps, &dir, "voltius_idle 10");
            assert!(!out.status.success(), "{ps} must read as busy");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn idle_check_reads_untruncated_args_whatever_columns_says() {
        let dir = ttl_scratch("columns");
        let table = ps_fixture(&dir, "10 1 S bash -bash\n20 10 S bash bash -i -c make\n");
        let ps = format!("{table} | cut -c1-${{COLUMNS:-999}}");
        let out = ttl_check(&ps, &dir, "voltius_idle 10")
            .env("COLUMNS", "20")
            .output()
            .expect("sh runs");
        assert!(
            !out.status.success(),
            "a -c child cut off by COLUMNS must stay busy"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn quiet_check_reads_cpu_and_fails_closed() {
        let dir = ttl_scratch("quiet");
        let ps = ps_fixture(
            &dir,
            "10 1 S bash bash -c V\n11 10 S bash -bash\n12 11 S gitstatusd-linu gitstatusd\n",
        );
        let stat = |pid: &str, body: &str| {
            std::fs::create_dir_all(dir.join(pid)).unwrap();
            std::fs::write(dir.join(pid).join("stat"), body).unwrap();
        };
        stat(
            "10",
            "10 (ba) (sh) S 1 10 10 0 -1 4194560 100 0 0 0 7 5 0 0 20 0 1 0 100 0 0\n",
        );
        stat(
            "11",
            "11 (bash) S 10 11 11 0 -1 4194560 100 0 0 0 30 12 0 0 20 0 1 0 100 0 0\n",
        );
        let out = run_ttl_check(&ps, &dir, "voltius_quiet 10");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "54");

        stat("11", "11 (bash) S 10 11 11\n");
        assert!(!run_ttl_check(&ps, &dir, "voltius_quiet 10")
            .status
            .success());

        std::fs::remove_file(dir.join("11").join("stat")).unwrap();
        assert!(!run_ttl_check(&ps, &dir, "voltius_quiet 10")
            .status
            .success());

        let busy = ps_fixture(&dir, "10 1 S bash -bash\n11 10 S make make\n");
        assert!(!run_ttl_check(&busy, &dir, "voltius_quiet 10")
            .status
            .success());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    const FAKE_TMUX: &str = r#"#!/bin/sh
for a; do printf '%s\037' "$a"; done >> "$LOG"
printf '\036' >> "$LOG"
[ "$1" = -V ] && { echo "$TMUX_V"; exit 0; }
[ "$2" = "${SOCK:-voltius}" ] || exit 1
shift 2
case "$1" in
  has-session) exit "${HAS:-0}" ;;
  display) echo "${ATT:-0}" ;;
  show) case "$*" in
    *@voltius_ttl*) v=$TTL; [ -f "$LOG.ttl" ] && v=$(cat "$LOG.ttl"); [ -n "$v" ] || exit 1; echo "$v" ;;
    *@voltius_detached_at*) if [ -n "$STAMP" ]; then echo "$STAMP"; else cat "$LOG.stamp"; fi ;;
  esac ;;
  set) [ "$4" = @voltius_detached_at ] && printf %s "$5" > "$LOG.stamp" ;;
  list-panes) echo 10 ;;
esac
exit 0
"#;

    #[cfg(unix)]
    const FAKE_SLEEP: &str = r#"#!/bin/sh
printf 'sleep\037%s\037\036' "$1" >> "$LOG"
echo $(($(cat "$LOG.now" 2>/dev/null || echo 1000) + $1)) > "$LOG.now"
c=$(($(cat "$LOG.n" 2>/dev/null || echo 0) + 1))
echo $c > "$LOG.n"
[ "$c" = "${FLIP_AT:-}" ] && printf %s "$FLIP_VAL" > "$LOG.$FLIP"
exit 0
"#;

    #[cfg(unix)]
    const FAKE_DATE: &str = "#!/bin/sh\ncat \"$LOG.now\" 2>/dev/null || echo 1000\n";

    #[cfg(unix)]
    fn run_fake_tmux(
        sh_args: &[&str],
        env: &[(&str, &str)],
    ) -> (std::process::Output, Vec<Vec<String>>) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static RUN: AtomicUsize = AtomicUsize::new(0);
        let dir = ttl_scratch(&format!("tmux-{}", RUN.fetch_add(1, Ordering::Relaxed)));
        let path = fake_bin_path(
            &dir,
            &[
                ("tmux", FAKE_TMUX),
                ("sleep", FAKE_SLEEP),
                ("date", FAKE_DATE),
                ("ps", FAKE_PS),
            ],
        );
        fake_bin_path(&dir.join(".voltius/bin"), &[("tmux-3.8", FAKE_TMUX)]);
        let log = dir.join("log");
        let out = std::process::Command::new("sh")
            .args(sh_args)
            .env("PATH", path)
            .env("HOME", &dir)
            .env("LOG", &log)
            .envs(env.iter().copied())
            .output()
            .expect("sh runs");
        let calls = std::fs::read_to_string(&log)
            .unwrap_or_default()
            .split('\x1e')
            .filter(|c| !c.is_empty())
            .map(|c| {
                c.trim_end_matches('\x1f')
                    .split('\x1f')
                    .map(String::from)
                    .collect()
            })
            .collect();
        let _ = std::fs::remove_dir_all(&dir);
        (out, calls)
    }

    #[cfg(unix)]
    fn fake_tmux_calls(version: &str, cmd: &str) -> Vec<Vec<String>> {
        let (out, calls) = run_fake_tmux(&["-c", cmd], &[("TMUX_V", version)]);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        calls
    }

    #[cfg(unix)]
    #[test]
    fn ttl_command_hands_tmux_the_reaper_and_hook_verbatim() {
        let tmux = |args: &[&str]| -> Vec<String> {
            ["-L", "voltius"]
                .iter()
                .chain(args)
                .map(|s| s.to_string())
                .collect()
        };
        let armed = fake_tmux_calls(
            "tmux 3.4",
            &persistent_ttl_command("voltius_s1", Some(3600)),
        );
        assert!(armed.contains(&tmux(&[
            "set",
            "-g",
            TTL_REAPER_OPTION,
            &ttl_reaper_option()
        ])));
        assert!(armed.contains(&tmux(&[
            "set",
            "-t",
            "=voltius_s1:",
            "@voltius_ttl",
            "3600"
        ])));
        assert!(armed.contains(&tmux(&[
            "set-hook",
            "-t",
            "=voltius_s1:",
            "client-detached",
            r#"run-shell -b "sh -c \"\$(printf \"\$(tmux -L voltius show -gv @voltius_reap1)\")\" voltius-reap #{session_name} >/dev/null 2>&1 || :""#,
        ])));

        let off = fake_tmux_calls("tmux 3.2a", &persistent_ttl_command("voltius_s1", None));
        assert!(off.contains(&tmux(&[
            "set-hook",
            "-u",
            "-t",
            "=voltius_s1:",
            "client-detached"
        ])));
        assert!(off.contains(&tmux(&["set", "-u", "-t", "=voltius_s1:", "@voltius_ttl"])));

        for old in ["tmux 2.9a", "tmux 3.0a", "tmux 3.1c", "tmux next-3.5", ""] {
            let calls = fake_tmux_calls(old, &persistent_ttl_command("voltius_s1", Some(3600)));
            assert!(
                calls.iter().all(|c| c.len() == 1 || c[2] == "has-session"),
                "{old:?} must stop after -V: {calls:?}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn ttl_arms_a_versioned_session_on_its_own_socket() {
        let (out, calls) = run_fake_tmux(
            &["-c", &persistent_ttl_command("voltius_s1", Some(3600))],
            &[("TMUX_V", "tmux 3.8"), ("SOCK", "voltius-3.8")],
        );
        assert!(out.status.success());
        let hook = r#"run-shell -b "sh -c \"\$(printf \"\$(\"\$HOME\"/.voltius/bin/tmux-3.8 -L voltius-3.8 show -gv @voltius_reap1)\")\" voltius-reap #{session_name} >/dev/null 2>&1 || :""#;
        assert!(calls.contains(
            &[
                "-L",
                "voltius-3.8",
                "set-hook",
                "-t",
                "=voltius_s1:",
                "client-detached",
                hook
            ]
            .map(String::from)
            .to_vec()
        ));
        assert!(calls
            .iter()
            .filter(|c| c.len() > 2)
            .all(|c| c[1] == "voltius-3.8" || c[2] == "has-session"));
    }

    #[cfg(unix)]
    #[test]
    fn ttl_reaper_option_decodes_back_with_printf() {
        let out = std::process::Command::new("sh")
            .args(["-c", r#"printf "$1""#, "x", &ttl_reaper_option()])
            .output()
            .expect("sh runs");
        assert_eq!(String::from_utf8_lossy(&out.stdout), TTL_REAPER);
        assert!(ttl_reaper_option()
            .chars()
            .all(|c| c.is_ascii_graphic() || c == ' '));
    }

    #[cfg(unix)]
    #[test]
    fn ttl_reaper_parses_as_posix_sh() {
        let out = std::process::Command::new("sh")
            .arg("-n")
            .arg("-c")
            .arg(TTL_REAPER)
            .output()
            .expect("sh runs");
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[cfg(unix)]
    fn reaper_fixture(name: &str) -> (std::path::PathBuf, String, String) {
        let dir = ttl_scratch(name);
        std::fs::create_dir_all(dir.join("10")).unwrap();
        std::fs::write(
            dir.join("10").join("stat"),
            "10 (bash) S 1 10 10 0 -1 0 0 0 0 0 3 4 0\n",
        )
        .unwrap();
        let busy_path = dir.join("busy");
        std::fs::write(&busy_path, "10 1 S bash -bash\n11 10 S vim vim\n").unwrap();
        let idle = ps_fixture(&dir, "10 1 S bash -bash\n");
        (dir, idle, format!("cat {}", busy_path.display()))
    }

    #[cfg(unix)]
    fn run_reaper(
        dir: &std::path::Path,
        session: &str,
        ps: &str,
        env: &[(&str, &str)],
    ) -> Vec<Vec<String>> {
        let proc_dir = dir.to_string_lossy().into_owned();
        let mut all = vec![("TTL", "0"), ("VOLTIUS_PROC", &proc_dir), ("FAKE_PS", ps)];
        all.extend_from_slice(env);
        let (out, calls) = run_fake_tmux(&["-c", TTL_REAPER, "voltius-reap", session], &all);
        assert!(
            out.status.success(),
            "reaper must exit 0 ({env:?}): {calls:?}"
        );
        calls
    }

    #[cfg(unix)]
    fn reaper_killed(calls: &[Vec<String>]) -> bool {
        reaper_killed_on(calls, "voltius")
    }

    #[cfg(unix)]
    fn reaper_killed_on(calls: &[Vec<String>], socket: &str) -> bool {
        calls.contains(
            &["-L", socket, "kill-session", "-t", "=voltius_s1"]
                .map(String::from)
                .to_vec(),
        )
    }

    #[cfg(unix)]
    #[test]
    fn reaper_kills_a_versioned_session_on_its_own_socket() {
        let (dir, idle, _) = reaper_fixture("versioned");
        let calls = run_reaper(&dir, "voltius_s1", &idle, &[("SOCK", "voltius-3.8")]);
        assert!(reaper_killed_on(&calls, "voltius-3.8"), "{calls:?}");
        assert!(!reaper_killed(&calls));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn reaper_kills_only_an_idle_detached_session_it_still_owns() {
        let (dir, idle, busy) = reaper_fixture("reaper");
        #[rustfmt::skip]
        let cases = [
            ("voltius_s1", &idle, ("", ""), true),
            ("voltius_s1", &busy, ("", ""), false),
            ("voltius_s1", &idle, ("STAMP", "1.1"), false),
            ("voltius_s1", &idle, ("ATT", "1"), false),
            ("voltius_s1", &idle, ("TTL", ""), false),
            ("voltius_s1", &idle, ("TTL", "9999999999"), false),
            ("voltius_s1", &idle, ("TTL", "000000008"), false),
            ("voltius_s1", &idle, ("HAS", "1"), false),
            ("work", &idle, ("", ""), false),
        ];
        for (session, ps, tweak, killed) in cases {
            let env: &[(&str, &str)] = if tweak.0.is_empty() { &[] } else { &[tweak] };
            let calls = run_reaper(&dir, session, ps, env);
            assert_eq!(
                reaper_killed(&calls),
                killed,
                "{session} {tweak:?}: {calls:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn reaper_sleeps_in_bounded_chunks_and_rechecks_between_them() {
        let (dir, idle, _) = reaper_fixture("chunks");
        let sleeps = |calls: &[Vec<String>]| -> Vec<String> {
            calls
                .iter()
                .filter(|c| c[0] == "sleep")
                .map(|c| c[1].clone())
                .collect()
        };
        let calls = run_reaper(&dir, "voltius_s1", &idle, &[("TTL", "601")]);
        assert_eq!(sleeps(&calls), ["300", "300", "1", "5", "5"]);
        assert!(reaper_killed(&calls));
        for (flip, value) in [("ttl", "600"), ("ttl", ""), ("stamp", "1.1")] {
            let env = [
                ("TTL", "601"),
                ("FLIP_AT", "2"),
                ("FLIP", flip),
                ("FLIP_VAL", value),
            ];
            let calls = run_reaper(&dir, "voltius_s1", &idle, &env);
            assert_eq!(sleeps(&calls), ["300", "300"], "{flip}={value:?}");
            assert!(!reaper_killed(&calls), "{flip}={value:?}: {calls:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn idle_check_terminates_on_a_self_parented_pid() {
        let dir = ttl_scratch("cycle");
        let mut child = ttl_check(
            &ps_fixture(&dir, "10 10 S bash -bash\n"),
            &dir,
            "voltius_idle 10",
        )
        .stdout(std::process::Stdio::null())
        .spawn()
        .expect("sh runs");
        let mut done = None;
        for _ in 0..100 {
            done = child.try_wait().unwrap();
            if done.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        if done.is_none() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&dir);
        assert!(done.is_some(), "voltius_idle must not loop on a pid cycle");
    }
}
