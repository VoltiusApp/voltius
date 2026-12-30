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

No account required, and everything here is free.

- **Terminal:** SSH with jump hosts, proxies, SSH agent and FIDO2 keys, plus Telnet, serial and local shells. Sessions survive restarts through tmux or screen on the host.
- **Remote desktops:** built-in RDP and VNC, on desktop and mobile.
- **Files:** SFTP, FTP and WebDAV in two panes, also from host to host.
- **Databases:** PostgreSQL, MySQL/MariaDB, SQL Server and SQLite, through your jump hosts.
- **Containers and monitoring:** Docker, Podman, Kubernetes and Proxmox LXC, with live system stats.
- **Sync:** end-to-end encrypted, over your local network or through your own Gist, Cloudflare or S3 storage.
- **Import:** from Termius, MobaXterm, PuTTY, SecureCRT, FileZilla, OpenSSH config and more.
- **Automation:** an MCP server for AI agents, a CLI, plugins and themes.

[All features →](docs/features.md)

> **Pro · Teams · Business** add real-time Voltius Cloud sync, cross-device sessions, terminal sharing, team vaults with roles and permissions — see [voltius.app/#pricing](https://voltius.app/#pricing). Pro and Teams can be tried free for 14 days, no credit card.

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

| Platform | How |
| --- | --- |
| Linux | `curl -fsSL https://repo.voltius.app/setup.sh \| sudo bash` |
| macOS | `brew install --cask voltiusapp/voltius/voltius` |
| Windows | `winget install --id Voltius.Voltius -e` |
| Android | [Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.voltius.app%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2FVoltiusApp%2Fvoltius%22%2C%22author%22%3A%22VoltiusApp%22%2C%22name%22%3A%22Voltius%22%7D) or [Google Play](https://play.google.com/store/apps/details?id=com.voltius.app) |
| iOS | [App Store](https://apps.apple.com/app/voltius-ssh/id6826655375) or [TestFlight beta](https://testflight.apple.com/join/fmM14xtc) |

Direct installers are on [voltius.app/download](https://voltius.app/download). System requirements, manual setup, AUR, Flatpak and updates are in the [install guide](docs/install.md).

## 🛡️ Security

Voltius encrypts private keys, passwords and host details on your device before they are synced. Synced vault data reaches the Voltius server or your own cloud storage only as ciphertext. [How it works →](docs/security.md)

Please report vulnerabilities by email, as described in [SECURITY.md](SECURITY.md).

## 📚 Documentation

The user guide is at [docs.voltius.app](https://docs.voltius.app).

| Page | What it covers |
| --- | --- |
| [Features](docs/features.md) | What Voltius can do, by area |
| [Install guide](docs/install.md) | Every platform and package, with requirements |
| [Comparison](docs/comparison.md) | Voltius next to Termius, Reach, Termix and Tabby |
| [Architecture and security](docs/security.md) | Encryption, vaults and how sync works |
| [Development](docs/development.md) | Building from source, tech stack |
| [All pages](docs/README.md) | SSH agent, NetBird, Android development and more |

## 🤝 Help and contributing

Ask questions and share ideas in the [discussions](https://github.com/orgs/VoltiusApp/discussions). Bugs go into the [issues](https://github.com/VoltiusApp/voltius/issues). Pull requests are welcome, [CONTRIBUTING.md](CONTRIBUTING.md) explains how to start.

## 📄 Licensing

Voltius is licensed under the AGPLv3 for the core application and MIT for plugins. This means you can use and modify the core app for free, but if you distribute a modified version, you must also share your changes under the same license. Plugins can be used and shared with more flexibility under the MIT license.
Copyright © 2026 Killian Pavy.
