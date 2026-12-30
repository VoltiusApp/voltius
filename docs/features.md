# Features

No account required. Everything below is free, forever. The user guide at [docs.voltius.app](https://docs.voltius.app) has the details.

## Terminal

- **SSH, your way** — Jump hosts, sign-in through your SSH agent (FIDO2 security keys included), agent forwarding, SOCKS/HTTP proxies, ProxyCommand, port knocking, keyword highlighting.
- **Persistent sessions** — tmux/screen on the host; tabs, splits and scrollback survive app restarts. [More →](https://voltius.app/blog/cross-device-session-pickup)
- **Multiple desktop windows** — Open **New window** from the + menu or **New Window** from the Windows taskbar with the standalone installer. Each window has its own Vault view, SFTP browser and terminal tabs. Drag a running terminal tab or split outside the window, or use **Move tab to window** to send it to an existing window. Closing a secondary window returns its terminals to the main window. With **Restore workspace on launch** enabled, quitting from the main window saves each window’s monitor, size, position, selected view, tabs and split layout. Local shells reopen in their saved working directories.
- **Split panes, snippets & command palette** — Broadcast input to every pane; reusable commands with variables and sequences.
- **Host tree** — Keep your hosts and folders in a panel on the left of the terminal (Settings → Appearance → Host tree, off by default). Double-click a host to open a new session.
- **Side tab bar** — Show tabs in a resizable, collapsible vertical rail on the left (Settings → Appearance → Side tab bar), always visible across terminal, vault and SFTP views.
- **Tab numbers** — Show a number before each tab so you can reach it with a Tab 1–20 shortcut (Settings → Appearance → Show tab numbers).
- **Port forwarding** — Local, remote and dynamic (SOCKS), to a TCP port or a Unix socket.
- **Local terminal, serial console & Telnet** — Bash, Zsh, Fish, PowerShell, WSL and more, plus serial ports on desktop and Telnet for switches, OLTs and other gear without SSH (off until you turn it on, since Telnet is unencrypted). Press **Ctrl+Shift+L** (**Cmd+Shift+L** on macOS) to open your preferred local shell in a new tab. Save local hosts with a shell, working directory, environment and optional startup command (for example `tmux attach -t first || tmux new -s first`); each saved host runs only after you allow its settings on this device.
- **Containers & monitoring** — Docker and Podman containers, Kubernetes pods, Proxmox LXC, live CPU/memory/disk stats, a process manager.

## Remote desktops

- **RDP & VNC** — Native, no guacd or FreeRDP: tabs and splits, jump hosts and proxies, certificates pinned on first use, NLA and Kerberos, VeNCrypt and Apple Remote Desktop sign-in, text clipboard, resize to the pane. Touch gestures and a special-keys row on phones.

## Files & databases

- **SFTP, FTP & WebDAV** — Dual-pane, Host↔Host and Host↔Local, drag & drop, resumable transfers, saved pairs of hosts and folders that reopen both sides in one click. [More →](https://voltius.app/blog/sftp-tar-acceleration)
- **My Devices** — Move files between your own devices over LAN or Tailscale (free account).
- **Database client** — PostgreSQL, MySQL/MariaDB, SQL Server and SQLite, through your jump hosts. Browse, query and edit tables on desktop and mobile.

## Sync & data

- **Local network sync** — Device to device, end-to-end encrypted, over LAN or Tailscale/VPN. No server.
- **Gist, Cloudflare & S3 sync** — End-to-end encrypted, through storage you own.
- **Import & export** — From Termius, MobaXterm, PuTTY/KiTTY, SecureCRT, ZOC, Remmina, FileZilla, `.rdp` files, OpenSSH config or CSV; export as open JSON.

## Security & automation

- **Encrypted vault, 2FA & app lock** — Authenticator app and passkeys; biometric lock on desktop and Android.
- **MCP server** — Over 100 tools for Claude Code, Cursor or VS Code. Off by default, local only. [More →](https://voltius.app/blog/mcp-server)
- **Plugins & themes** — [Official registry](https://github.com/VoltiusApp/marketplace) or your own repo; built-in theme editor.
- **CLI & machine policy** — Script setup with `voltius-cli`, lock settings per machine, push policy via MDM. [Docs →](https://docs.voltius.app/reference/cli/)
