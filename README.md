<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="Voltius Logo" width="96" />
  <br/>
  <h1>Voltius</h1>
  
  <p><strong>A local-first SSH/SFTP/RDP/VNC client with E2EE sync, plugins, and no account required — a modern alternative to Termius.</strong></p>
  
  <p>
    <a href="https://github.com/VoltiusApp/voltius/releases/latest"><img src="https://img.shields.io/github/v/release/VoltiusApp/voltius?label=release&color=3b82f6" alt="Latest release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/VoltiusApp/voltius?color=3b82f6" alt="License" /></a>
    <a href="https://docs.voltius.app"><img src="https://img.shields.io/badge/docs-docs.voltius.app-3b82f6" alt="Docs" /></a>
    <a href="https://github.com/VoltiusApp/voltius/stargazers"><img src="https://img.shields.io/github/stars/VoltiusApp/voltius?style=flat&color=eab308" alt="Stars" /></a>
  </p>
  <p>
    <a href="#-install"><img src="https://img.shields.io/badge/Windows-475569" alt="Windows" /></a>
    <a href="#-install"><img src="https://img.shields.io/badge/macOS-475569?logo=apple" alt="macOS" /></a>
    <a href="#-install"><img src="https://img.shields.io/badge/Linux-475569?logo=linux&logoColor=white" alt="Linux" /></a>
    <a href="#-install"><img src="https://img.shields.io/badge/Android-475569?logo=android&logoColor=white" alt="Android" /></a>
    <a href="#-install"><img src="https://img.shields.io/badge/iOS-475569?logo=apple" alt="iOS" /></a>
    <a href="https://www.rust-lang.org"><img src="https://img.shields.io/badge/built_with-Rust-dea584?logo=rust" alt="Built with Rust" /></a>
    <a href="https://tauri.app"><img src="https://img.shields.io/badge/UI-Tauri-24c8db?logo=tauri" alt="UI: Tauri" /></a>
  </p>
  <p>
    <a href="https://scorecard.dev/viewer/?uri=github.com/VoltiusApp/voltius"><img src="https://api.scorecard.dev/projects/github.com/VoltiusApp/voltius/badge" alt="OpenSSF Scorecard" /></a>
  </p>

  <img width="960" height="540" alt="demo" src="https://github.com/user-attachments/assets/cbe743be-47d2-4565-9ead-b38c619db019" />
</div>

---

## ✨ Features

No account required. Everything below is free, forever.

**Terminal**
- **SSH, your way** — Jump hosts, sign-in through your SSH agent (FIDO2 security keys included), agent forwarding, SOCKS/HTTP proxies, ProxyCommand, port knocking, keyword highlighting.
- **Persistent sessions** — tmux/screen on the host; tabs, splits and scrollback survive app restarts. [More →](https://voltius.app/blog/cross-device-session-pickup)
- **Multiple desktop windows** — Open **New window** from the + menu or **New Window** from the Windows taskbar with the standalone installer. Each window has its own Vault view, SFTP browser and terminal tabs. Drag a running terminal tab or split outside the window, or use **Move tab to window** to send it to an existing window. Closing a secondary window returns its terminals to the main window. With **Restore workspace on launch** enabled, quitting from the main window saves each window’s monitor, size, position, selected view, tabs and split layout. Local shells reopen in their saved working directories.
- **Split panes, snippets & command palette** — Broadcast input to every pane; reusable commands with variables and sequences. Snippet folders can start collapsed in the terminal panel (Settings → Terminal → Collapse snippet folders, off by default).
- **Host tree** — Keep your hosts and folders in a panel on the left of the terminal (Settings → Appearance → Host tree, off by default). Double-click a host to open a new session.
- **Side tab bar** — Show tabs in a resizable, collapsible vertical rail on the left (Settings → Appearance → Side tab bar), always visible across terminal, vault and SFTP views.
- **Tab numbers** — Show a number before each tab so you can reach it with a Tab 1–20 shortcut (Settings → Appearance → Show tab numbers).
- **Port forwarding** — Local, remote and dynamic (SOCKS), to a TCP port or a Unix socket.
- **Local terminal, serial console & Telnet** — Bash, Zsh, Fish, PowerShell, WSL and more, plus serial ports on desktop and Telnet for switches, OLTs and other gear without SSH (off until you turn it on, since Telnet is unencrypted). Press **Ctrl+Shift+L** (**Cmd+Shift+L** on macOS) to open your preferred local shell in a new tab. Save local hosts with a shell, working directory, environment and optional startup command (for example `tmux attach -t first || tmux new -s first`); each saved host runs only after you allow its settings on this device.
- **Containers & monitoring** — Docker and Podman containers, Kubernetes pods, Proxmox LXC, live CPU/memory/disk stats, a process manager.

**Remote desktops**
- **RDP & VNC** — Native, no guacd or FreeRDP: tabs and splits, jump hosts and proxies, certificates pinned on first use, NLA and Kerberos, VeNCrypt and Apple Remote Desktop sign-in, text clipboard, resize to the pane. Touch gestures and a special-keys row on phones.

**Files & databases**
- **SFTP, FTP & WebDAV** — Dual-pane, Host↔Host and Host↔Local, drag & drop, resumable transfers, saved pairs of hosts and folders that reopen both sides in one click. [More →](https://voltius.app/blog/sftp-tar-acceleration)
- **My Devices** — Move files between your own devices over LAN or Tailscale (free account).
- **Database client** — PostgreSQL, MySQL/MariaDB, SQL Server and SQLite, through your jump hosts. Browse, query and edit tables on desktop and mobile.

**Sync & data**
- **Local network sync** — Device to device, end-to-end encrypted, over LAN or Tailscale/VPN. No server.
- **Gist, Cloudflare & S3 sync** — End-to-end encrypted, through storage you own.
- **Import & export** — From Termius, MobaXterm, PuTTY/KiTTY, SecureCRT, ZOC, Remmina, FileZilla, `.rdp` files, OpenSSH config or CSV; export as open JSON.

**Security & automation**
- **Encrypted vault, 2FA & app lock** — Authenticator app and passkeys; biometric lock on desktop and Android.
- **MCP server** — 103 tools for Claude Code, Cursor or VS Code. Off by default, local only. [More →](https://voltius.app/blog/mcp-server)
- **Plugins & themes** — [Official registry](https://github.com/VoltiusApp/marketplace) or your own repo; built-in theme editor.
- **CLI & machine policy** — Script setup with `voltius-cli`, lock settings per machine, push policy via MDM. [Docs →](https://docs.voltius.app/reference/cli/)

> Full feature list at [docs.voltius.app](https://docs.voltius.app) · **Pro · Teams · Business** add real-time Voltius Cloud sync, cross-device sessions, terminal sharing, team vaults with roles and permissions — see [voltius.app/#pricing](https://voltius.app/#pricing). Pro and Teams can be tried free for 14 days, no credit card.

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src=".github/media/command-palette.png" alt="Command palette open over the workspace" /><br/><sub><b>Command palette</b> — jump to any host, session, or snippet</sub></td>
    <td width="50%"><img src=".github/media/folders-tags.png" alt="Hosts organized into folders with tags" /><br/><sub><b>Folders &amp; tags</b> — organize your fleet at scale</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/media/panes-grid.png" alt="Split terminal panes in a grid" /><br/><sub><b>Split panes</b> — multiplex terminals, broadcast input to all</sub></td>
    <td width="50%"><img src=".github/media/sftp-dual-pane.png" alt="Dual-pane SFTP file manager" /><br/><sub><b>Dual-pane SFTP</b> — drag &amp; drop, local ↔ remote ↔ host</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/media/teams-roles.png" alt="Team vault members and role permissions" /><br/><sub><b>Team vaults &amp; roles</b> — share access, control permissions</sub></td>
    <td width="50%"><img src=".github/media/themes-creator.png" alt="Theme editor with color groups and terminal palette" /><br/><sub><b>Theme editor</b> — window colors and the full terminal palette</sub></td>
  </tr>
</table>

## 📦 Install

### <img src=".github/media/icons/linux.svg" alt="" height="22" align="center" /> Linux

One command installs the app on Debian/Ubuntu, Fedora/RHEL and Arch:

```bash
curl -fsSL https://repo.voltius.app/setup.sh | sudo bash
```

On Debian/Ubuntu and Fedora/RHEL it adds the signed Voltius repository, so updates arrive through your normal `sudo apt upgrade` / `sudo dnf upgrade`. Packages are GPG-signed and provided for both `amd64`/`x86_64` and `arm64`/`aarch64`. On Arch it installs `voltius-bin` from the AUR with `paru` or `yay`.

Prebuilt Linux packages need **glibc 2.39 or newer**: Ubuntu 24.04+, Debian 13+, Fedora 40+, RHEL 10+ or another 2024-or-later distro. On older releases, use the Flatpak below or [build from source](#build).

<details>
<summary>Manual setup</summary>

**Debian / Ubuntu**
```bash
curl -fsSL https://repo.voltius.app/voltius.gpg | sudo gpg --dearmor -o /usr/share/keyrings/voltius.gpg
echo "deb [signed-by=/usr/share/keyrings/voltius.gpg] https://repo.voltius.app/deb stable main" | sudo tee /etc/apt/sources.list.d/voltius.list
sudo apt update && sudo apt install voltius
```

**Fedora / RHEL**
```bash
sudo rpm --import https://repo.voltius.app/voltius.gpg
sudo curl -fsSL https://repo.voltius.app/voltius.repo -o /etc/yum.repos.d/voltius.repo
sudo dnf install voltius
```
On older dnf, replace the `curl` line with `sudo dnf config-manager --add-repo https://repo.voltius.app/voltius.repo`.

**<img src=".github/media/icons/archlinux.svg" alt="" height="16" align="center" /> Arch (AUR)**
```bash
yay -S voltius-bin   # prebuilt binary, tracks releases
```
Community-maintained by [ezhkov](https://aur.archlinux.org/account/ezhkov/), not published by this repo's CI. `voltius` (builds from source) and `voltius-git` (latest `main`) are also available. If any of these are ever behind, a direct download is the maintained fallback.

**Flatpak (FlatPark)**
```bash
flatpak install https://dl.flatpark.org/app.voltius.Voltius.flatpakref
```
Community-maintained by [jing2uo](https://github.com/jing2uo) on [FlatPark](https://flatpark.org/apps/app.voltius.Voltius), not published by this repo's CI. It installs the official `.deb` unmodified and follows releases automatically. `x86_64` only for now.
</details>

### <img src=".github/media/icons/apple.svg" alt="" height="22" align="center" /> macOS — Homebrew

```sh
brew install --cask voltiusapp/voltius/voltius
```

Voltius is signed and notarized by Apple. After updating from an older version,
macOS asks once for access to the keychain: choose **Always Allow**.

### <img src=".github/media/icons/windows.svg" alt="" height="22" align="center" /> Windows — winget

```sh
winget install --id Voltius.Voltius -e
```

Windows SmartScreen may warn that the publisher is unverified (the app is not yet
code-signed) — choose **More info → Run anyway**.

### <img src=".github/media/icons/android.svg" alt="" height="22" align="center" /> Android — Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) is the recommended way: it watches this
repo's releases and installs each one as soon as it is published, the way a store would.

[<img src=".github/media/badge_obtainium.png" alt="Get it on Obtainium" height="54">](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.voltius.app%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2FVoltiusApp%2Fvoltius%22%2C%22author%22%3A%22VoltiusApp%22%2C%22name%22%3A%22Voltius%22%7D)

Tap that badge **on the phone**: it opens Obtainium with the source pre-filled, or offers
to install Obtainium first. By hand: **Add App** → `https://github.com/VoltiusApp/voltius`.

Or get it from Google Play:

[<img src=".github/media/badge_google_play.png" alt="Get it on Google Play" height="54">](https://play.google.com/store/apps/details?id=com.voltius.app)

Voltius needs Android 7.0+ on an `arm64-v8a` phone (every current phone, but not x86_64
emulators or Chromebooks). The local terminal and serial console are desktop-only; remote
SSH and SFTP are the point here. The GitHub APK and the Google Play build are signed with
the same key, so one updates over the other. An APK from anywhere else, including one you
built yourself, fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE` and has to be uninstalled
first, taking its local data.

<details>
<summary>Obtainium notes</summary>

- Android asks you to allow **Install unknown apps** for Obtainium on the first install.
- Unauthenticated GitHub API calls are capped at 60/hour per IP address. If update checks
  start failing, add a personal access token in Obtainium under **Settings → Source-specific → GitHub**.
- Without Obtainium or Google Play: grab the `Voltius_<version>_aarch64.apk` asset from the
  [latest release](https://github.com/VoltiusApp/voltius/releases/latest); updates are then manual.
</details>

### <img src=".github/media/icons/apple.svg" alt="" height="22" align="center" /> iOS — App Store

[<img src=".github/media/badge_app_store.svg" alt="Download on the App Store" height="54">](https://apps.apple.com/app/voltius-ssh/id6826655375)
[<img src="https://img.shields.io/badge/Beta-TestFlight-0D96F6?style=for-the-badge&logo=apple&logoColor=white" alt="Join the beta on TestFlight" height="54">](https://testflight.apple.com/join/fmM14xtc)

iPhone, iOS 16+. The TestFlight beta gets each version as soon as it is released, before App Store review.

### Other downloads

Direct installers (`.dmg`, `.msi`, `.exe`, `.AppImage`) are on
[voltius.app/download](https://voltius.app/download). Voltius updates itself in-app
on macOS and Windows after installation.

## ⚖️ Comparison

✅ yes · ❌ no · 🟡 partial or paid-tier · ? not tested · Checked against each project's source or official docs in November 2026

| Feature | Voltius | Termius | [Reach](https://github.com/alexandrosnt/Reach) | [Termix](https://github.com/Termix-SSH/Termix) | Tabby |
| --- | --- | --- | --- | --- | --- |
| **Engine** | **Rust + Tauri** 🦀 | Electron (closed-source) | **Rust + Tauri** 🦀 | Web + Electron (React + Node.js) | Electron / Node.js |
| **RAM, idle**¹ | ~140MB | ~830MB | ~130MB | ~1,360MB | ~285MB |
| **RAM, 3 SSH tabs**¹ | ~310MB | Needs an account | ~300MB | ~1,850MB | ~485MB |
| **Installed Size**² | ~45MB | ~560MB | ~85MB | ~610MB | ~480MB |
| **Sync** | Local network + Gist + Cloudflare + S3 (Free) / Voltius Cloud (Pro) | 🟡 Only Pro | 🟡 Via Turso (own account) | ✅ Through your self-hosted server | 🟡 Tabby Web server (E2EE opt-in) or community plugins |
| **Import/Export** | ✅ Import from Termius, MobaXterm, PuTTY/KiTTY, SecureCRT, ZOC, Remmina, FileZilla, `.rdp` files, `~/.ssh/config` (optional two-way sync), CSV; JSON/CSV Export | 🟡 Import from `~/.ssh/config`, CSV, PuTTY, MobaXterm, SecureCRT; no export | 🟡 `~/.ssh/config` import; own encrypted backup | 🟡 `~/.ssh/config` + JSON import; JSON export | 🟡 `~/.ssh/config` import only |
| **Security** | **End-to-End Encrypted** | Proprietary E2EE | **End-to-End Encrypted** | Encrypted at rest, server holds the key | Local; optional encrypted vault |
| **Persistent sessions** | ✅ uses tmux/screen, default behavior | 🟡 (via Mosh, must be installed on the host; not built-in) | ❌ | ✅ Kept on the server, optional tmux | 🟡 (community plugin) |
| **Cross-device live resume** | ✅ Seamless pickup | ❌ | ❌ | ✅ Sessions run on the server | ❌ |
| **MCP server (AI agents)** | ✅ Built in, 103 tools, off by default | ? | ✅ | ❌ | 🟡 (community plugin) |
| **Team vaults** | ✅ Teams or self-hosted | ✅ Teams plan | ✅ Free, through your own Turso database | ✅ Self-hosted, share with users or roles | ❌ |
| **Permissions** | ✅ Teams built-in roles / Business custom roles, per-member & per-object | 🟡 Business: can edit / can view per vault | 🟡 Roles not enforced | ✅ Roles, per-host sharing levels | ❌ |
| **Plugins** | ✅ | ❌ | ✅ | ✅ | ✅ |
| **Platforms** | Windows, Linux, macOS, Android, iOS | Windows, Linux, macOS, Android, iOS | Windows, Linux, macOS, Android | Web, Windows, Linux, macOS, Android, iOS | Windows, Linux, macOS, Web |
| **License** | **AGPLv3** | Commercial / Paid | MIT | Apache 2.0 | MIT |

¹ Committed memory of the app and all its child processes, WebView2 included, on Windows Server 2025 in December 2026, average of two runs. Idle: first-run screen, 90 s after a cold start. 3 SSH tabs: three sessions to a local OpenSSH server, each printing 20,000 lines, read 5 minutes later. The Task Manager figure (private working set) is not used because Windows trims it while an app sits idle. Termius opens no connection without an account, so only its sign-in screen was measured. Termix runs its default plugins, each in its own Node.js process. Versions: Voltius 0.93.0, Termius 10.4.1, Reach 0.9.3, Termix 26.12.0, Tabby 1.0.238. ² Install folder on Windows, excluding the WebView2 runtime that Windows 10/11 already ship.

<details>
<summary>Full comparison (28 more features)</summary>

| Feature | Voltius | Termius | [Reach](https://github.com/alexandrosnt/Reach) | [Termix](https://github.com/Termix-SSH/Termix) | Tabby |
| --- | --- | --- | --- | --- | --- |
| **Port Forwarding** | ✅ | ✅ | 🟡 Remote forwards only via `~/.ssh/config` | ✅ | ✅ |
| **SOCKS / HTTP proxy** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Port knocking** | ✅ | ❌ (dropped) | ❌ | ✅ | ❌ |
| **Snippets** | ✅ + multi-exec | ✅ + multi-exec (startup snippets Pro) | ✅ (no multi-exec) | ✅ + multi-exec | 🟡 Broadcast built in, snippets via community plugin |
| **Command Palette** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Split panes** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **X11 Forwarding** | ❌ | ? | ✅ | ❌ | ✅ |
| **Docker / Podman Integration** | ✅ | ? | ✅ | ✅ | 🟡 (community plugin) |
| **Proxmox LXC Integration** | ✅ | ❌ | ❌ | ✅ | ❌ |
| **System Monitoring** | ✅ | ? | ✅ | ✅ | 🟡 (community plugin) |
| **Jump Hosts** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Remote desktop (RDP / VNC)** | ✅ Native, desktop and mobile | ❌ | ✅ | ✅ Plugin, in the browser | ❌ |
| **Audit logs** | ✅ | 🟡 Teams plan | ❌ | ✅ | ❌ |
| **Custom Themes** | ✅ | ? | ✅ | ✅ | ✅ |
| **Keyword highlighting** | ✅ Editable rules, regex | ✅ | ❌ | 🟡 Fixed categories | 🟡 (community plugin) |
| **Folders &amp; Tags** | ✅ | ✅ | ✅ | ✅ | 🟡 Folders only |
| **Auto-Updates** | ✅ | 🟡 Manual on desktop | ✅ | ✅ | ✅ |
| **Modern UI/UX** | ✅ | ✅ | 🟡 | ✅ | 🟡 |
| **AI assistant** | ❌ | ✅ | ✅ | ✅ (plugin, bring your own model) | 🟡 (community plugin) |
| **Terminal sharing** | ✅ Pro (1 session · 1 guest) / Teams (5 · 10) / Business (20 · 50) | ✅ Every plan | ✅ Peer-to-peer | ✅ (plugin) | 🟡 (community plugin) |
| **Account 2FA** | ✅ Authenticator app + passkeys, free | ✅ Authenticator app; SAML SSO paid | — (no accounts) | ✅ Authenticator app, passkeys, OIDC | — (no accounts) |
| **App lock (biometrics)** | ✅ Desktop + Android | 🟡 Mobile only | ✅ | 🟡 Mobile only | 🟡 Passphrase only |
| **SFTP host&lt;-&gt;host** | ✅ | ✅ | ❌ | ✅ | ❌ |
| **FTP &amp; WebDAV** | ✅ | ❌ | ❌ | ❌ | ❌ |
| **Resumable transfers** | ✅ SFTP, FTP, WebDAV, Docker | ? | ❌ | 🟡 Host↔host only | ❌ |
| **Serial Console** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Local-first** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Languages** | 10 | English only | 9 | 42 | 24 |
| **OS Detection** | ✅ | ✅ | ✅ | 🟡 Text only, in metrics | ❌ |

</details>

## 🛡️ Architecture & Security
Voltius is built on a **Local-First, Zero-Knowledge** architecture. Your sensitive data (private keys, passwords, and server metadata) is encrypted on your machine before it ever touches a disk or a network.

### Signing in with an SSH agent

Set a host's key to **SSH agent** and the agent on the connecting device signs the login, so the key itself never reaches Voltius. That is also how a FIDO2 security key such as a YubiKey works. [Setup, including macOS →](docs/ssh-agent.md)

### NetBird SSH

Connect to the peer’s NetBird address using its SSH port and remote username. If the peer requires a JWT, Voltius asks for your administrator’s OIDC issuer, public device-flow client ID, scopes, optional audience and token type. Enter the SSH host key’s SHA256 fingerprint obtained from your administrator through a trusted channel. Open the sign-in page, confirm the displayed code, then return to the same terminal tab.

The identity provider must advertise device authorization and token endpoints on the issuer’s HTTPS origin and issue a JWT that the NetBird deployment accepts. Voltius remembers the public settings on this device and requests a fresh token for each sign-in.

### Account & Encryption Tiers
We offer three levels of security to fit your workflow:

- **OS Keychain (No Account)**: Uses your system's native secure storage (macOS Keychain, Windows Credential Manager, or Secret Service via keytar/libsecret). No master password required. Devices on the same network can still be paired by comparing a 6-digit code, then sync directly.

- **Master Password:** Encrypts your vault using a user-defined passphrase. Uses Argon2id for key derivation and XChaCha20-Poly1305 for data encryption. By default Voltius remembers the password in the OS keychain so the vault opens at launch without asking; on Linux and Windows, other programs running as you can read it there. Turn off **Remember master password** in Settings › Account to be asked at every launch.

- **Voltius Account:** A free account pairs your devices automatically for local network sync and enables My Devices file transfer. Voltius Cloud (Pro) adds E2EE sync through the Voltius server, so your devices stay in sync even when they are never online together, plus an encrypted backup.

### Web Portal

Account registration and login at [app.voltius.app](https://app.voltius.app) are also fully E2EE. The same `voltius-crypto` crate is compiled to WebAssembly and runs entirely in your browser — key derivation (Argon2id + HKDF-SHA256) happens client-side before anything touches the network. The server only ever receives an `auth_key`, never your password or encryption key.

### Zero-Knowledge Synchronization
Whether your devices sync through Voltius Cloud, directly over the local network, or through a bring-your-own sync plugin (Gist, Cloudflare, S3), we follow a **Zero-Knowledge** protocol. All data leaving the device is strictly ciphertext — the Voltius server (one service handling both auth and sync), GitHub, Cloudflare and your storage provider have zero knowledge of vault contents.

Local network sync never goes through a server. Devices find each other over mDNS (`_voltius._tcp`) or at remembered and Tailscale/VPN addresses, then open a `Noise_NN_25519_ChaChaPoly_BLAKE2s` channel. Inside it, each side proves it holds the vault key (an HMAC-SHA256 over the handshake hash, keyed by HKDF from the vault key, or from the group secret agreed during 6-digit code pairing) and signs the handshake with its Ed25519 device key, which the other side pins. Only then do they exchange the same XChaCha20-Poly1305 blob the cloud would store. Team vaults are not included; they sync through the server only.

<details>
<summary>Sync architecture diagram</summary>

```mermaid
flowchart TD
    classDef cleartext fill:#ffebee,stroke:#c62828,stroke-width:2px,color:#000;
    classDef secure fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px,color:#000;
    classDef local fill:#fff3e0,stroke:#e65100,stroke-width:2px,color:#000;
    classDef remote fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#000;
    classDef wasm fill:#f3e5f5,stroke:#6a1b9a,stroke-width:2px,color:#000;
    classDef note fill:#f9f9f9,stroke:#666,stroke-width:1px,stroke-dasharray: 5 5,color:#333;

    subgraph RegLayer ["0. Account Creation (one-time)"]
        direction LR

        subgraph PortalReg ["Web Portal — app.voltius.app"]
            PortalCreds["Email + Password"]:::cleartext
            WasmKDF["voltius-crypto-wasm\n(Argon2id + HKDF-SHA256\nsame crate · WASM target)"]:::wasm
            AuthKeyPortal(("auth_key")):::secure
            PortalCreds -->|"password + generated account_id"| WasmKDF
            WasmKDF -->|"enc_key discarded\n(no vault in portal)"| WasmKDF
            WasmKDF --> AuthKeyPortal
        end

        subgraph DesktopReg ["Desktop Client (Tauri)"]
            DesktopCreds["Email + Password"]:::cleartext
            NativeKDF["voltius-crypto · native Rust\n(Argon2id + HKDF-SHA256)"]:::secure
            AuthKeyDesktop(("auth_key")):::secure
            DesktopCreds -->|"password + generated account_id"| NativeKDF
            NativeKDF -->|"enc_key → vault unlock\n(proceeds to step 1)"| NativeKDF
            NativeKDF --> AuthKeyDesktop
        end

        RegServer[("Voltius Server\napi.voltius.app")]:::remote
        AuthKeyPortal -->|"email + auth_key + account_id"| RegServer
        AuthKeyDesktop -->|"email + auth_key + account_id\n+ public_key + machine_fingerprint"| RegServer
        RegServer -->|"JWT + account_id"| PortalCreds
        RegServer -->|"JWT + account_id"| DesktopCreds
    end

    subgraph AuthLayer ["1. Vault Unlock (Tauri Desktop — voltius-crypto · native Rust)"]
        direction TB
        subgraph Methods ["Vault Unlock Methods"]
            direction LR
            OS["OS Keychain"]:::local
            MP["Master Password"]:::local
            Cloud["Cloud Account\n(Email & Password)"]:::remote
        end

        KDF["Argon2id + HKDF-SHA256\n(128 MB mem · 3 iters · p=4)"]:::secure
        EncKey(("enc_key\n(XChaCha20-Poly1305 key)")):::secure
        AuthKey(("auth_key\n→ server login")):::secure

        Cloud -->|"password + account_id"| KDF
        MP -->|"password + account_id"| KDF
        OS -->|"retrieves enc_key directly\n(stored after prior login)"| EncKey
        KDF --> EncKey
        KDF --> AuthKey
        AuthKey -->|"POST /v1/auth/login"| AuthServer[("Voltius Server\napi.voltius.app")]:::remote
        AuthServer -->|"JWT"| Cloud
    end

    RegLayer -.->|"account created — use same\ncredentials in desktop Cloud Account"| Cloud

    subgraph VaultLayer ["2. Local Vault (Rust · chacha20poly1305 crate)"]
        XChaCha{"XChaCha20-Poly1305\n(Rust, via Tauri IPC)"}:::secure
        LocalStore[("secrets.enc\n(disk)")]:::local
        XChaCha <==>|"encrypt / decrypt"| LocalStore
    end

    EncKey -->|"enc_key passed over Tauri IPC"| XChaCha

    subgraph SyncLayer ["3. Zero-Knowledge Remote Sync"]
        direction LR

        subgraph GistSync ["Gist Sync (free · polling)"]
            direction TB
            GistKDF["derive_gist_key (Tauri cmd)\nArgon2id + HKDF-SHA256\npassphrase/PAT + manifest salt"]:::secure
            GistAead{"XChaCha20-Poly1305\n(Rust)"}:::secure
            Gist[("GitHub Gists\n(Bring-Your-Own)")]:::remote
            GistKDF -->|"gist_enc_key"| GistAead
            GistAead <==>|"Encrypted app-state blobs"| Gist
        end

        subgraph CloudSync ["Voltius Cloud (Pro/Teams · SSE)"]
            direction TB
            SseAead{"XChaCha20-Poly1305\n(Rust · encrypt_payload)"}:::secure
            SSE[("Voltius Server\napi.voltius.app · SSE")]:::remote
            SseAead <==>|"Encrypted CRDT payloads"| SSE
        end

        subgraph LanSync ["Local Network Sync (free · personal vault only)"]
            direction TB
            Discover["mDNS _voltius._tcp\n+ remembered / Tailscale addresses"]:::local
            Noise{"Noise_NN_25519_ChaChaPoly_BLAKE2s\n+ HMAC-SHA256 vault-key proof\n+ pinned Ed25519 device key"}:::secure
            Peer[("Your other device\n(no server)")]:::local
            Discover --> Noise
            Noise <==>|"Same encrypted blob"| Peer
        end
    end

    EncKey -->|"enc_key"| SseAead
    EncKey -->|"enc_key"| Noise

    Note1>All data leaving the device is strictly ciphertext.\nAuth and sync are one server — it and GitHub have zero knowledge of vault contents.\nLocal network sync talks to your own devices only.]:::note
    SyncLayer --- Note1
```

</details>

## 🛠️ Development & Build

PRs and issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

### Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [pnpm](https://pnpm.io/) — `npm i -g pnpm`
- [Rust](https://rustup.rs/) (stable toolchain)
- Tauri prerequisites for your platform — see [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites/)

### Run and build

```bash
pnpm i
pnpm tauri dev     # development
pnpm tauri build   # installers in target/release/bundle/
```

On WSL2, install the GTK/WebKit dependencies and use software rendering:

```sh
sudo apt install -y build-essential libssl-dev pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev libsecret-1-dev
LIBGL_ALWAYS_SOFTWARE=1 pnpm tauri dev
```

### Cross-compiling in Docker

`Dockerfile.cross-compile` builds Windows (x64/ARM64) and Linux (x64/ARM64) binaries without setting up a toolchain on your machine. Tauri requires `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_KEY_PASSWORD` to be set even without code signing; any non-empty value works.

```bash
docker build -f Dockerfile.cross-compile -t voltius-cross .

docker run --rm -it \
  -v "$(pwd):/project" \
  -e TAURI_SIGNING_PRIVATE_KEY=dummy -e TAURI_SIGNING_KEY_PASSWORD=dummy \
  voltius-cross \
  bash -c 'pnpm tauri build --target aarch64-pc-windows-msvc --runner cargo-xwin --no-bundle'
```

The binary lands in `target/<target>/release/` (here `voltius.exe`), owned by your host user. `--no-bundle` skips the installer, which cross-compilation can't build. Swap the target for one of:

- Windows x64: `x86_64-pc-windows-msvc`
- Windows ARM64: `aarch64-pc-windows-msvc`
- Linux x64: `x86_64-unknown-linux-gnu`
- Linux ARM64: `aarch64-unknown-linux-gnu`

Other targets from `rustup target list` are untested.

## 🧰 Tech Stack

| Layer       | Tech                               |
|-------------|------------------------------------|
| Frontend    | React 19, TypeScript, Tailwind CSS |
| Desktop & mobile | Rust, Tauri 2 (Windows, macOS, Linux, Android, iOS) |
| Web portal  | `voltius-crypto` compiled to WebAssembly |
| Sync Server | Rust, Axum, PostgreSQL             |
| Terminal    | xterm.js (WebGL Accelerated)       |
| SSH/SFTP    | russh                              |
| Security    | Argon2id, HKDF-SHA256, XChaCha20-Poly1305 (E2EE) |

## 📄 Licensing

Voltius is licensed under the AGPLv3 for the core application and MIT for plugins. This means you can use and modify the core app for free, but if you distribute a modified version, you must also share your changes under the same license. Plugins can be used and shared with more flexibility under the MIT license.
Copyright © 2026 Killian Pavy.
