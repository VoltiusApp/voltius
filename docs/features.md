# Features

Everything on this page is free, except picking up a session on another device, which needs a paid plan. You only need an account for that and for My Devices, where a free one is enough. The user guide is at [docs.voltius.app](https://docs.voltius.app).

## Terminal

### SSH

Voltius connects through jump hosts, SOCKS and HTTP proxies or a ProxyCommand, and can knock on ports first. You can sign in through your SSH agent, including with FIDO2 security keys, and forward the agent to the host. Keyword highlighting colors the output.

Sessions can run in tmux or screen on the host, so tabs, splits and scrollback survive an app restart. With a paid plan you can also pick one up on another device, as [this post](https://voltius.app/blog/cross-device-session-pickup) shows.

Port forwarding works locally, remotely and dynamically (SOCKS), to a TCP port or a Unix socket.

### Local, serial and Telnet

Local terminals run Bash, Zsh, Fish, PowerShell, WSL and other shells. Press **Ctrl+Shift+L** (**Cmd+Shift+L** on macOS) to open your preferred one in a new tab. You can save a local host with a shell, working directory, environment and startup command, for example `tmux attach -t first || tmux new -s first`. It only runs after you allow its settings on this device.

Serial ports work on desktop. Telnet is there for switches, OLTs and other gear without SSH. It is unencrypted, so it stays off until you turn it on.

### Tabs, panes and windows

You can split a tab into panes and type into all of them at once. Snippets are reusable commands with variables, and you can chain them into sequences. Their folders start collapsed in the terminal panel, which you can turn off under **Settings → Terminal**. The command palette finds hosts, sessions and snippets.

These three are off by default, under **Settings → Appearance**:

- **Host tree** shows your hosts and folders in a panel to the left of the terminal. Double-click a host to open a new session.
- **Side tab bar** moves the tabs into a vertical rail on the left that you can resize and collapse. It stays visible in the terminal, vault and SFTP views.
- **Show tab numbers** puts a number before each tab, matching the Tab 1–20 shortcuts.

On desktop, open another window with **New window** in the + menu, or with **New Window** in the Windows taskbar if you used the standalone installer. Each window has its own vault view, SFTP browser and terminal tabs. To move a running terminal, drag its tab or split out of the window, or use **Move tab to window**. When you close a secondary window, its terminals go back to the main one.

With **Restore workspace on launch** turned on, quitting from the main window saves the monitor, size, position, selected view, tabs and split layout of every window. Local shells reopen in the directory they were in.

### Containers and monitoring

Voltius lists Docker and Podman containers, Kubernetes pods and Proxmox LXC containers. It also shows live CPU, memory and disk stats and has a process manager.

## Remote desktops

RDP and VNC are built in and don't need guacd or FreeRDP. They open in tabs and splits, go through jump hosts and proxies, and resize to the pane. You can copy text in both directions. Voltius pins a server's certificate on first use. It supports NLA and Kerberos for RDP, and VeNCrypt and Apple Remote Desktop sign-in for VNC.

Phones get touch gestures and a row of special keys.

## Files and databases

SFTP, FTP and WebDAV open in two panes, for transfers between two hosts or between a host and your computer. You can drag and drop, and interrupted transfers resume. A saved pair reopens both hosts and folders with one click. [This post](https://voltius.app/blog/sftp-tar-acceleration) explains how Voltius speeds up SFTP with tar.

My Devices moves files between your own devices over LAN or Tailscale.

The database client works with PostgreSQL, MySQL/MariaDB, SQL Server and SQLite, through your jump hosts if needed. You can browse, query and edit tables on desktop and mobile.

## Sync, import and export

Local network sync goes straight from device to device over LAN, Tailscale or a VPN, without a server. If you prefer the cloud, plugins sync through your own GitHub Gist, Cloudflare or S3 storage. All of them are end-to-end encrypted.

You can import hosts from Termius, MobaXterm, PuTTY/KiTTY, SecureCRT, ZOC, Remmina, FileZilla, `.rdp` files, OpenSSH config and CSV. The export is open JSON.

From SecureCRT, Logon Actions come along as automatic answers, and their passwords are stored encrypted. If you import again, they can be added to hosts you already have without changing anything else. Sessions whose Logon Actions can't be carried over are listed before you import.

## Security and automation

If you have an account, you can protect it with an authenticator app or passkeys. You can also lock the app with biometrics on desktop and Android. [Architecture and security](security.md) describes how the vault is encrypted.

The MCP server gives Claude Code, Cursor or VS Code more than 100 tools. It is off by default and only reachable from your computer. [This post](https://voltius.app/blog/mcp-server) shows what it can do.

Plugins come from the [official registry](https://github.com/VoltiusApp/marketplace) or your own repo. The theme editor is built in.

With `voltius-cli` you can script the setup. Admins can lock settings on a machine and roll out a policy through MDM. See the [CLI reference](https://docs.voltius.app/reference/cli/).
