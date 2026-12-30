# How Voltius compares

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
| **MCP server (AI agents)** | ✅ Built in, over 100 tools, off by default | ? | ✅ | ❌ | 🟡 (community plugin) |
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
