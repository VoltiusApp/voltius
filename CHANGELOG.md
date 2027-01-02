# Changelog

All notable changes to Voltius are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- A session pre-command can be set once in Settings, under Hosts, and run on every host that follows it, so a fleet of hosts needs one edit instead of one per host. A host can keep its own command instead, under Advanced > Session commands; serial ports keep their own by default.
- On desktop, self-hosted servers can offer sign-in with their own OpenID Connect provider, such as Keycloak, Authentik or Microsoft Entra ID. The server sets the name on the button (#1347).
- The Hosts page can show the hosts from all folders at its top level, below the folders, each with the name of its folder. A button next to the sort menu turns it on (#1381).
- MCP connection tools and plugins can create and change Telnet, FTP, web, VNC and RDP hosts (#1320). A plugin that asks for a type it cannot create now gets an error instead of an SSH host.
- MCP tools and plugins can choose the folder and vault of a new host, identity or key (#1320). A snippet or port forwarding rule is no longer saved into a folder or vault that doesn't exist, where no page listed it.

### Changed

- Host cards on the Home page are wider, with the name and address beside the icon, so longer names fit (#1381).

### Fixed

- Creating a key inside an identity's form no longer overwrites a key made there earlier, after opening another identity or picking another key in between. Both keys are kept (#1370).
- A host form left open no longer puts back an older secret of an automatic answer when another device has changed it since (#1366).
- The same goes for the other secrets of a host form (passwords, keys, passphrases, second factors, sudo and proxy passwords, knock sequences) and for the identity and key forms: once a change is saved, the form doesn't store it again over a newer one from another device (#1369).
- On Android, unlocking with a fingerprint, face or screen lock now opens its prompt when the app starts, without a tap first (#1365).
- On Android, the Copy menu now shows after selecting terminal text down past the bottom of the screen (#1364).
- On Android, a hardware keyboard types in the terminal again right after a selection ends, without a tap first.
- Turning persistent sessions off for a host while its tab is disconnected no longer leaves bracketed paste and focus reporting on after reconnecting, and programs can ask the terminal for its cursor position and colors again.
- On macOS, quitting with Cmd+Q while a web tab is open now remembers whether the window was zoomed.
- Disconnecting a remote desktop with the toolbar button now shows that it is disconnected, with a button to reconnect, instead of a failed connection (#1379).
- Searching or filtering by tag at the top level of the Hosts page now also finds hosts that are in folders, and so does searching on the phone (#1381).

## [0.102.0] - 2027-01-01

### Added

- Sign in or create an account with Google or GitHub, on desktop. A new account gets a recovery key to save. On another device, approve the sign-in from a device already signed in, or use the recovery key. Accounts with a master password still enter it, and can connect Google or GitHub under Settings > Account (#1347).
- MCP snippet tools: saved hosts and background runs. Key, identity and folder tools show more settings.
- Plugins can set the hosts a snippet runs on, with the permission to run snippets.

### Fixed

- A host form left open after an edit no longer saves the host again every second, which held back cloud sync and filled the activity log (#1361).
- Close Tab, Next Tab and Previous Tab now work while a terminal has focus. On Windows and Linux, Ctrl+W still goes to the shell, where it deletes a word (#1348).

## [0.101.0] - 2026-12-31

### Added

- Save the hosts a snippet runs on, by host, by tag or both, then run it on all of them in one click. It is refused everywhere else, with the reason. Snippets without saved hosts work as before. Editing such a snippet on a device with an older version removes its saved hosts, so update your devices first.
- A snippet with saved hosts can run in the background instead of in terminals. No tab opens, and a list shows each host's result and output, also later from the snippet's menu.
- Expand and collapse all snippet folders at once, with two buttons at the top of the Snippets panel in the terminal (#1324).
- Automatic answers now work on Telnet and serial hosts too, for devices with their own login prompt or a menu. On a Telnet host with answers, Voltius no longer sends the saved user name and password by itself (#1331).
- Automatic answers can send the host's saved user name or password, or a secret of their own such as an enable password, which is stored encrypted. An answer can also press Enter alone (#1331).
- The SecureCRT import brings over Logon Actions as automatic answers, with passwords stored encrypted. Importing again can add them to hosts you already have, without changing anything else. Sessions it can't do this for are listed (#1331).
- The command palette can open Home, Hosts, Keychain and Snippets, like the other pages.
- On Android tablets, the app uses the wide screen: a navigation rail instead of the bottom bar, dialogs instead of bottom sheets, and on large windows the host or snippet list next to the terminal and both SFTP panes side by side (#1313).
- The MCP connection tools can set a host's other settings, such as its startup command, proxy and environment variables. New tools change saved identities, keys and folders (#1321).

### Changed

- In team vaults, editing hosts, identities and keys now needs the View secrets permission. Without it, the edit permissions have no effect, also on hosted accounts using an older version. This affects custom roles and member overrides that allow edits without View secrets, and anyone who is denied View secrets on an item. The permission editors say so. When self-hosting, update the server together with the app.
- Changing the plan now opens your account page in the browser. When a payment for added seats doesn't go through or needs a confirmation from your bank, the app opens the invoice instead of only showing an error (#1339).
- Rolling back or deleting a Proxmox snapshot on desktop now asks first, as phones already did.
- Snippet folders now start collapsed each time the Snippets panel in the terminal opens. To start expanded, turn off Collapse snippet folders under Settings > Terminal (#1324).
- Automatic answers now end with the same key code as pressing Enter, so more menus accept them.
- Reconnecting a serial tab by hand now runs the host's pre-command again, as an automatic reconnect already did.

### Fixed

- Opening a page from the command palette now works from the SFTP page too, instead of staying behind it.
- In a dialog, pressing Enter with Cancel focused now cancels, instead of confirming the action.
- In the sign-in and user name prompts, pressing Enter on a button now does what the button says. Enter on Cancel used to connect and save the password.
- Confirming a dialog with Enter no longer opens the same dialog again.
- Serial hosts now use the terminal encoding set in their settings.
- Moving a folder within its vault no longer takes identities, keys or snippets of team hosts inside it out of the team.
- Moving a snippet folder to another vault now moves the folder itself too. Before, only its snippets moved, and a folder moved to a team also stayed in the old vault.
- Proxmox container and snapshot selections now reset when switching or disconnecting SSH sessions, so actions never use a previous host’s selection (#1333).
- Searching snippets in the terminal panel now shows matches in collapsed folders too (#1324).
- Telnet hosts with a saved user name and password now sign in to more switches: prompts such as `Login as:`, `User ID:` or `Username :` are recognised, also when control characters follow them, and pressing a key at "Press any key to continue" no longer turns the sign-in off (#1328).
- SSH connects to switches and other devices whose key exchange uses a 2048-bit group, instead of stopping with "Key exchange init failed" (#1327).
- On Android, changing the display size, turning on bold text or attaching a keyboard with navigation keys no longer restarts the app's screen.
- Plugins that start OpenSSH programs, such as Local SFTP Tab, now reach hosts that sign in with one chosen key of the SSH agent, even when the agent holds many.
- With an agent path set under Settings > Hosts, OpenSSH programs that plugins start for a host now ask that agent too, not the system's.
- Phones no longer install plugins that only work on desktop.
- Deleting an SSH key that hosts or identities still use now asks first and names them.
- Pinning or moving a folder no longer removes its color and icon, and a pinned snippet folder stays pinned after a restart.
- The MCP tools refuse a key certificate that is not one, negative delays, and port knocking on a host without a saved knock sequence, which could no longer connect.

### Security

- Copying or moving a host, identity or key out of a team vault, on its own or inside a folder, now needs View secrets and Copy secrets. Before, a member without them could take the saved password into a personal vault.
- A member who can't view an identity's secrets can no longer link it to another host, or change where a host that uses it connects. The identity stays in the list, greyed out with the reason, and hosts that already use it keep connecting.
- The sudo password snippet no longer types a login password the member isn't allowed to view and copy.

## [0.100.0] - 2026-12-29

### Added

- Host tree beside the terminal: your vaults, folders and hosts in a panel on the left, to open another session without leaving the terminal. Off by default, under Settings > Appearance (#1277).
- Import hosts from FileZilla, read directly on the same computer or from a File > Export file. SFTP and FTP sites keep their folders, notes and saved passwords, except passwords protected by a master password. FTP sites set to use TLS if available are imported with TLS on; switch it off on the host if the server has none (#1295).
- Reopen the last pairs of hosts used in SFTP, on the folders you left. Saved and recent pairs are on the SFTP page, in Omni Search, on Home, in the new session menu and under "Open in SFTP with…" on a host. Recent pairs stay on the device, and one with a team host is forgotten when Voltius closes.
- Insert a saved password into the terminal with Ctrl+Shift+Y (Cmd+Shift+Y on macOS), or with the key button in the phone's key row. The host's sudo and login passwords come first, then the Keychain. Nothing is typed at a shell prompt, and Voltius asks first unless the terminal shows a password prompt. In the default phone row the button replaces `-`, and swiping up on `/` now types `|` instead of `\` (#1296).
- System metrics show every disk and ZFS pool of an SSH host, not only `/`. `/boot` is left out (#1292).
- Show a number before each tab, matching the tab shortcuts. Off by default, under Settings > Appearance (#1307).

### Changed

- Pages opened from a web host may ask you to sign in once more after this update, because each host now has its own address inside Voltius.
- Remote desktop on Linux: signing in to an RD Gateway, or to a host in another domain than the user, now uses NTLM unless `krb5.conf` lists the Kerberos servers (#1253).

### Fixed

- Telnet hosts with local echo on Auto, the default, now connect (#1276).
- A custom font name such as `3270 Nerd Font` or `0xProto` no longer blanks the app, and the font is now used (#1289, #1293).
- A new host, key, identity, rule or snippet is no longer created twice when you keep typing during its first save (#1282).
- An open form shows passwords and keys changed or removed on another device after a sync (#1282).
- Pasting several lines after a tmux session reconnects no longer runs them one by one (#1291).
- Moving a terminal to a new window, Windows Hello and dragging files out of a remote desktop work while a web host tab is open (#1290).
- The Buy seats dialog no longer assumes 3 seats when the subscription can't be loaded, which could have lowered your seat count (#1288).
- The sudo password snippet no longer says shell integration is off when sudo is the first command in a persistent session (#1299). It now sends only when the terminal shows a password prompt, and asks first otherwise.
- Pinching on a trackpad zooms the database ER diagram on Windows (#1078). It also zooms pictures in the SFTP preview.
- The mouse cursor in a remote desktop is no longer too big on high-resolution screens (#1298).
- A remote desktop and its mouse cursor keep the right size when the window moves to a screen with a different scale.
- Local terminals reopened at launch no longer stay blank on Windows, most often right after a reboot.
- Query results exported as Markdown keep their backslashes, and one before a `|` no longer splits the cell.
- Plugins are now told when a host uses the global proxy, not only when it has its own.
- Ctrl+Shift+R, Ctrl+R and F5 no longer reload the whole app on Windows, and Ctrl+P no longer opens a print dialog.

### Security

- Each web host opened through Voltius gets its own hostname where the system supports it, so the webview keeps their pages and cookies apart (#1278, #1286).
- Snippets refuse a host name, address, username or system name that a shell would act on (#1279).
- The DNS library used to find Kerberos servers for remote desktops on Linux is updated (#1253).

## [0.99.0] - 2026-12-26

### Added

- Sign in to a host with a key held by your system's SSH agent: any key it offers, or one you choose. This makes FIDO2 security keys usable. The agent's path is under Settings > Hosts (#1252).
- Telnet hosts for equipment without SSH, off by default under Settings > Hosts. Local echo can be set per host, and PuTTY and SecureCRT imports keep their Telnet sessions (#1224, #1227).
- Save local terminals as hosts, with a shell, working directory, environment variables and startup command. A synced one asks for approval on each device before it starts (#1261, #1268, #1269).
- Automatic answers after login, per host, for servers that show a menu or ask something first (#1246).
- Optional vertical tab bar on the left, under Settings > Appearance (#1243).
- Shortcuts for tabs 1 to 20. macOS uses Cmd+1 to Cmd+0 by default; on Windows and Linux they start unset (#1259, #1270).
- Native window buttons and fullscreen on macOS (#1263, #1265).
- Keyword highlighting accepts regular expressions and works in sessions without shell integration, such as network devices (#1220, #1222, #1241, #1250).
- Pause and resume automatic port forwarding per host (#1262).
- Plugins can add entries to the session tab menu, open a local command in a tab and register shortcuts (#1242).
- New switch in Settings > Terminal, off by default, sends Ctrl+C and Ctrl+V to the terminal instead of copying and pasting. Ctrl+Shift+C and Ctrl+Shift+V still copy and paste (#1267, #1271).
- Hover a file's size in the file browser to see it in bytes (#1233, #1235).

### Changed

- Ports a server opens are no longer forwarded automatically by default: Voltius lists them and asks. If you never changed the old setting, you move to Ask. Settings > Port Forwarding also offers Selected ports, All ports and Off, and each host can override it (#1258, #1262).
- Ctrl+K (Windows and Linux) and F1 now go to the program in the terminal, such as nano or vim, when the terminal has focus. Open Omni Search from there with Ctrl+Shift+P. Outside the terminal, both keys work as before (#1267, #1271).
- Cmd+W on macOS no longer quits the app (#1265).
- user@host labels show the SSH port, and IPv6 addresses are in brackets in front of a port (#1245, #1255).

### Fixed

- Deleted passwords and passphrases no longer come back after a sync, and a failed save shows as not saved (#1228, #1230).
- Edits made while a sync is running are no longer lost (#1231).
- SSH tabs stay open with a new shell when the server reboots or their tmux or screen session is gone (#1257, #1266).
- Closing Omni Search with Esc no longer sends Esc to the terminal on Linux, which broke the next paste (#1273).
- New Host, New SSH Key and other Omni Search commands that open a page now work from Home (#1273).
- Dropping a key file on the key form works in the desktop app (#1260).
- Termius imports keep records that were never synced, and list what could not be read (#1223, #1225, #1226).
- FIDO2 security key files are refused with a clear message instead of failing at sign-in (#1240).
- The window closes from the sign-in screen after a sign-out (#1264).
- Resize handles, the ER diagram and the image preview follow the pointer at any UI scale (#1244, #1250).
- A click or back press right after the screen changes is no longer lost (#1249).

### Security

- Read-only database mode refuses more statements that could change data (#1238).
- Web hosts opened through Voltius can no longer read each other's cookies (#1238).
- A directory name reported by a server can no longer add shell commands to a snippet (#1238).

## [0.98.0] - 2026-12-18

### Added

- Connect to RDP hosts through a Remote Desktop Gateway. The gateway signs in with the host's credentials by default, or with a keychain identity; a gateway certificate your system doesn't trust shows its fingerprint and is remembered once you accept it; `.rdp` files import their gateway. An RDP host on port 443 that drops the connection now suggests setting the gateway (#1207, #1218).
- TLS connections to Voltius servers and SQL databases now use post-quantum key exchange (X25519MLKEM768) (#1213).

### Changed

- On the first sign-in on a new device, the app waits for your data to sync (up to 15 s) instead of opening on empty lists (#1216).
- SQL Server connections use tiberius 0.13, which drops the last copy of rustls 0.21 and its security advisories (#1065, #1217).

### Fixed

- On phones, team folders and hosts no longer show under "Personal" after the first sync; one vault is shown at a time (#1215).
- Android autofill and some keyboards no longer raise an error on every key press right after signing in (#1214).

## [0.97.0] - 2026-12-17

### Added

- Organisations can turn off update checks and automatic update downloads for every machine with a policy (`updates.check`, `updates.autoDownload`). The settings show as managed and greyed out (#1206).
- Release files now come with signed build provenance you can check with `gh attestation verify`, and each release publishes CycloneDX SBOMs for the Rust and frontend dependencies (#1205).

### Fixed

- Bundled terminal fonts such as JetBrains Mono now load on macOS and Linux when the app opens straight into a terminal, instead of staying on the system fallback font, and terminals in hidden tabs pick up the font once shown (#1203, #1204).
- A stray line no longer appears at the right edge of the terminal after quitting a full-screen program such as vim (#1202).

## [0.96.1] - 2026-12-16

### Added

- Set the SSH authentication timeout for all hosts or for one host, for devices that take more than 30 s to sign in. Teams can lock it or limit its range with a policy (#1200).
- Flat UI, a bundled plugin that is off by default, gives the app a flat look (#1188).
- Keyboard focus rings, screen-reader semantics for dialogs and controls, and support for reduced motion and Windows high-contrast mode (#1186).
- Empty states sit in the centre of every page, and an empty Keychain shows one empty state with both add buttons (#1187).
- A JSON backup made by a newer Voltius can be imported, with a warning that some of its data may be left out (#1195).

### Fixed

- JSON export and import no longer lose data without saying so. An export whose secrets can't be read stops with an error, the import summary names links it couldn't restore (including links that files from versions before 0.43.0 stored by ID), a damaged file is refused, and an overwrite deletes the original only once its copy is saved with all its links (#1179).
- Large serial pastes are now sent in full instead of being cut off at 4096 bytes (#1190).
- IME input on Linux and macOS, such as Chinese punctuation or dead-key accents, no longer types twice in the terminal (#1184).
- Fixed colours, scrollbars and the connection spinner now follow the active theme (#1189).
- The drop marker no longer flickers while you reorder tabs in the title bar (#1198).
- RDP file copy: errors are translated, a copy is fetched only once and failed rows stay in the tray, phones show progress and a Cancel button while zipping and can retry a send, and on Linux, files dragged out of the window with spaces or accents in their names now drop correctly (#1192, #1194, #1196, #1197).
- Tapping a greyed-out control in the Containers, Proxmox and Gist Sync plugins now shows why it is off (#1193).

## [0.95.0] - 2026-12-15

### Added

- Bind the vault key to Windows Hello, see whether it is TPM-backed, and let teams require TPM-only Hello (#1130, #1141, #1176).
- Recently deleted vault items can be recovered or erased, and vault versions can be browsed, compared and restored (#1170, #1169).
- The sign-in screen offers saved accounts (#1166).
- RDP file copy: copy files from the remote desktop, drag them out of the window, drop local files onto the remote, on phones, and from the iPad Files app (#1140, #1147, #1153, #1154, #1160).
- RDP and VNC tabs reconnect after a lost connection (#1137).
- Edit a terminal's files in a pane beside it, without overwriting a file that changed since it was opened (#1157, #1156).
- Tree view in the terminal's SFTP panel (#1158).
- Customizable extra-keys row on mobile (#1152).
- Drag to reorder in a Custom sort (#1144).
- Tapping a greyed-out button on mobile shows why it is off (#1155).
- Japanese and Traditional Chinese (Taiwan) languages (#1121, #1125).

### Fixed

- Windows Hello: no plain master password is left behind a binding, a binding whose cleanup fails is undone, and other accounts' remembered passwords are kept (#1133, #1143, #1135).
- RDP and VNC clipboard text is capped at 8 MiB in both directions (#1136).
- After Send files in RDP, Voltius tells you to paste (#1173).
- VNC hosts are never probed by ping (#1174).
- Full-screen terminal apps no longer leave transient modes on after a disconnect (#1172).
- Ctrl+Z no longer touches the vault while the theme creator or a dialog is open (#1167).
- Folders sort with the page's sort menu (#1138).
- The Get started screen shows the error when it fails (#1165).
- Turkish singular cancel message matches English (#1132).
- SSH Config Sync and OpenSSH config import now ignore inline comments in `Host` and `Include` directives. With two-way sync, entries accidentally created from comment words are removed once no syncing device retains them, or detached if linked to an existing host. Review any such entries you edited before updating (#1148).

## [0.94.2] - 2026-12-11

### Added

- RDP sessions use the graphics pipeline when the server offers it, without H.264: Windows sends about half the data while text scrolls (#1123).
- When an RDP desktop fills its pane, Voltius tells the server your display scaling, so text is the right size on high-resolution screens (#1128).

### Fixed

- An RDP server without NLA, such as xrdp, asks for the password when a host has a username but no saved password, instead of showing the server's login screen (#1127).
- An xrdp session no longer drops with "the server closed the session" right after signing in: resizes now wait until the session has started (#1127).

## [0.94.1] - 2026-12-11

### Fixed

- The iOS app builds again, so RDP and VNC hosts reach the App Store (#1124).

## [0.94.0] - 2026-12-11

### Added

- RDP and VNC hosts, built in and free. A remote desktop opens in a tab or a split like a terminal, goes through the host's jump hosts or proxy, and pins the server's certificate the first time you connect. Plain unencrypted VNC shows a warning (#1108, #1113, #1115).
- VNC: VeNCrypt encryption with X.509 certificates, macOS Screen Sharing sign-in, Tight, ZRLE and other encodings, view only, and resizing the remote screen to fit the pane (#1114).
- RDP: NLA, text clipboard both ways, and resizing the remote desktop to fit the pane. Hosts in a domain sign in with Kerberos, through an optional domain controller (KDC) field or the KDC found from the domain, and fall back to NTLM when Kerberos is unavailable (#1115, #1120).
- On phones, remote desktops take touch gestures: tap to click, long press or two-finger tap for a right click, two fingers to scroll, pinch to zoom, and a keys row with Ctrl, Alt, Win, F1-F12 and Ctrl+Alt+Del (#1116).
- Import RDP and VNC hosts from MobaXterm, Remmina and `.rdp` files (#1117, #1119).

### Fixed

- MobaXterm import no longer skips SSH sessions that use a custom icon (#1117).

## [0.93.1] - 2026-12-10

### Added

- Hosts saved by a newer version of Voltius, such as a new kind of host, stay as they are instead of turning into SSH hosts. They show their own protocol, and Connect, Edit, Duplicate and moving to another vault are greyed out until you update. Rename, pin, tags and delete still work (#1109).

### Fixed

- In micro over SSH, Ctrl+V pastes the editor's own copy or cut after a mouse selection. Ctrl+Shift+V still pastes from the desktop, and any OSC 52 copy (tmux mouse copy included) puts Ctrl+V back on the desktop clipboard (#1105).

## [0.93.0] - 2026-12-09

### Added

- Snippets get a variable picker: a button beside Add step, on each script step and in the mobile editor, or Ctrl+Space in the editor. Ask when run… builds a prompt variable from a form, and clicking a prompt variable edits it. New built-in variables: `{{connection.port}}`, `{{connection.os}}`, `{{terminal.cwd}}`, `{{terminal.selection}}`, `{{time}}` and `{{uuid}}`. A target that has no value for one the snippet uses is skipped with a warning instead of getting a half-filled command (#1100).
- A snippet that is exactly `{{connection.sudo_password}}` types each host's saved sudo password into its own terminal, including every pane of a broadcast split. It only goes into a running command, never to a shell prompt (#1093, #1099).
- Install a plugin from a local .zip in Settings › Plugins › Installed. It always asks for its permissions, with a note that no marketplace checked it (#1095, #1097).
- A shared terminal reconnects after a server restart, a crash or a network drop, and picks up the host's current screen (#1103).

### Fixed

- On Windows, Voltius relaunches when its WebView2 browser process exits, instead of showing an empty window that never repaints, as after hours minimized (#1107).
- On Windows, restoring a minimized window keeps split terminals at their size, instead of squeezing them to one row and wrapping their scrollback at 2 columns (#1102).
- Free accounts no longer show a sync error on every launch (#1101).
- A snippet sent to several hosts fills `{{connection.*}}` for each host, instead of using the first host's values everywhere (#1098).
- Pill labels no longer show through panels that slide in from the right, such as Import from .pgpass (#1096).

## [0.92.0] - 2026-12-07

### Added

- Find in the ER diagram matches every table that fits: step through the matches, or narrow the diagram to them (#1079).
- The MCP connection tools can read and edit database hosts and jump hosts.

### Fixed

- A device on a version before 0.90 no longer turns database hosts into SSH hosts when it syncs. Hosts it already turned come back as database hosts if their settings survived. A device that gets such a host for the first time, while signing in, joining a LAN group or syncing, also keeps its settings now when the older device's copy happens to arrive first. Thanks to @Musiker15 (#1080).
- On Linux, the main window and terminal windows can be resized from their edges again, which stopped working in 0.80.0 (#1092).
- On phones, confirmations and dialogs open as bottom sheets, including the remaining hand-built ones (#1087, #1090).
- Calmer cyan for the active tab, readable empty states, and three Voltius theme colours raised to readable contrast (#1089, #1091).
- Hover popovers in panes close even when the mouse leaves without the app noticing (#1088).
- A Coolify Compose database container is found again after a redeploy (#1085).
- MySQL TEXT columns are named by their charset, so they can be edited (#1083).
- The side panel's Font row sets the terminal font size (#1077).
- A second workspace window can be maximized by dragging its title bar and by double-clicking it (#1074).
- The close button on database and editor tabs gets the same hover as other tab close buttons (#1075).
- Picking a pane from the palette focuses that pane, not the one the palette opened over (#1073).

## [0.91.1] - 2026-12-06

0.91.0 was never published, so its changes ship here.

### Added

- A database host now reaches every database on its server: the explorer lists them, each tab remembers its database, and a host setting chooses which ones appear. Hosts saved before this keep showing only their own database.
- Tables open in their own tab instead of a query tab holding a generated `SELECT`. A table tab switches between Data, Structure and DDL, and Open as query copies its `SELECT` into a new query tab. Structure lists columns, indexes and constraints, and DDL shows the `CREATE` statement, read-only, with Copy, on desktop and mobile.
- On desktop, Edit structure in a table's Structure view turns it into a table designer: add, rename, retype, reorder or drop columns, and edit the primary key, unique keys, foreign keys, checks and indexes, then review the exact SQL before it runs. New table… is in the explorer's menus, Tools and Ctrl+K. PostgreSQL, SQL Server and SQLite apply the changes in one transaction; MySQL and MariaDB warn that each statement commits on its own. Production hosts confirm before applying, and changes that lose data confirm on every host. On mobile both are greyed out with "Available on desktop".
- Table tabs scroll through tables of any size: rows load in chunks as you scroll, column headers sort on the server, and the row count shows the database's estimate with an exact count one click away. Long values show a preview and load in full when you edit, copy or export them.
- Result grids number their rows, mark primary and foreign key columns, and show booleans as a coloured dot. Two new settings under Appearance: compact rows, and alternate row colours (on by default).
- Table tabs filter the whole table on the server: add filters by column with operators that fit its type, write your own WHERE condition, or turn a search into "search all rows". Filters are saved with the tab, the row count counts the matches, and "Open as query" keeps them. Thanks to @KyuubiDDragon, whose #996 was the reference.
- On desktop, a row inspector beside the results shows the selected row as a form you can edit (press Space or right-click a row), and cells copied from a spreadsheet paste into the grid as staged changes, adding rows past the end when the whole result is loaded. Right-click a cell to copy its value, or a row to copy, paste, inspect or delete it. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Manual commit mode for database hosts, on desktop and mobile (#1017): switch a session from Auto-commit to Manual commit, and your statements and applied grid changes stay in one open transaction per database until you press Commit or Rollback. On PostgreSQL a failed statement no longer aborts the whole transaction. The status bar shows what the database is doing (running, counting, exporting, committing) and how many statements the open transaction holds. Closing the tab, going back on mobile or quitting asks before an open transaction is rolled back. Thanks to @KyuubiDDragon, whose #996 was the reference.
- The database explorer and the mobile Tables screen list each schema's routines, triggers and sequences, and an expanded table shows its keys, indexes, checks and triggers. Open any routine, trigger or sequence to read its definition in a new query tab, and a table's Structure lists its triggers. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Pin tables and other database objects to keep them at the top of the explorer and the mobile Tables screen, next to the ones you opened recently. Tables show an estimated row count, and Ctrl+K (or the search field on mobile) finds tables, views, routines, triggers, sequences and saved queries of the open database host, with a "Search N more databases" row for the databases not loaded yet. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Import a CSV or TSV file into a table: map its columns, check a typed preview, then import in one transaction with progress and cancel, on desktop and mobile. Tools now open as tabs, from the explorer's Tools menu, a table's menu, or Ctrl+K. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Dump a database or chosen tables to a SQL file (structure, data or both) and restore a SQL file, without pg_dump or mysqldump on the host, on desktop and mobile. Restores run in one transaction when the script allows it and report each failed statement. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Compare the structure of two databases, or one table's rows across them, and get the SQL that makes one match the other, on desktop and mobile. The databases can be on the same server or on two open database hosts. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Copy a table, structure and rows, to another database, schema or open database host, across PostgreSQL, MySQL, MariaDB, SQL Server and SQLite where the column types map, with a preview of the table it will create and notes for anything that changes on the way, on desktop and mobile. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Explain shows the plan of the statement at the cursor without running it, Format SQL tidies the selection or the whole query, and statements that drop, truncate or alter objects, or delete or update every row, ask before they run, on desktop and mobile. Thanks to @KyuubiDDragon, whose #996 was the reference.
- A table's new Relations view lists the foreign keys going out of it and coming into it, from other schemas and databases too, each opening the other table, on desktop and mobile. On desktop, the ER diagram tool draws a schema or the tables you pick as boxes and arrows, laid out automatically, with find, Keys only, zoom, drag and SVG export; "Show in ER diagram" opens it on a table and its neighbours. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Export query results and whole tables to Excel (.xlsx) and HTML, on desktop and mobile; dates and decimals arrive in Excel as real values. Thanks to @KyuubiDDragon, whose #996 was the reference.
- A MySQL, MariaDB or PostgreSQL host can connect through a Unix socket on its last jump host instead of TCP. Pick "Unix socket" in the host form and enter the path. MariaDB and MySQL accounts that use unix_socket then sign in without a password when their name matches the SSH user on that host, for example root when you connect to the server as root. A path typed or pasted into the host field, a connection URL with a socket (`?host=/var/run/postgresql`, `?unix_socket=…`) and a `.pgpass` entry that libpq would use for the socket all open the socket route.
- Server monitor for PostgreSQL, MySQL, MariaDB and SQL Server: live sessions and running queries, locks and who blocks whom, with Cancel query and End session behind a confirmation, on desktop and mobile. Thanks to @KyuubiDDragon, whose #996 was the reference.
- Users and privileges for PostgreSQL, MySQL, MariaDB and SQL Server: users, roles and logins with their memberships and grants; create, drop, change password, enable or disable login, grant and revoke, each confirmed with the SQL it runs, on desktop and mobile. Thanks to @KyuubiDDragon, whose #996 was the reference.
- "Find databases…" also finds PostgreSQL, MySQL, MariaDB and SQL Server installed directly on the host, one host per server, and works on hosts without Docker, and on BusyBox and Alpine hosts without `ss`. When `~/.my.cnf` or `~/.pgpass` holds a login that works over TCP, the host comes with it. Without root, a port Docker publishes is no longer shown as installed, and when the container search fails, a server known only by its port number says it may be a container's port and starts unchosen.
- Saved SFTP pairs: the bookmark button between the panes saves both sides' hosts and folders, and a click on a saved pair above the panes reopens them, on desktop and mobile. Pairs sync across your devices under their own switch in Settings > Sync. A pair whose host this device lacks, or whose local folder was saved on another operating system (Windows against macOS or Linux), is greyed out with the reason. On desktop, the Menu key or Shift+F10 opens a focused pair's menu, and the arrow keys move through it.
- Desktop windows each have their own Vault, SFTP browser and terminal tabs. Open one from the + menu or the Windows taskbar, and Move tab to window carries a running tab or split to another window with its process and scrollback. With workspace restore on, Voltius reopens each window on its monitor with its size, position, view, tabs and splits. Closing a secondary window returns its terminals to the main window.
- A New window shortcut, Ctrl+Shift+N (Cmd+Shift+N on macOS), shown in the + menu and customisable in Settings > Shortcuts. On macOS the Window menu has New Window too.
- Host search finds hosts by connection type: `ssh`, `serial`, `ftp`, `ftps`, `webdav`, `web`, `database` or `db`, and the database engine (`postgres`, `mysql`, `mariadb`, `sql server`, `sqlite`), in the Hosts page, host pickers and Ctrl+K.
- Kubernetes is a built-in plugin next to Docker and Proxmox. It uses the host's own `kubectl` and kubeconfig, on an SSH host or this computer: pods grouped by namespace with status, ready, restarts and age, kept current; a namespace filter; container logs, including the ones before the last restart; a shell in a container as a new terminal tab; and delete pod after a confirm. On mobile too. Thanks to @Musiker15, whose marketplace plugin it is based on.

### Changed

- Toggle Notes panel moves to Ctrl+Shift+M (Cmd+Shift+M on macOS) to free Ctrl+Shift+N for New window. A Notes binding you changed yourself is kept, and if you had given Ctrl+Shift+N to another shortcut, New window starts unbound instead of taking it.
- Updated the bundled SSH library (`russh`) to 0.66. It adds the two ML-DSA host key types, and every algorithm offered before is still offered.

### Fixed

- A MySQL or MariaDB host with a database set lists only that database's tables, instead of reading every database on the server, which took minutes on a busy server and blocked queries meanwhile. Thanks to @Musiker15 (#1008).
- A database running in a container showed as offline in the host list even when it was up. Its reachability check now looks the container up on the host it runs on, the same way opening it does. Thanks to @Musiker15 (#1007).
- Hosts with the same address behind different jump hosts, such as 127.0.0.1 on two servers, shared one reachability dot. Each route now gets its own check.
- In a second workspace window, plugin keyboard shortcuts work and run their command in that window, and the theme creator's element picker, Escape, undo and redo listen there. Replaying a recent snippet, or running one on hosts that were not open yet, opens the new sessions and the split in the window you started from instead of the main one.
- The theme creator's undo and redo follow the Undo and Redo bindings in Settings > Shortcuts, so on macOS they use Cmd instead of Ctrl.
- "Find databases…" offered a database again when the host saved for it opens another database by default. A found database now counts as imported when a saved host reaches the same server: same engine, address or container, port and jump host.
- Changing a host's jump hosts, address or port left its reachability dot showing the old route's result until the next check, up to a minute later. The dot now clears and the new route is checked at once.
- SFTP downloads keep several reads in flight instead of waiting for each chunk, so a download is no longer held to one chunk per round trip (#1026). Uploads keep more writes in flight too. On a slow link a request now waits up to 60 seconds before the transfer counts as stalled and resumes.
- The active database query tab and SFTP editor tab showed black text on dark themes. Ten theme colours that were read but never defined now use the theme, so hover fills, the read-only badge, role and invite hovers, and danger text on mobile follow it too.
- Closing the enrol window right after the sign-in outcome appeared could leave the new account out and the window open.
- The Monitoring and Process manager plugins move to 1.3.8 and 1.3.9, so their published bundles match the ones built into the app.

## [0.90.1] - 2026-12-03

### Fixed

- "Find databases…" also finds databases running from a custom image built on a database image, such as Postgres with a backup tool added, and containers that expose a database port. Unrelated containers may show up too; untick them in the preview (#1005)

## [0.90.0] - 2026-12-03

### Added

- A database client, on desktop and mobile. A database is a host: PostgreSQL, MySQL/MariaDB, SQL Server and SQLite, directly or through the host's jump hosts, with TLS, a CA certificate, an environment tag and a read-only mode. Browse tables, run queries in tabs with history and saved queries, edit table rows from the results grid with staged changes, and export results or whole tables as CSV, TSV, JSON, NDJSON, SQL or Markdown. MCP clients get database tools, always read-only. Thanks to @KyuubiDDragon, whose #996 started this work (#997, #1000, #1001, #1003)
- "Find databases…" in a host's menu lists the database containers running on it and imports the ones you pick as database hosts (#1004)
- SSH hosts can connect through a ProxyCommand, such as `ssh -W %h:%p bastion` or `cloudflared access ssh`, and `~/.ssh/config` hosts that use one are imported (#980, by @Musiker15)
- "Shared Connection" in a host's advanced settings lets new tabs of the host open on a connection another tab already holds, with no second sign-in or 2FA, like OpenSSH's ControlMaster (#981, by @Musiker15)
- Wake-on-LAN: hosts can store a MAC address, wake the machine before connecting and wait for it to boot, or send a wake packet with "Send now" (#982, by @Musiker15)
- A local tunnel can forward to a Unix socket on the server, like `ssh -L 2375:/var/run/docker.sock` (#983, by @Musiker15)
- On Windows and Linux, Voltius can open `ssh://` links, and "Create desktop shortcut" in a host's menu makes a file that opens the host (#984, by @Musiker15)
- The Containers panel, container tabs, file browser and MCP tools work with Podman. A host that has both Docker and Podman shows a switch (#985, by @Musiker15)
- Keychain keys can carry an OpenSSH user certificate and sign in with it (#986, by @Musiker15)
- Voltius learns the other host keys a server proves after sign-in (UpdateHostKeys), so a planned key rotation no longer shows a "host key changed" warning (#987, by @Musiker15)
- Known Hosts has a "Certificate authorities" section. A server whose host certificate a trusted authority signed connects without a fingerprint prompt (#988, by @Musiker15)
- German (#989, by @Musiker15)
- Servers that ask for a verification code or one-time password at sign-in now work: Voltius shows the question, and can fill in a TOTP code from the vault (#990, by @Musiker15)
- Import SSH keys, hosts and credentials from 1Password, Bitwarden and Proton Pass through their CLIs. Later changes in the password manager are listed, and you choose which to take over (#991, #994, by @Musiker15)
- Ctrl+Alt+T opens your preferred local shell in a new tab, from anywhere in the app. It can be changed in Settings → Shortcuts (#993, by @reyo)

### Changed

- The Docker plugin is now called Containers
- The Tailscale SSH browser check groups the host, message and actions in one card that fits narrow panes (#998, by @reyo)

### Fixed

- A theme from a plugin is applied again after a restart or a settings sync, instead of the window staying on the default colours (#992, by @reyo)

## [0.89.0] - 2026-11-30

### Added

- In a shared terminal, the host can hand control to anyone by clicking or right-clicking their avatar, without waiting for them to ask, and take it back the same way. The participant chips in the Share menu open the same menu. On mobile, tapping the avatars opens a People sheet (#978)
- The host can remove someone from a shared session. They are disconnected, see "Removed by the host", and can't rejoin that session (#979)
- A guest who has control can hand it back to the host from their own avatar, and anyone can copy a participant's @handle from the same menu (#979)

## [0.88.5] - 2026-11-30

### Fixed

- Clicking an empty part of the title bar closes an open menu or popover again, such as New session, notifications or share (#977)

## [0.88.4] - 2026-11-30

### Added

- A public TestFlight beta for iPhone gets each version as soon as it is released, before App Store review: https://testflight.apple.com/join/fmM14xtc (#972)

### Fixed

- Double-clicking an empty part of the title bar on Windows maximizes the window again, and double-clicking it again restores its previous size (#976)

## [0.88.3] - 2026-11-29

### Fixed

- The Android app no longer crashes as soon as you open a host (#973)
- Someone invited to a shared terminal while their app was closed now sees the invite when they open it, even if they are in no team

## [0.88.2] - 2026-11-29

### Fixed

- Closing a Proxmox host tab no longer breaks the LXC (`pct exec`) and docker exec tabs opened from it, which used to reconnect to a shell on the host. A container tab that drops reconnects into its container, on a connection another tab of the host still holds when there is one, so it needs no new login. Tabs dropped together share one reconnection, a container that is gone shows its error instead of retrying, and the container's SFTP panel keeps working after the host tab closes (#970)

## [0.88.1] - 2026-11-28

### Changed

- Ctrl+F in the file editor, notes and code fields opens the same find bar as the terminal, translated, with match count, case / whole word / regex toggles and a replace row for editable files

## [0.88.0] - 2026-11-28

### Added

- `voltius mcp` no longer fails in MCP clients that start while Voltius is closed. It answers with no tools, connects once the app starts and tells the client its tools changed, and falls back to no tools if the app quits (#965)
- When Tailscale SSH asks for a browser check, the connection steps show the server's message and the check link under Authenticating. On Android the visible terminal opens the link in the browser (#964)

### Security

- On Windows, `voltius mcp` only connects to an MCP pipe served by the same user, so another user's process holding the pipe name cannot receive requests

## [0.87.2] - 2026-11-28

### Fixed

- Ctrl+F search in the file editor, notes and code fields no longer closes a moment after it opens (#963)

## [0.87.1] - 2026-11-27

### Fixed

- Double-clicking in Midnight Commander and other apps that use the mouse opens folders again when Drag selects text is on. Dragging still selects text (#962)

## [0.87.0] - 2026-11-27

### Added

- Tailscale SSH check mode: when a server asks you to approve the connection in your browser, Voltius shows the link with Open, Copy and Cancel and waits for approval, also through jump hosts; username-only hosts can connect (#957)
- NetBird SSH: hosts that require NetBird sign-in run your identity provider's device sign-in (verification link and code) and send the token only to the pinned host key; settings live in the host form (#958)
- File uploads and downloads run concurrently, four at a time by default, adjustable from 1 to 10 in Settings → SFTP; FTP servers that limit logins wait for a free one (#960)

### Fixed

- The window size, position and maximized state, and whether the right panel is open, are restored after a restart (#952)
- Closing a tab while it connects cancels the connection instead of leaving it running in the background (#957)
- A quick-connect host is saved only once the connection succeeds (#957)
- Mobile shared terminals: avatars in the control bar no longer overlap, and the Hosts strip is called Shared Sessions since it also lists direct shares (#959)

## [0.86.0] - 2026-11-26

### Added

- Join shared terminals from the mobile app: Join from the notification, the Team sessions strip on the Hosts screen, or join by code; watch the session, request control and type once the host grants it
- The mobile Account page shows your @handle, with Copy and Choose/Change handle

## [0.85.1] - 2026-11-26

### Fixed

- Persistent sessions no longer close instantly on hosts without standard terminfo, such as Entware routers: the tmux Voltius installs now carries its own terminfo, already-installed copies are replaced automatically, and a tmux that cannot start falls back to a plain shell (#951)
- GitHub Gist Sync polls at the default 60-second interval after sync is set up during a session (#949)

## [0.85.0] - 2026-11-26

### Added

- Clear the terminal with Ctrl+Shift+K (Cmd+Shift+K on macOS) or from Omni. The screen and scrollback are wiped without stopping the running program, so a `tail -f` keeps going on a clean screen (#946)
- Select all terminal output with Ctrl+Shift+A (Cmd+Shift+A on macOS), or copy or save the whole output to a file from Omni (#947)

### Fixed

- Ctrl+K opens Omni again while a terminal has focus, including right after launch when a session is restored (#944)

## [0.84.1] - 2026-11-24

### Fixed

- On desktop, the terminal takes the keyboard again when you come back to it from the SFTP view or a split tab, so you can type without clicking into it first (#940)

## [0.84.0] - 2026-11-24

### Added

- Persistent sessions on hosts without a recent tmux: Voltius offers to install its own tmux in ~/.voltius/bin (no root), so full-screen apps, mouse and true colour work. It keeps that copy up to date unless you turn it off in Settings → Hosts (#942)

## [0.83.1] - 2026-11-24

### Changed

- On phones, panning cut-off lines in full-screen apps is now a two-finger sideways drag, and a one-finger sideways swipe switches sessions everywhere again. Two fingers spreading or closing still zoom (#938)

## [0.83.0] - 2026-11-24

### Added

- On phones, a sideways drag in full-screen apps such as less, vim and htop sends Left/Right arrows, so lines cut off by `systemctl` and `journalctl` (which page through `less -S`) can be panned. In the normal shell a sideways swipe still switches sessions (#938)

## [0.82.0] - 2026-11-24

### Added

- On phones, a "Jump to bottom" pill appears while you read the terminal's scrollback; one tap returns to the live prompt. A released scroll swipe now keeps gliding instead of stopping dead (#932)
- On Android, with a physical or Bluetooth keyboard attached, the extra-keys row is replaced by a floating button that opens the keys drawer, giving the terminal more room (#933)

### Changed

- Updated i18next to 26.3.4 (#937)

## [0.81.0] - 2026-11-24

### Added

- On phones, edit files from SFTP: Edit in a file's actions opens it full screen with Save and Auto-save. Leaving with unsaved changes asks to save or discard; read-only device shares open read-only (#923)
- The SFTP browser reopens the folder you last browsed on each host instead of starting at home, on desktop and mobile. If the folder is gone it falls back to home (#923)
- On Android, a keys drawer at the end of the extra-keys row: Nav (Home, End, PgUp, PgDn, Ins, Del), readline shortcuts, F1–F12 and the panel shortcuts, plus a Shift latch next to Ctrl and Alt (#919)
- On phones, a dropped session reconnects under a slim banner at the top; the terminal output stays visible and scrollable instead of being hidden by a full-screen overlay (#922)

### Fixed

- On Android, Enter from the soft keyboard always sends a carriage return, so it works in nano, and typing scrolls the terminal back to the prompt (#920, #921)
- On Android, the Ctrl and Alt latch (and Volume Down as Ctrl) now applies to Enter, Backspace, Delete and arrow keys from the keyboard, and pressing a key no longer throws away a text selection (#919)
- On Android, physical and Bluetooth keyboards type into the terminal, including Ctrl/Alt combinations, F-keys and Esc (#922)
- On phones, swiping scrolls full-screen apps such as vim, less, htop and tmux, and a double tap is a double click in apps that use the mouse, such as mc (#922)
- On Android, the dragged selection handle stays on screen while the selection autoscrolls past one screen (#892)

## [0.80.0] - 2026-11-21

### Added

- Web (HTTP/HTTPS) hosts: open a host's web interface (Proxmox, a router, a NAS) in a tab next to its SSH sessions, from the host list or quick connect (`https host:port`). Self-signed HTTPS certificates are pinned on first use and listed under Known Hosts; a different certificate later is refused. Desktop only (#918)

### Fixed

- Team vaults: an app that is already running now picks up a rotated team key right away, instead of keeping the old key until it restarts (#912)
- Team vaults: a newly invited Owner or Manager no longer creates a replacement team key on sign-in, which could leave existing members unable to see shared hosts (#911)
- Team vaults: items that cannot be decrypted are now reported, with a count on the vault pages, instead of disappearing silently or showing the vault as empty (#913)

## [0.79.0] - 2026-11-18

### Added

- On iPhone and iPad, upload files to SFTP: tap Upload to pick photos or files, or drag files onto the SFTP panel. Large files upload in chunks and can be cancelled (#910)

### Changed

- The iOS app icon is now the borderless one used on Android, so its edges are no longer cut off on the App Store and home screen (#907)

### Fixed

- On iOS, the command palette no longer lists settings pages that only exist on desktop (#908)
- Settings no longer shows two lists both called devices: the Devices section is now "File sharing" and Sync's "Your devices" is now "Cloud copies" (#909)

## [0.78.0] - 2026-11-18

### Added

- Host environment variables accept a pasted .env file: paste `KEY=value` lines into any key field to add them all at once, or switch the panel to its .env view to edit every variable as text with syntax colouring. Lines that are not valid variables are listed and ignored. "Copy as .env" and "Download .env" export them (#905)
- .env files opened in the remote file editor use the same colouring: keys, values, comments and invalid lines (#905)

### Fixed

- Host environment variable values no longer show in the terminal, in the remote shell history or in session logs when connecting. They now reach the host through a private temporary file that deletes itself once loaded (#906)
- The iOS App Store build carries the approved French encryption declaration, so the app can be listed in France (#904)

## [0.77.0] - 2026-11-17

### Added

- Installing or uninstalling a plugin now does the same on your other devices. Each plugin card has a "Keep on this device only" / "Sync to my devices" button, and a toast on the other device lets you skip an install or keep a removed plugin there. Plugins installed by your organisation, from a local file or URL, and plugin updates do not sync (#902)
- Double-click the handle between split panes to reset that split to the middle (#903)

### Fixed

- On Windows, starting a scan in the Disk Usage plugin no longer crashes the app (#898)
- On Android, a long-press while the keyboard is open now selects the text you pressed, and the terminal no longer flickers when the keyboard opens or closes (#900)
- Members page toolbar buttons match the other pages, Invite › People rows no longer wrap, and the role filter chips are readable (#901)
- Choice chips and cards across the app now show an edge on hover, and Omni search tiles use white icons (#899)

## [0.76.1] - 2026-11-17

### Changed

- The default Voltius dark theme separates surfaces more clearly: pills, chips and secondary buttons stand out from panels, and borders are a soft translucent white (#896)

### Fixed

- In object permissions, the selected subject (Everyone, a role or a member) and the Allow / Inherit / Deny state are now easy to see, and selected role chips, including Member, are clearly marked (#896)
- Hovering a theme card in Settings › Appearance no longer hides its outline, enabled plugins are outlined more strongly than disabled ones, and Import source choices show an edge on hover (#897)

## [0.76.0] - 2026-11-16

### Added

- View as member and Preview as role, on Business teams. An admin sees a team vault exactly as a member or a role sees it, read-only. Items they cannot see show as faded placeholders, Why explains any item, and access changes can be tried as a draft, then saved or discarded. On desktop it opens from a member's panel, the Members list menu or a role card. On mobile it opens from the member screen or vault settings › Roles. Needs the matching server update (#891, #895)
- Native Members screens on mobile: a members list with search, a selection mode for changing roles or removing several people at once, an Invite button, and a member screen with roles, permission overrides and the member's vault key. More › Members and vault settings › Members now open the same list (#893)
- Moving or copying an item to another vault brings what it references with it: a host's jump hosts and startup snippets, a snippet's nested snippets and a rule's hosts (#890)
- Plugins can run a command on a session's host and read its output, behind a new "Run any command on your hosts" permission (#894)

### Fixed

- When a team vault loses a host or your Connect permission, or you leave the team, open terminals, port forwards and SFTP browsers on that host now close (#888)
- On Windows, accounts no longer fail to save to the account switcher with a "longer than the platform limit" error (#887)
- "Linked to" now appears for identities in team vaults, and on keys (#886)
- A Teams or Business owner with no seat cap now sees unlimited seats in Settings › Account instead of 3 (#889)
- On mobile, a long-press in the terminal no longer pastes the clipboard, and the Paste button now appears when you long-press an empty cell (#892)

## [0.75.1] - 2026-11-15

### Fixed

- A copied folder keeps its icon and colour, along with those of its subfolders, whether pasted in the same vault or another one (#885)

## [0.75.0] - 2026-11-15

### Added

- Invite screens show the seats of the team you are inviting into, and ∞ when that team has no seat cap. An own Teams or Business plan with no cap now reads as unlimited in Settings › Account. Needs the matching server update (#882)

### Changed

- Permission rows show the effective result in colour, green for allowed and red for denied, including when an explicit Allow or Deny is set. On an object's Everyone and role tabs, "with exceptions" appears when a more specific role or member rule changes the result (#883)

### Fixed

- On mobile, snippets and folders have a Permissions section, as on desktop (#884)
- A folder copied in one vault can be pasted after switching to another vault. It was reported as gone and skipped, and its nested folders and their contents were dropped (#880)

## [0.74.0] - 2026-11-14

### Changed

- Notifications have a new look. Each one is a slim band in the status bar's style, all the same width, with a badge showing where it comes from: the host's icon and colour as on its tab, or the plugin's icon. The host or plugin name sits beside the message, and the notifications menu uses the same badges (#878)

## [0.73.1] - 2026-11-14

### Fixed

- The app no longer says your subscription has expired when it hasn't. The warning could appear when the app briefly failed to read your session after reconnecting to the server, even on a paid or Business plan. It now shows only once the change is confirmed (#877)

## [0.73.0] - 2026-11-14

### Added

- Your 14-day Pro trial now starts when you choose. A one-time window offers it, and you can also start it from the title-bar badge, from Settings › Account, or when you reach a Pro limit such as a second vault or real-time sync. Accounts that already used their trial get a fresh one. Needs the matching server update (#876)
- Teams can be tried free for 14 days, with up to 10 teammates and no credit card. Start it from Members, when you share a vault or invite someone, or from Settings › Account (#876)
- When a trial or subscription ends, a one-time window shows what pauses and what stays free. If a payment fails, it shows how to update the payment method. Team members are told when their team's trial ends (#876)
- In the last 3 days of a trial, the title-bar badge shows the days left (#876)
- Nothing changes on self-hosted servers or in the store builds (#876)

### Fixed

- Ctrl+F focuses the settings search even when a page or a terminal had focus (#875)

## [0.72.0] - 2026-11-13

### Added

- Settings has a search field that finds every setting across sections, on desktop and mobile. Results are ranked by how well they match, the UI language and English both match, and one typo is tolerated. `/` or Ctrl/Cmd+F focuses it (#870, #872)
- A Changed view in Settings lists every setting that differs from its default, with live controls, per-row reset with Undo, and Reset all. Every settings row now shows the changed dot and a reset (#870)
- OmniSearch finds every setting: each on/off setting is a quick toggle, and any other setting opens Settings filtered to it (#870)
- Sign-up and Add account have a "Have an invitation link?" field. Paste a team invitation link to register with the invited email, even on a server with registration closed (#871)

### Changed

- Terminal scrollback defaults to 10,000 lines. A saved 50,000 (the old default) moves to 10,000 once; other values are kept (#870)

## [0.71.0] - 2026-11-13

### Added

- Settings › Appearance has a Time format setting: Automatic (follows the app language), 12-hour or 24-hour. It applies to every time the app shows (sync menu, audit logs, SFTP dates, vault backups, theme schedule) and syncs to your other devices (#865)

### Fixed

- On mobile, the two-key buttons in the terminal extra-keys row show their alternate in a bubble above the key when held or swiped up, and send it on release. Holding an arrow sends its alternate instead of repeating (#866)

## [0.70.0] - 2026-11-13

### Added

- Members › Security now shows a Vault key health card: the team key version, whether a new key is due after someone left, how many items still use an older key, and how this device's last try went. Items stuck on an older key are listed with the reason, and an item that can't be decrypted, or is left over from a deleted item, can be removed so the vault can get a new key again. Retry now runs the existing rotation on demand. Available on every team plan (#796)
- Settings › Account lists the devices signed in to your cloud account, with the platform, when each signed in and when it was last active. You can sign out one device, every other device, or everywhere; a signed-out device loses server access at once and is asked to sign in again, and its local data is kept. `voltius-cli sessions` lists and signs out devices from the command line, and CLI sign-ins are tagged. Needs the matching server update (#794)
- Cloud sync now reports a partial sync instead of a clean one when another device's copy couldn't be downloaded or read: the sync icon turns amber, the sync menu says how many devices failed, and Settings › Sync lists each of your devices with what went wrong and what to do. Retry downloads a device's copy again, including one that couldn't be decrypted, and Remove deletes a device's copy from the server. `voltius-cli sync status` prints the same results (#795)

## [0.69.1] - 2026-11-12

### Fixed

- Switching between a vault page and a terminal tab, and between vault pages, no longer lags: the History panel mounts its first 50 commands and renders more as you scroll, and the terminal behind a vault page stops resizing to the vault layout and redrawing its minimap (#861)

## [0.69.0] - 2026-11-12

### Added

- Lock a tab to keep it from being closed by accident: its close button becomes a lock, and Ctrl/Cmd+W, middle-click, the tab menu, "Close all" on a host and "Disconnect all" leave it open (the lock wiggles, and bulk closes say how many locked tabs were kept). Click the lock to unlock. In a split, each pane locks on its own. Typing `exit` still closes the tab. Plugins and AI agents get a `tab_locked` error instead of closing it. Lock from the tab menu, the pane menu, the command palette, or a long-press on a terminal chip on mobile (#859)
- Pin a tab to keep it first in the tab bar as a compact icon. Pinned tabs never join a host group. Lock and pin are kept on this device across restarts and are not synced (#859)
- "Pin session list" in the tab menu is now "Show in side panel" (#859)
- Settings › Appearance and the Themes side panel now list marketplace themes you don't have yet, with a Get button that installs and applies one in a click. Installed theme-only plugins can be removed from the same place, and "Browse all in marketplace" opens Plugins on the `theme` tag. Get and Remove are greyed with a reason when a policy, the app version or the platform rules them out (#853)
- Owners can invite a new teammate directly as Owner, from Members and from a vault's share sheet. Every Owner invite asks for confirmation first; the primary owner and billing do not change. Other roles see the Owner choice greyed out (#847)
- Team audit events are queued on the device and retried until the server accepts them, so a network drop or server error no longer leaves a gap in the team's audit trail (#852)
- While the live sync connection is open, Voltius checks the server about every 10 minutes, and refetches only the team vaults that changed (#855, #858)

### Fixed

- Locked tabs: "Disconnect all" now counts only the tabs it will close and says how many locked tabs stay open, or that nothing can be disconnected when every tab is locked. Ctrl/Cmd+W on a locked tab grouped under a host briefly shows a lock on the host's tab. The lock wiggles again on every refused close, and a pin is saved right away. A plugin or AI agent closing a serial session now waits until the port is released, so reopening it straight away no longer fails as busy (#860)
- Switching tabs and opening the right side panel no longer lag while the History panel holds a long history: rows no longer re-render on every tab switch, and rows out of view skip layout (#857)
- The terminal minimap no longer redraws in background tabs, and resamples a terminal with streaming output at most five times a second instead of on every frame, cutting idle CPU use (#857)
- After sleep, a Wi-Fi drop or a reconnect, team vaults now pick up a teammate's edits made in the meantime instead of waiting for an app restart (#856)
- One failed sync request no longer closes a live sync connection that is still receiving heartbeats (#782)
- Requests that find the session expired now share one token refresh, so a burst of them no longer trips the sign-in rate limit for that network (#848)
- Signing up through an invitation that is no longer valid now says you were not added to that team, including after "Add another account" (#849, #850)
- The share sheet's email invite button names the address it sends to (#851)

## [0.68.0] - 2026-11-11

### Added

- On macOS, Voltius reads a configuration profile pushed by an MDM (Jamf, Intune, Kandji, Mosyle) as machine policy, with the same keys as Android and iOS: `policy`, `server_url`, `server_allow_other` and `enrollment_token`. Only device profiles count. Where the profile and `policy.json` both set a key, the profile wins, and `voltius-cli policy check` warns about the overlap. The Free plan row now reads "Managed configuration (MDM)" (#842)
- On a machine enrolled through its machine policy, the enrolling team's policy now applies whichever account is active: signed out, offline accounts, accounts on other servers and accounts outside the team. Voltius keeps it on the device, so it also applies at startup without a connection. Rotate and Revoke in the Members share sheet now say what happens to enrolled devices (#845)

### Fixed

- On macOS, Ctrl key combinations now reach the terminal (Ctrl+C, D, Z, R, L, V, K, F, …). App shortcuts moved to Cmd: Cmd+C / Cmd+V copy and paste in the terminal, Cmd+K opens the palette, Cmd+W closes a tab, and Settings shows them as Cmd. Ctrl+Tab, Ctrl+Space and Ctrl+Option+D stay on Ctrl because macOS uses the Cmd versions. On Linux and Windows, holding the Super/Windows key no longer triggers a Ctrl shortcut (#843)

## [0.67.1] - 2026-11-10

### Added

- Machine policy: IT can lock Voltius settings on a computer with a policy file (`/etc/voltius/policy.json` on Linux, `%ProgramData%\Voltius\policy.json` on Windows, `/Library/Application Support/Voltius/policy.json` on macOS), written by hand, by Ansible or with `voltius-cli`. Locked settings show "Managed by your organization" and can't be changed in the app, the command palette or over MCP. The file can also hold defaults, which apply once and stay changeable. Free on every plan (#757)
- `voltius-cli` ships with the desktop app, and Homebrew and the Windows installers put it on PATH. Besides the policy file, it sets settings (`config get|set|import`), plugins (`plugins list|install|enable|disable|remove`) and the sync server, so a machine can be set up before anyone signs in. A policy can install plugins, force them on or off, or forbid installing more (#757)
- On Android and iOS, Voltius reads the managed configuration your company's MDM pushes (Android Enterprise managed configurations, Apple Managed App Configuration) as the phone's machine policy, with the keys `enrollment_token`, `server_url`, `server_allow_other` and `policy`. Problems with the configuration are reported back to the MDM console. Free on every plan (#757)
- Team policy (Business): a team admin imports a policy.json-format document in Members › Security › Device policy, and every member's Voltius applies it while that team account is active. It can only tighten a machine policy, and locked settings show "Managed by" with the team name. The existing lock policy becomes two keys of this document (#757)
- Enrolment tokens (Business): a team admin creates one company-wide token in a team vault's share sheet › Links › Device enrolment, with allowed email domains, admin approval or both, and approves or denies people waiting in Members › Join requests. IT can run `voltius-cli enroll <token>` on each machine, and people can sign in to their company from the first launch screen, an enrol link or a token pasted into the command palette. Join requests waiting for approval show their status in notifications (#757)
- `voltius-cli login` signs in to a Voltius account from a terminal, with a two-step or recovery code when the account uses one, so IT can set up a machine without opening the app. `voltius-cli whoami` shows who is signed in (`--json` for scripts) and `voltius-cli logout` signs out and removes this account's data from the device. Accounts that sign in with a passkey finish in the app (#757)
- On Windows, Voltius only trusts a machine policy file written by `voltius-cli` as Administrator or SYSTEM. A file copied into `%ProgramData%\Voltius` by hand, or a policy folder a standard user could write to, is ignored until you re-import it with `voltius-cli policy import --replace` (#757)
- A machine policy can now lock every setting it accepts: language, proxy, terminal shell, cursor style, keyword highlight rules, SFTP refresh interval, keepalive, detached session lifetime and theme location. It can also limit a setting to a range instead, such as a session lifetime of at most 24 hours or a choice of English and French. Settings shows "Managed by your organization" or the allowed range, and greys out choices outside it. Admin keyword rules are added above the user's own. `voltius-cli policy set` takes `--min`, `--max` and `--allow` (#757)
- Remember master password (Settings › Account › Session security), on by default. Turn it off and Voltius never keeps your master password in the system keychain and asks for it at launch (#771)
- Favorite commands: star a command in the History panel to keep it in a Favorites group above Recent. Favorites have no size limit, survive Clear all, and sync to your devices with your snippets. Click the host name under a command to show only that host's history (#823)
- First launch now leads to a first connection: with no hosts, the home page shows an address field (`user@host` connects right away, an invite code joins), New Host, and an import of your `~/.ssh/config` hosts when it has any. Account creation shows the password, warns that a master password can't be recovered, and asks for at least 8 characters (#759)
- Once you have hosts, the top of the home page is one connect field: `user@host[:port]` connects, an invite link or code joins, and anything else opens Ctrl+K search with your text (#763)
- On phones, the terminal's ⋮ menu now also opens History, Notes and Proxmox (#824)
- Drag the left edge of the terminal's right side panel to resize it, from 300 to 560 px. Double-click the edge to reset it (#821)

### Changed

- A machine policy can no longer lock `appSettings.plugins.overrides`. Such an entry is now reported as an error and ignored; use `plugins.enabled` and `plugins.disabled` instead. As a default it still works (#757)
- Command history keeps a line only once the terminal has echoed it back, so what you type at password prompts (`sudo`, `su`, `passwd`, key passphrases) is never saved. Tab-completed, arrow-edited and Ctrl+R lines are no longer recorded either. A new Command history switch in Settings › Terminal turns recording off and deletes what was saved (#769)
- The Plan card lists only what each plan adds. Free now lists the command line, machine policy and mobile managed configuration (#757)
- The command palette shows clearly which row Enter will run, and host rows show `user@host`. Ordinary words are no longer taken for invite codes and ranked first; a failed join shows an error (#760)
- The home page works from the keyboard, host cards share one layout, and the live Team Sessions card shows who is sharing and since when (#762, #774)
- Secondary text now reaches WCAG AA contrast in every built-in theme; in Nord and Tokyo Night it was close to invisible. In Voltius Light, fields and switched-off toggles stand out from cards, and every placeholder uses the theme's dim text colour (#761, #809)
- Context menus and dropdowns fade in and out (#829)
- Tauri 2.12.5: a slow file load no longer freezes every window (#755)

### Fixed

- Settings › Appearance and Settings › Terminal now use the same card background as the other Settings pages. Their cards had a different colour, most visible in light themes
- Dragging to select text over split tmux panes stays inside the pane you started in, and links wrapped across lines open whole (#835)
- On iOS and Android, signing out or deleting the account now returns to the welcome screen; the app used to keep showing the old account until restarted (#831)
- Android: the app now loads on devices with 16 KB memory pages (#833)
- A sync that fails with a server error now retries on its own (5 s, backing off to 5 min) instead of waiting for the next edit. A server answering with errors is no longer reported as synced (#780)
- Teammates no longer lose sight of your open team-vault terminal after your connection to the server drops and comes back (#791)
- AI agent file tools reopen an SFTP connection that died instead of failing until restart, and report it as lost (#766)
- A server that offers only SHA-1 algorithms now says to turn on Legacy Algorithms for that host, with a button that does it and reconnects, instead of a raw "No common Kex algorithm" error (#764)
- Quick connect understands IPv6 addresses and rejects invalid ports
- New hosts, folders and snippets are created in the folder you are browsing, and in that folder's vault. Every page shows the same empty-folder message (#776, #816)
- Members: inviting with several roles gives every role, not just the first; undoing a bulk role change only touches the members it changed; a partly failed bulk removal says so and keeps undo; a failed invitation email shows a warning
- A team removed from your account while a removal event was missed is now cleaned up on the next team list refresh, so its secrets don't stay on the device (#785, #790)
- Windows: uninstalling the NSIS build forgets its install folder, so a later MSI install no longer goes into the old per-user folder

### Security

- russh 0.65.0, pageant 0.2.5 and zip 9.2 for security advisories. Windows updates are now extracted with zip 9.2, and Tauri 2.12.5 binds channel payloads to the window that created them (GHSA-w28w-mhc8-qvjv) (#754, #755)

## [0.66.0] - 2026-10-31

### Changed

- Cloud sync is much faster. Devices whose data hasn't changed since the last sync are skipped, and the rest download in parallel and merge in one step, so the first sync after launch no longer takes up to a minute (#749)
- Voltius Cloud now sits above Local network in the sync menu and the Android sync sheet. Plugin sync providers (Gist, Cloudflare, S3) stay below Local network (#750)

### Fixed

- A sync requested while another was running is no longer dropped. It now runs right after the current one, so a remote change or local edit no longer waits for the next sync (#749)

## [0.65.0] - 2026-10-31

### Added

- Local network sync: your devices now sync directly with each other on the same network, with no server in the path and no internet needed. It is free on every plan and on by default. Devices signed into the same account find each other automatically; installs without an account pair once by comparing a 6-digit code. Beyond the Wi-Fi, devices also reach each other over Tailscale, private IPv6 and addresses they remember. The sync menu and the Android sync sheet show each nearby device, with pause and Forget (#729, #730, #731, #737, #741, #742)
- My devices: your own Voltius computers appear in the SFTP host picker, so you can browse and move files between them like any other host, on the same network or over Tailscale. Files never go through Voltius servers. A computer shares only the folders you pick in Settings › Devices › File access (off by default, optionally read-only), and asks before a device's first access. Android can browse your computers but can't be browsed yet. Needs a Voltius account (#735, #739)
- Team and Business seat members now get their team's plan everywhere in the app, including cloud sync. Every plan display (title bar, Settings › Account, sharing and limit popups) reads the same, for example "Teams · through your seat in Acme" (#740)
- Persistent sessions now close on their own once no device has been attached for a set time, but only when nothing is running in them. Set it in Settings › Hosts › "Close idle detached sessions" (on by default, 24 h). Works on Linux hosts with tmux 3.2 or newer; other hosts keep their sessions as before (#736)
- Ctrl+K search suggests catalogue plugins you haven't installed yet; picking one opens it in Settings › Plugins › Browse. The `m>` Marketplace category now lists every installable plugin (#744)
- On Android, you can upload files to any SFTP host through the system file picker, or drag them in from another app in split screen (#735)

### Changed

- Sync menu sections have a new header: the section icon is tinted by status (grey idle or paused, accent syncing, green synced, amber blocked), with the status line under the name. The menu is wider, so device names and status are no longer cut off (#745)
- Sync wording now says which sync stops: when a plan ends, cloud sync pauses and devices on the same network keep syncing. The cloud provider is now called "Voltius Cloud", and per-item toggles read "Sync to my devices" / "Keep on this device only" (#746)
- Text on accent-coloured buttons now uses a contrast-checked colour, so it stays readable on every theme (#746)

### Fixed

- After a Voltius server outage, sync now recovers on its own within 30 s instead of waiting up to 5 minutes or for a manual Sync (#727, #728)
- Cancelling an SFTP transfer right after starting it now always stops it; a cancel sent before the transfer had started used to be lost. On Android, cancelling an upload also stops copying the file (#732, #733, #738)
- On Android, picker sheets in settings and forms show the name of their setting instead of "Select" (#736)

## [0.64.1] - 2026-10-28

### Added

- On Android, the Snippets screen has a Community tab, as on desktop: browse and search the community catalogue, open a pack to choose which snippets to install, and install them into the current vault (#725)

### Fixed

- In the community snippet list, the author and snippet count are no longer cut off when the description is long (#725)

## [0.64.0] - 2026-10-28

### Added

- Snippet scripts are now syntax-highlighted everywhere they appear: snippet cards and lists, community packs, Ctrl+K search, the terminal snippets panel and the snippet chooser. The snippet editor is now a code editor and still autocompletes `{{variables}}`. Voltius detects the language from the script: shell by default, PowerShell when the script clearly uses PowerShell, and a shebang always decides (#720)

### Fixed

- In bash, when a command's output doesn't end with a newline (for example a `curl` that returns JSON), the prompt now starts on a new line. Before, the prompt was drawn after the output and recalling history with Up/Down garbled the line (#716, #719)
- The Windows installer and `voltius.exe` now show "Voltius" as the publisher and include a copyright notice (#718)

## [0.63.1] - 2026-10-24

### Changed

- On Android, every search field (Snippets, Keychain, Known Hosts, Logs, Port Forwarding, the host and snippet pickers, Processes) now uses the same rounded search bar as Hosts (#710)
- The Android app is now built with R8, which shrinks and optimizes its code (#712)

### Fixed

- On Android, unlocking no longer fails with "Keychain read error" after reinstalling the app, for example when moving from the GitHub APK to the Google Play build. Android restored the old keychain file, which the new install can't decrypt; Voltius now sets it aside and opens a fresh one, and the keychain is no longer included in Android backups or device transfers (#713)
- The session type badge no longer overflows the pane header and the drag preview

## [0.63.0] - 2026-10-23

### Added

- You can delete your Voltius account from the app: Settings → Account on desktop, and the Account page on Android. You confirm by typing your email. Your cloud account, encrypted vault and sync data are deleted, any subscription is cancelled, and this device is signed out. If you are the billing owner of a team that has another Owner, they take the team over; if you are its only Owner and it still has members, you are asked to make someone else an Owner first. You can also request deletion at voltius.app/delete-account (#705)
- Portuguese, in three variants: Portuguese, Brazilian Portuguese and European Portuguese. Thanks to @heliopereira (#706, #707)

### Changed

- The macOS app is now signed with an Apple Developer ID and notarized by Apple, so it opens without a security warning. After updating, macOS asks once for access to the keychain (#704)

## [0.62.0] - 2026-10-22

### Added

- Sessions running on your other devices now appear on Android as the same cards as on desktop, with the device, how long ago it was active, and the working directory. Long-press a card to join the session or kill it. Killing waits 5 seconds and can be undone (#702)
- On Android, opening or leaving a folder in Hosts, Snippets, Keychain, Port Forwarding and SFTP now slides the new level in from the side, instead of switching instantly (#703)

## [0.61.1] - 2026-10-22

### Added

- The Android app now feels like a native app. It draws edge to edge around the status bar, notch and navigation bar, and the layout makes room for the keyboard. The system bar icons follow the Voltius theme, and launch shows a navy splash with the bolt instead of a white flash. Text follows the system font size, and the page no longer zooms, overscrolls or flashes on tap like a website (#666–#669, #673)
- Back on Android no longer quits the app. One Back gesture works across pages, settings and sheets, with predictive back previews. Back on the home screen sends Voltius to the background, and SSH sessions stay connected there (#670–#672)
- Material motion and touch feedback on Android: page push and pop transitions, a Material 3 navigation bar that fades between tabs, ripples and pressed states, haptic feedback, and bottom sheets you can drag from anywhere and fling to dismiss (#675, #676, #679–#682, #697)
- Redesigned Android screens. Hosts has a large title, a pill-shaped search field, long-press actions and an extended + button. All tap targets are at least 48 dp. Settings use Material lists, and notifications open in a bottom sheet (#684, #687, #689, #690)
- The Android terminal has 48 dp extra keys with swipe-up alternates. Swipe to switch sessions, and pick a host or local shell for a new session (#685)
- Android SFTP uses a single pane with a selection mode and pull to refresh. Errors appear as snackbars with Retry (#683, #686)
- On Android, Host, Key, Identity and port-forwarding forms save as you type, with no Save button. Back asks before discarding a form that can't be saved yet (#688)
- A Vault settings page on Android lets you rename a vault and manage sharing, members, roles and security from the phone (#701)
- Material You colors from your wallpaper, a themed app icon and launcher shortcuts to recent hosts on Android (#691–#693)
- Share SFTP files, public keys and snippets through the Android share sheet. The tunnel notification lists active forwards and has a Stop tunnels action (#694, #695)

### Fixed

- Selection, link hover and mouse reports landed on the wrong cell in the terminal when UI scale wasn't 100% (#677)
- Turning on the MCP server on desktop synced the setting to Android, which then opened an MCP socket that no client could use. The MCP server is now off on Android, and the Integrations settings are hidden there (#699)
- Refined Czech translations (#696)
- The Docker, Gist Sync, Monitoring, Process Manager and Proxmox plugins are rebuilt with the updated bundler and move to new patch versions. They work the same. 0.61.0 was never published because of this

## [0.60.0] - 2026-10-19

### Added

- Teams can have several owners. Owners can grant or remove the Owner role in a member's roles, after a confirmation, and a co-owner can be removed or leave on their own. The team's creator is the primary owner, the account billing sits on, and must hand that over with **Make primary owner** on another Owner before leaving. On the cloud only the primary owner can hand it over, and the new primary owner's own subscription pays from then on; on a self-hosted server any Owner can. Servers without multi-owner support keep a single owner (#652)
- Native text selection in the Android terminal. Long-press text for the system's handles, magnifier and Copy menu, including across scrollback and with the keyboard up. Soft-wrapped lines copy without a line break, and a long-press on blank space still offers Paste (#656)
- Closing the last terminal returns you to the page you were on, instead of always Hosts. Hosts, Snippets, Keychain and Port Forwarding also reopen the folder you left open (#654)

### Fixed

- Switching between saved accounts no longer changes the interface language. The language now stays on the device by default, like the preferred shell and the proxy. This means it no longer reaches your other devices either, so a new install now starts in your system language when Voltius supports it, and in English otherwise. To sync it again, turn on sync for **Language** in **Settings → Appearance** (#653)
- A host kept its old OS logo after its OS changed. The OS is now detected again on every SSH connect, an icon you picked yourself stays, and Windows and MikroTik RouterOS hosts are recognised with their own icons (#655)
- Shell integration and session persistence sent POSIX shell commands to MikroTik RouterOS hosts, which typed them into the RouterOS CLI. They are now skipped there, as on Windows

## [0.59.0] - 2026-10-18

### Added

- Hold Volume Down as Ctrl in the Android terminal. Turn on **Use Volume Down as Ctrl** in **Settings → Terminal** (off by default): while the terminal has the keyboard, Volume Down + C sends Ctrl+C and the volume doesn't change. It combines with the on-screen Alt key. Outside the terminal the button changes the volume as usual (#648)

### Fixed

- On self-hosted servers, the invite panel read "1 used · 2 available · 3 total" for an owner with no seat cap and offered Buy seats. Without billing it now reads "1 used · unlimited", and a cap the operator set is still shown and enforced. Buy seats, Manage billing, View all plans and the subscription status are hidden, and reaching the seat limit asks you to contact the server administrator (#649)

## [0.58.0] - 2026-10-16

### Added

- Import hosts and keys from `~/.ssh/config` through the new OpenSSH source in **Import/Export**. It follows `Include` lines, wildcards included, as long as the paths are inside `~/.ssh`, and brings in the keys named by `IdentityFile`. A preview lets you pick the vault and lists what can't be imported: patterns, `Match` blocks and `ProxyCommand` hosts. Keys start unchecked when the destination is a team vault. On first run on desktop, the notification centre offers a one-time import
- Keep hosts in step with `~/.ssh/config`. This is opt-in and desktop only: turn it on in **Settings → Hosts → ~/.ssh/config** after a preview of every alias. The sync owns only the fields the config sets (address, port, user, key and jump hosts), and a host's name, notes and everything else stay yours. Synced hosts carry a badge, and their editor shows a "Managed by ~/.ssh/config" banner with Detach. A host is deleted only when no device still has its alias
- Host pickers open with the five most recently used hosts at the top. This covers the SFTP host picker, the key's "Add to host", and snippet targets and remote paths (#643)

### Changed

- "Specific connections" in a port forwarding rule now uses the shared host picker, with a filter, folders and recent hosts. Selected hosts show as chips (#644)

### Removed

- The SSH Config Sync plugin, which renamed hand-edited hosts back on every sync. Its hosts lose the `ssh-config` tag and are otherwise unchanged. If you had its sync on, a notice links to the new built-in sync

### Fixed

- A host's status dot turned red after a single failed probe, for example right after waking from sleep. A host now shows as down only after probes have failed for 15 seconds, and turns green again on the first success (#646)
- Import/Export menu rows were squashed to 23 px, and the submenu closed as you moved onto it. On mobile, Import/Export now opens from **More**, where it had no entry point before

## [0.57.0] - 2026-10-14

### Added

- Change the master password on a signed-in device without typing the current one. "Forgot it? Confirm with …" in the change-password dialog lets the system confirm it's you (Windows Hello, Touch ID, polkit, or the Android unlock prompt). The server still checks your second factor (#629)
- The sync server emails you when your master password changes (VoltiusApp/server#112)
- Paste an image into an SSH session. When the clipboard holds an image and no text, pasting (Ctrl+V, Ctrl+Shift+V, right-click, or Cmd+V on macOS) uploads it to the host under `~/.cache/voltius/pastes` and types its path, so tools on the host such as Claude Code can attach a screenshot. Pasted files are owner-only and removed after 7 days. A toast shows progress with Cancel, Retry on failure, and "Delete from host" once done. Turn it off in **Settings → Terminal** (#630, by @ghecko)
- Images opened from the SFTP panel or page now show in the editor tab instead of "Binary file — can't edit": PNG, JPEG, GIF, WebP, BMP, ICO, AVIF and SVG, with Fit/100%, zoom, pan, copy and download. Files over 25 MB ask before loading (#634)
- Port forwarding on Android. The Port Forwarding screen lists the session's active forwards, auto-detected ones included, and the terminal's panel row opens it. Tunnels keep running while Voltius is in the background, with a "N ports forwarded" notification that opens the screen (#637)

### Changed

- A single click opens a vault folder card; Ctrl/Cmd/Shift-click selects it. SFTP folders still open with a double click

### Fixed

- Accounts linked from a local vault, or migrated, had a different team identity on each device, and a master password change could cut a device off from its team vaults. The identity is now stored with the account and survives password changes and linked devices. A device left on the old password after a change made elsewhere opens again at sign-in, and biometric unlock picks up the new password
- In a Proxmox LXC tab opened with `pct exec`, the Docker panel, process manager, metrics and system info showed, and acted on, the Proxmox host instead of the container. They now run inside the LXC (#642)
- Stopping an auto-forwarded port lasted only until the host's last terminal closed or the app restarted. Stopped ports are now remembered per connection on this device (#632)
- Under tmux with mouse tracking (for example, a pane running Claude Code), the next mouse move cleared a fresh selection, so copy-on-select, Ctrl+Shift+C and search prefill got nothing (#631)
- Ctrl+S in an SFTP editor tab with no loaded text (a binary file, or one still loading) saved an empty file over the original (#634)
- Opening a `voltius://` link crashed the Android app (#637)
- The app's own notifications carried a "[Voltius]" tag. Only plugin notifications show a tag now (#635)

## [0.56.0] - 2026-10-12

### Added

- Keyword highlighting in the terminal. Words such as `error`, `warning` and `ok` are coloured in command output, in the theme's ANSI colours. It applies to output marked by shell integration. Rules are editable in **Settings → Terminal** and sync across devices (#317)
- A server that cannot be reached shows as its own state: a grey cloud labelled "Can't reach server", with the reason in the sync menu, the tooltip and **Settings → Sync**, instead of a red sync error. Background syncs wait and run when the server is back (#619)
- Pause and resume sync from the sync menu, next to "Sync now" (#619)
- On Android, the header sync icon opens a sheet with each provider's status, the reason for a failure, "Sync now" and pause/resume. The icon stays visible while sync is paused, and the cloud sync row on the account page opens the same sheet (#619)
- Removing a saved account asks for confirmation. Signing out asks when this device holds the only copy of the account's data or may be ahead of the server (#622)

### Fixed

- Switching accounts deleted the outgoing account's local data and relied on the sync server to bring it back, so an account with no server copy lost its hosts. Each saved account's data now stays on the device across a switch, and switching works without the server (#622)

## [0.55.0] - 2026-10-11

### Added

- Passkeys as a second factor for cloud accounts, free on every plan. An account can hold an authenticator app, passkeys, or both, managed in **Settings → Account**. Voltius opens your browser to create or use a passkey (fingerprint, face, device PIN or a security key) and picks up from there. Sign-in and the master password change offer "Use a passkey" beside the code field. The master password is still required: a passkey replaces the six-digit code, not the password. Self-hosted servers offer passkeys once updated (`ghcr.io/voltiusapp/voltius-server:sha-e87034d` or newer) and given a `WEBAUTHN_RP_ID` (VoltiusApp/server#106)
- "Pause sync on this device" in **Settings → Sync**. A paused device stops background sync with the server until you resume; "Sync now" still works. Team vaults stop updating and do not load at launch while paused (#619)

### Changed

- Two-factor settings list each factor separately. Adding a second factor or removing one asks for the master password and proof of a factor you already hold, and removing the last one says it turns two-factor off (VoltiusApp/server#106)

### Fixed

- With the server out of reach, Voltius retried every 5 seconds forever and the sync status flipped between syncing and error. It now waits longer between attempts, up to 5 minutes, and tries again at once when the network returns or the app comes back to the foreground (#619)

## [0.54.0] - 2026-10-11

### Added

- Two-factor sign-in for cloud accounts, optional and free on every plan. Turn it on in **Settings → Account**: scan the QR code with an authenticator app, confirm a code, and save the ten recovery codes. Signing in on a new device then asks for a code after the master password; unlocking does not. Self-hosted servers offer it once updated and given a `TOTP_ENC_KEY` (#615)
- Themes can set the colour of selected text. The theme creator has a "Selected Text" row under Terminal Base; themes that leave it unset look as before (#317)

### Changed

- When the server ends this device's session (password changed on another device, two-factor turned on), Voltius says so and offers to sign in again, instead of silently no longer syncing (#615)
- Unlocking a cloud vault no longer signs in to the server again while its session is still valid (#615)

## [0.53.1] - 2026-10-11

### Changed

- Port Forwarding: the "Active session forwards" header folds the host cards away, so a host with many detected ports no longer pushes saved rules off the page. The header keeps the host count, tunnel total and an error count when a forward failed (#610)

### Fixed

- Team vaults: a secret the server refused is no longer shown as saved. The editor goes back to what the server holds (#608)
- Team vaults: a secret that could not reach the server (offline, timeout, server error) stays usable and is sent again until it lands, instead of vanishing at the next vault load (#611)
- Team vaults: saving a port-knock sequence against a server too old to store it now says the server needs an update, and the knock panel explains why instead of offering ports (#608)
- A secret that fails to save during a connect prompt, import, paste, duplicate, copy to vault, undo or plugin key creation shows an error instead of failing silently (#611)
- Creating a host, key or identity whose secret fails to save no longer creates the object again on every autosave (#613)
- A card's "more options" menu stays whole near the bottom of the window, and the terminal status bar menu in the top pane of a split (#610)

## [0.53.0] - 2026-10-10

### Added

- Local forwards and SOCKS proxies can be shared with other devices. A rule's new **Who can connect** choice listens on this computer only, on the whole network, or on one address such as `192.168.1.2` (#607)
- The rule editor shows one line saying where a rule's traffic goes, with the matching `ssh` command to copy

### Changed

- The port forwarding rule editor is laid out as the route traffic takes: your computer, the SSH server, the service. "Apply to" now sits in the SSH server box
- PuTTY imports keep the address each tunnel listens on

### Fixed

- A port forwarding rule that cannot start says why on its row, in the rules page, the terminal's Ports panel and on mobile, instead of failing silently

## [0.52.1] - 2026-10-09

### Fixed

- Windows: the app no longer freezes when WSL stops responding. WSL detection now gives up after a few seconds, and the rest of the app (vaults, SSH, SFTP) keeps working without the WSL shell (#605)

## [0.52.0] - 2026-10-09

### Added

- Press F2 to rename the selected folder, host, key, identity, snippet, port-forwarding rule or SFTP file in place. The shortcut can be remapped (#600)

### Changed

- Edit uses the pencil icon everywhere, and Rename has its own text-cursor icon in the SFTP, folder, session, split-tab and vault menus (#599)

### Fixed

- New folders get a default name in the app's language (#602)
- Corrected Czech wording and terminology (#601)
- Long plugin names in the settings sidebar wrap onto a second line instead of being cut off (#604)

## [0.51.1] - 2026-10-09

### Fixed

- App lock now applies at launch: force-closing the app and reopening it after the auto-lock time (or any launch with Immediately) locks instead of signing straight back in. A local account with no saved secrets can no longer be unlocked with any password (#593)
- Typing `exit` in a PowerShell, cmd or WSL tab on Windows now closes the tab (#594)
- Cancelling an SFTP upload also removes leftover partial files from earlier versions of the same file (#596)
- When a transfer fails after a lost connection, the queue says Retry will resume where it stopped only for destinations that support it (local, SFTP, Docker, and WebDAV/FTP once resume is confirmed) (#597)

## [0.51.0] - 2026-10-09

### Added

- Org-enforced lock policy: Business team admins can set a maximum auto-lock time and require Lock vault for every member, owner and admins included. Set it from Members → Security or "Security policy…" in the vault menu (#581)
- On Android, unlocking with system authentication binds the vault key to the device hardware, so the keychain holds only a blob the OS releases after a live fingerprint or screen-lock check (#591)
- Port forwarding: choose Local tunnel, Remote tunnel or Dynamic SOCKS proxy straight from the New Rule menu, the right-click menu or the mobile Add sheet (#589)

### Changed

- Terminal output streams as raw bytes over one IPC channel per session instead of JSON events per listener (#580)
- Hidden terminals stop working in the background: only visible terminals refit on window resize, hidden status bars stop their uptime timers and System Metrics streams, and a tab switch re-renders only the two tabs involved (#582, #583, #590)
- Smaller, faster startup: devicon icons are subset at build time, and non-English locales, CodeMirror and the mobile UI load on demand (#584)
- The app ships one crypto backend: aws-lc-rs is gone, and ring handles SSH ciphers and HTTPS (#585)

### Fixed

- SSH tabs on hosts without tmux or screen reconnect after a dropped connection instead of closing (#586)
- Old terminal tabs no longer go blank: live WebGL contexts are capped, at up to 14 on desktop and 8 on Android (#576, #578)
- SFTP and FTP list symlinks to folders as folders. Deleting a link to a folder over FTP no longer deletes the files inside the folder it points to (#577, #579)
- App lock fails closed when its marker can't be written or read. With auto-lock set to Immediately, Android no longer shows the unlocked terminal in recents. On Android, logging out now wipes the old account's connections and lock marker (#570)
- Signing out drops the previous account's team lock policy, and the Security panel is hidden for teams you can't manage (#587)

### Security

- rustls bumped to 0.23.45 for GHSA-2mjx-qc3c-rqvc (unencrypted TLS 1.3 handshake messages were accepted) (#575)

## [0.50.1] - 2026-10-07

### Added

- Port knocking: a host can send a TCP/UDP knock sequence, through its proxy if it has one, before every SSH connect. Set it up in the host's Port Knocking panel; the sequence is stored as a secret and syncs with the connection (#550)
- App lock: lock Voltius by hand, after an idle timeout, or immediately on leaving the app, and unlock with system authentication (Touch ID or login password on macOS, Windows Hello, polkit on Linux, biometrics on Android). The lock survives a restart, and MCP tool calls are refused while locked (#510)
- Invite-link shared terminals are end-to-end encrypted: the host wraps the session key for each admitted guest instead of uploading it to the server (#521)
- docker exec, FTP and WebDAV transfers resume after a dropped connection, like SFTP ones, and FTP and WebDAV panes can copy to and from SFTP panes (#552)
- Czech localization, machine-drafted and awaiting native-speaker review (#346)
- MCP agents can rename the panes and split tabs they opened (`pane_rename`, `tab_rename`) (#542)

### Changed

- Deciding whether to send a folder as one tar stream takes one listing per directory instead of one request per file (#494)

### Fixed

- SSH Config Sync asks each account before importing ~/.ssh/config, instead of importing into whichever account is signed in. Accounts that already sync hosts keep syncing (#557)
- One public key the vault refuses (such as a `->` in its comment) no longer stops SSH Config Sync: that host is skipped and an error toast says why (#532)
- `exit` closes the tab instead of reconnecting on RouterOS, and on persistent sessions to Windows or dropbear hosts (#538)
- Overwriting a file over FTP or WebDAV keeps its permissions, and on Nextcloud/ownCloud its id, shares and versions (#562)
- A folder transfer stuck on a half-open link resumes file by file instead of hanging (#495)
- SFTP in docker exec, nsenter and Proxmox `pct exec` sessions runs tar, compress/extract and chmod/chown inside the container instead of on the host, and verifies resumed files (#492)
- A folder upload containing a symlink to a parent folder no longer copies the tree over and over (#543)
- Folder uploads report entries whose metadata can't be read, such as dangling symlinks, instead of silently leaving them out (#541)
- A file from a server that reports no modification time is no longer dated 1970 (#556)
- A folder copy whose link dropped while creating folders resumes instead of failing (#548)
- An upload no longer keeps failing after a dropped link left a hidden `.voltius-old` copy next to the file (#547)
- Resumed transfers check the sha256 of paths containing a backslash or newline (#546)
- Reopening an SFTP channel after a drop can no longer hang, or move a terminal onto another connection (#497, #496)
- Folder cards count items in nested subfolders (#551)
- The local shell list shows each shell once and includes PowerShell (`pwsh`) and Homebrew shells (#545)
- A submenu that opens to the left no longer covers its parent menu (#540)
- The vault header shows your actual command palette shortcut instead of ⌘K (#536)
- A session that just connected no longer shows a negative uptime (#534)
- The SFTP Size column is wide enough for KB sizes by default (#530)
- The Permissions dialog title shows the whole filename (#527)
- Every settings section uses the full panel width (#525)
- The Import/Export header buttons stay on one line (#523)

## [0.49.1] - 2026-10-06

### Fixed

- The Proxmox panel shows each LXC's memory instead of 0M (#519)
- The Proxmox panel's Restart button restarts an LXC (`pct reboot`) instead of failing with an unknown-command error (#508)
- The Processes panel's kill buttons and memory column fit inside the side panel instead of needing a sideways scroll (#509)
- A shared-terminal guest's keystrokes, and fast typing on a busy machine, reach the shell in the order they were typed (#518)
- A shared-terminal guest holding control reads "You have control" instead of "Watching" (#516)
- No control toasts on top of the shared-terminal bar's own Grant / Deny or "You have control"; they still show when that terminal is not on screen (#515)
- Snippet choice variables and plugin dropdown settings use the app's themed dropdown instead of a white system list on Linux (#517)
- The SFTP queue's "Resumed at" badge is an icon with a hover card, so it no longer overlaps the transfer status (#504)
- On mobile, the terminal's left margin uses the theme's background color (#502)

## [0.49.0] - 2026-10-05

### Added

- SFTP uploads, downloads and remote-to-remote copies, for both files and folders, survive a dropped connection. They wait up to 5 minutes for the session to come back and continue from where they stopped. A cut-off copy never replaces the real file, and a resumed file is checked end to end before it lands. The queue shows "Waiting for connection…" and where a transfer resumed (#487)

### Fixed

- Retrying an SFTP transfer after the session reconnects resumes it instead of failing with "session not found" (#487)
- A folder transfer no longer falls back to file by file for the rest of the connection just because the first tar check got no answer (refused channel, timeout or reconnect). The host is asked again (#478)
- The custom color popover in the folder and role appearance pickers no longer closes the picker when you click inside it (#484)
- The SFTP tab in the right panel no longer scrolls sideways or shows a white square in its corner (#486)

## [0.48.0] - 2026-10-04

### Added

- Folders can have an icon and a color. They show on folder cards, in the terminal Snippets panel and in the SFTP host pickers, sync between devices, and carry through export and import (#471)
- Change file permissions and owner in local panes on Linux and macOS, and in WSL folders on Windows. The Permissions column shows there too (#467)
- ZOC Terminal import can auto-extract hosts from the installed app, including from a data folder moved to a custom location (#458, #460)
- Every grid and list card has a ⋯ button that opens its menu, so edit and delete no longer depend on hover (#473)
- Member cards show an edit button, and a member's name saves as you type (#466)

### Changed

- Folder transfers stream over SSH instead of building a temporary archive, so copying a large folder no longer fails on a host with a small `/tmp`. Hosts that cannot stream tar copy file by file, and the transfer says why (#468)
- One click model on every vault tab: a click selects (and follows in the open side panel), double-click or Enter opens or connects, E edits. Pinned hosts and snippets appear once, under Pinned. Snippet and member list rows fit on one line (#475)
- Pinned snippets show the pin icon, like hosts and folders (#473)
- Card grids share one size scale, section headers and empty states across tabs, and snippet folders follow the grid/list toggle (#474, #466)
- Self-hosted: update the server together with the app (`ghcr.io/voltiusapp/voltius-server:sha-3501f2a` or newer)

### Fixed

- macOS: after an update, the keychain asks once instead of once per item. This release asks one last time per item while it merges them into one; choose "Always Allow" (#469)
- When your email address cannot receive mail, the verification banner says so and offers to change it instead of resending (#463)
- Rule names show in full in the port forwarding grid (#472)
- An empty vault shows its empty state and add button on Hosts and Snippets (#472)
- The Logs table columns line up with their headers (#472)
- Dragging files between SFTP panes no longer selects text (#464)
- A member name edit is no longer lost when the panel closes from a click on empty space (#466)

### Security

- In a shared terminal, the host now ignores input from guests who don't hold control. Before, a guest without control could type into the host's session (#465)

## [0.47.0] - 2026-10-03

### Added

- Import hosts from PuTTY, ZOC Terminal and SecureCRT (#453, #15, #456)
- WebDAV hosts in the file browser (Nextcloud, ownCloud, Synology, TrueNAS, Apache, nginx, rclone): browse, upload, download, rename, delete and edit files. Self-signed certificates are pinned the way SSH host keys are, and a changed certificate asks before connecting (#442)
- Change a remote file's permissions and owner from the SFTP right-click menu, or from the long-press sheet on mobile (#439)
- Team admins can give members a name that every teammate sees in the member list and the audit log. The audit CSV export gains a trailing `actor_member_name` column (#403)
- On a self-hosted server with `HANDLES_FROM_EMAIL` on, Account settings say your handle is managed by your organization (#403)

### Changed

- Plugins: `PluginConnection.connection_type` can now be `"webdav"`, and snippet SFTP steps run against FTP and WebDAV hosts (#442)
- Self-hosted: update the server together with the app (`ghcr.io/voltiusapp/voltius-server:sha-3897686` or newer)

### Fixed

- Termius import works with large databases and with newer Termius versions that keep their data in SQLite (#400, #449)
- The keychain accepts PuTTY `.ppk` private keys (#455)
- SSH shells open on hosts without `base64`, such as OpenWrt and other busybox systems (#418)
- System Metrics keep running when you switch between tabs of the same host (#452)
- A member re-invited to a team vault no longer finds it empty. A key rotation racing their join could leave them with a key that decrypted nothing (#438)
- Your other devices now see your team-vault edits right away
- Refreshing a team vault reports failures even when a background refresh was already queued (#412)
- A snippet folder's panel shows the same cloud-sync state as its card (#413)

## [0.46.0] - 2026-10-02

### Added

- Connect to a shared team host with your own identity, chosen per host ("Connect as") or as a default for the whole vault. Your pick is stored outside the host, so other members and the shared credential are unchanged. Devices on an older app keep using the host's credential until they update (#387)
- The host picker (SFTP panes, jump hosts, snippet remote path, key export) groups hosts by vault and folder, with an "All vaults" filter; the mobile SFTP sheet gets the same tree with vault chips (#398)
- Clear messages when a self-hosted server has registration or team invites switched off (#401)

### Changed

- Persistent sessions on tmux 3.2 and newer now run tmux in control mode: scrollback, drag selection with auto-scroll, Ctrl+F over history, the mouse wheel and mouse apps behave exactly like a plain SSH session. Older tmux keeps the legacy attach, with copy-mode using the theme selection colour (#379)
- Context menus and their submenus stay inside the window
- Plugins: backend commands that now carry error codes (SFTP and others) reject with an `Error` (`BackendError`) instead of a string (#395)
- Self-hosted: update the server together with the app (`ghcr.io/voltiusapp/voltius-server:sha-b3a7e9d` or newer)

### Fixed

- Backend errors (vault, secrets, SSH connect and auth, port forwarding, SFTP) are shown in your language instead of English (#395)
- Fast multi-megabyte output bursts no longer lose output on SSH sessions (#379)
- Inside tmux, terminal colour queries report the real theme, so apps such as OpenCode pick the right light or dark palette on tmux 3.2+ (#280)
- Team-vault hosts now appear in the desktop host pickers, and key export for a team key no longer shows an empty list (#398)
- Object editors in a team vault list that vault's folders, not only personal ones (#404)
- A new object created in a folder gets that folder's permission rules (#409)
- Two people editing the same object's permissions no longer overwrite each other's changes (#407)
- Moving an object now warns when the move changes per-member rules, not only role rules (#408)
- Cancelling a move's permission warning puts the saved folder back in the editor (#411)
- On mobile, cancelling a folder move's permission warning no longer shows an error (#410)

### Security

- Updated the bundled SSH library (`russh`) to 0.63.3, picking up fixes for a malicious server opening channels the client never asked for, a memory-exhaustion flood during rekeying, and a crash on a cipher negotiated without a MAC
- Updated `pageant` to 0.2.3, fixing an out-of-bounds read when talking to a malicious Pageant agent on Windows

## [0.45.0] - 2026-10-01

### Added

- Leave a team vault from the vault menu
- Updates are now checked even with auto-download off, so What's New shows a new version; the setting only decides whether it is downloaded (#417)

### Changed

- Custom roles, per-member permissions and per-object permissions now need the team owner's Business plan. Below Business, custom roles and permission grants stop working; restrictions stay in place and can be removed. Upgrading restores everything (#419)
- Self-hosted: update the server together with the app (`ghcr.io/voltiusapp/voltius-server:sha-b522ae8` or newer, VoltiusApp/server#66)

### Fixed

- The owner can delete a team vault from the vault menu
- The vault menu no longer treats the owner as a member while roles are loading, so Delete and Make private show and Leave is not offered
- Every Android screen now shows only the vault on screen (#416)
- Losing edit or View secrets access while an object is open now makes its editor read-only and hides its secrets immediately
- The Logs view shows a converted team vault's full audit trail
- Clicking Invite in vault share search results works again
- The sync, share, notification and account menus and the new-session popover now close and fade the same way; clicking the sync button while its menu is open closes it
- Settings search lists terminal toggles under Terminal instead of Appearance
- System proxy detection and bypass rules: macOS proxy exceptions and simple hostnames, bypass entries with a port, and NO_PROXY now match consistently; the global proxy password survives sign-in and account switches (#396)
- Esc no longer restores a maximized pane, so vim and tmux receive it

## [0.44.1] - 2026-09-30

### Changed

- A team vault's name is now the team's name on the server: renaming a team vault renames the team, and the name is no longer saved or synced locally (#415)
- The team list, and commands, snippet variables and workspace tabs for team hosts, now stay in memory only instead of being written to disk (#415)

### Fixed

- Team hosts without the Connect permission no longer resolve credentials, and Connect is disabled on their host cards and menus; View and Copy secrets now require Connect, as on the server (#415)

## [0.44.0] - 2026-09-29

### Added

- Per-object permissions for team vaults: allow, inherit or deny access on each host, key, identity, snippet and folder, with new View and Administrator permissions (#405)
- HTTPS proxies for SSH, SFTP and reachability checks, in Settings → Hosts and the host form (#397)
- Translated the first-party plugin panels into all five languages; the plugin i18n API gains plural forms and relative time (#370)

### Changed

- Team vault secrets now stay in memory only. Local copies of team passwords are removed on upgrade, since team vaults are online only (#402)
- `HTTPS_PROXY`/`ALL_PROXY` and Windows proxy values with an `https://` scheme are now used as HTTPS proxies instead of being ignored. A plain proxy set as `https://` now fails the TLS handshake instead of connecting directly (#397)
- FTPS on Android now also trusts the bundled webpki root certificates (#397)
- Per-object permissions are always on for every team vault, so members on 0.43.0 or older must update before they can open a team vault (#405)
- Self-hosted servers need the matching server release for per-object permissions: `ghcr.io/voltiusapp/voltius-server:sha-b305624` or newer (VoltiusApp/server#61)

### Fixed

- Closed localization gaps in the host UI: plural forms, date, number and sort order follow the app language, and search handles the Turkish İ (#385)
- Passed IPv6 destinations to SOCKS5 forwarding correctly (#384)
- Showed the real host-key error behind a jump host and stopped auto-reconnect on it (#384)
- Fixed local copy for links, overwrites and copying a folder into itself (#384)

## [0.43.0] - 2026-09-27

### Added

- Proxy support for SSH, SFTP and reachability checks (#361)
- Relinked imported hosts to keys and identities already in the vault (#375)

### Fixed

- Stopped sync from losing or reverting local changes (#367)
- Kept the vault openable after a password change, and refused tampered team rows (#368)
- Fixed legacy terminal encodings, port-forward races and the guest terminal (#366)
- Made SFTP tar transfers, editor reads and file handles robust (#364)
- Stopped SFTP retry storms, stale listings and path bugs (#365)
- Cleaned up tar temp archives after cancelled and failed SFTP transfers (#394)
- Skipped file names the local OS can't hold instead of failing the SFTP download (#376)
- Stopped exporting machine-local key and snippet ids on connections (#393)
- Kept references, large exports and username-less hosts on import (#369)
- Added another account from a modal instead of signing out (#378)
- Let a drag selection over tmux scroll past the viewport (#379)
- Stopped re-downloading updates and honoured auto-download off (#374)
- Kept the app rendered after turning a vault into a team vault (#386)
- Supported keyboard-interactive auth for PAM-only servers (#356)
- Recognised expired passwords and localised password prompts over SSH (#359, #360)
- Opened the host's shell when running as a Flatpak (#358)

### Security

- Closed agent-forwarding and SFTP file-name security holes (#363)

## [0.42.0] - 2026-09-24

### Added

- Tar-accelerated SFTP transfers for Windows OpenSSH hosts (#345)

### Changed

- Slid side panels in with the terminal's edge instead of wiping them

### Fixed

- Let typing leave tmux copy-mode after scrolling up (#344)
- Let the Personal vault become a team vault like any other (#349)
- Kept empty folders visible and included them in JSON exports (#338)
- Made linked identities and keys opt-in in exports, showed auto-included items, and confirmed saved files (#336)
- Signed macOS builds with a stable self-signed certificate (#347)
- Faded the sync menu in and out like the share menu

## [0.41.0] - 2026-09-23

### Added

- DTR/RTS toggles and a break signal in the serial status bar (#332)
- Created and edited keys and identities from the mobile keychain (#325)

### Changed

- Made grouping tabs by host opt-in rather than opt-out

### Fixed

- Released open serial ports when the app exits (#334)
- Stopped covering ended sessions with a false "Reconnecting…" overlay (#333)
- Staged SFTP downloads and tar-accelerated transfers in the app cache dir on Android (#328, #331)
- Showed the renamed session name on Android cross-device cards (#326)

## [0.40.0] - 2026-09-20

### Added

- Grouped a host's sessions into one tab, with a pinnable session panel (#318)
- Published setup.sh and voltius.repo alongside the apt/yum repos (#322)

## [0.39.2] - 2026-09-18

### Fixed

- Listed the drive root when browsing to "C:" on Windows in SFTP (#316)
- Kept the DMA-BUF renderer on Wayland + NVIDIA, disabled explicit sync (#315)
- Stopped ~0.6 s terminal echo lag on Linux WebKitGTK (#313)

## [0.39.1] - 2026-09-18

### Fixed

- Honour the Legacy Algorithms toggle for SFTP and headless commands (#312)

## [0.39.0] - 2026-09-17

### Added

- Exposed FormSelect via @voltius/ui.

### Fixed

- Showed custom icons for installed plugins.
- Resolved http.stream for 204/205/304 responses.
- Said the Teams upgrade is a free trial, and stopped promising unlimited guests.

## [0.38.2] - 2026-09-17

### Fixed

- Applied theme selection color while the editor is focused.
- Refused sessions.sendCommand/sendInput without multiplayer control.
- Named hosts through connectionDisplayName in pickers.
- Required app 0.38.2 for docker and gist-sync plugins.
- Showed renamed tab names in session pickers and lists.
- Gated snippet execute on multiplayer control and stopped broadcast double sends.

## [0.38.1] - 2026-09-16

### Fixed

- Reconnected as soon as the network returns, including tabs restored offline.
- Made overflowing tab strips usable with a mouse wheel.

## [0.38.0] - 2026-09-16

### Added

- Markdown host notes in the right panel and host forms.

### Fixed

- Stripped bidi and zero-width characters before pasting.
- Pasted snippets get inserted and run in serial sessions too.
- Raised understated minimum app version for the ssh-config and process-manager plugins.
- Made the SFTP panel's home button navigate to the remote home.
- Kept the catalogue icon on an uninstalled built-in plugin's row.

## [0.37.0] - 2026-09-16

### Added

- Every installed sync provider now shows alongside Voltius cloud sync — in the title bar, the sync menu, the mobile header and Settings › Sync — each with its own status and a Sync now action. Sync plugins you have not installed yet are offered there too.

### Fixed

- Stopped sync plugins notifying on routine background syncs; failures are left to the title-bar sync icon.
- Retried a hash-mismatched plugin install against a refreshed catalogue instead of failing outright.
- Showed the settings gear on marketplace-installed plugins.
- Fixed a streamed-request abort hang and settings hidden for installed plugins.

## [0.36.0] - 2026-09-15

### Added

- Turkish localization.

### Fixed

- Replaced the title-bar sync icon's spin with a calmer animation: background syncs breathe instead of spinning, manual syncs draw a symmetric arc that finishes before showing the result.
- Kept reconnecting after a long outage and resumed when the network returned.
- Drew every status dot with one shared StatusDot primitive.

## [0.35.1] - 2026-09-15

### Fixed

- Stop SSH config hosts being rewritten as another host and losing their credentials.

## [0.35.0] - 2026-09-14

### Added

- Show whether the far end of a port forward is listening.

### Fixed

- Reap auto-detected forwards instead of piling them up.

## [0.34.5] - 2026-09-14

### Fixed

- Let a plain drag select terminal text again over apps that report mouse events.
- Propagated connection close through port-forward tunnels, so a keep-alive no
  longer hangs a closed connection.

## [0.34.4] - 2026-09-13

### Fixed

- Stopped glyph fallback fonts from setting terminal row height, which made rows
  overlap when the configured font didn't load.
- Stopped the account quick switcher from listing the account already signed in.

## [0.34.3] - 2026-09-12

### Added

- Let checkout request a specific plan, seat count and billing interval instead
  of defaulting to a single monthly plan.

### Fixed

- Unified the role editor and per-member permission overrides so both group and
  label every permission the same way.

## [0.34.2] - 2026-09-12

### Fixed

- Sent free users to checkout, not the billing portal, and told the truth about limits.
- Showed the trial-expired modal, and led with what Pro gives.
- Stopped the minimap canvas from self-locking to 1x1 on sibling panes.
- Showed the renamed session name on cross-device session cards.

## [0.34.1] - 2026-09-12

### Fixed

- Quieted member permission edits and grouped the permission list with a filter.
- Self-healed a stale team vault key wrap on key mismatch.

## [0.34.0] - 2026-09-12

### Added

- Added per-member permission overrides, with a confirmation when a change
  revokes vault-key access.
- Added draggable, char-precise text-selection handles on mobile, so a
  mis-dragged endpoint can be fixed without redoing the selection.

### Fixed

- Stopped the vault header from collapsing on narrow windows.

## [0.33.3] - 2026-09-10

### Fixed

- Rotated the vault-header chevron on open and deduped the chevron-rotate style.

## [0.33.2] - 2026-09-10

### Fixed

- Stopped the private vault's "+" button from opening the convert-to-team
  popover on hover.
- Labeled the share triggers, anchored the convert-to-team popover, and
  pinned the invite row.
- Clarified the "Manage" label and fixed the invite search field's contrast.

## [0.33.1] - 2026-09-10

### Fixed

- Removed the redundant "Vault settings" menu item and section.
- The Android keychain now resolves through the app classloader instead of
  `FindClass`, fixing a crash on some devices.

## [0.33.0] - 2026-09-10

### Added

- Rotate the team vault's encryption key whenever team membership changes.
- Reach vault admin directly from the vault.
- Encrypt team vault object metadata.
- Offboarding and invite lifecycle management, closing the keychain leak left
  behind on member removal.
- Vault invite links, and an explicit Share verb.

### Fixed

- Entity file loads now fail loudly instead of swallowing errors.
- Make-private no longer reports itself as a removal.
- The username of a host and of a keychain identity no longer picks up a
  capital first letter on macOS. Typing `abcd` and clicking away left `Abcd`
  behind, and an SSH username is case-sensitive, so the host was saved with a
  different login than the one that was typed. Fields you name yourself, such
  as a connection or a snippet name, keep the normal macOS behaviour.
- Converting a team vault back to private keeps its object ids, instead of
  orphaning every secret in it.
- Deleting a vault actually deletes its contents.
- Team offboarding failures are no longer swallowed silently.
- Wrapped user secrets now carry per account, fixing vault unwrap across an
  account switch.
- Invites are pre-checked against the enforced seat cap.
- Make-private now tells the truth about what it did, and stops losing data.
- Closed the last silent private-to-team conversion.

## [0.32.1] - 2026-09-07

### Fixed

- A member holding only the `connect-only` role can now actually connect. The
  role could see every host in a team vault and reach none of them that needed
  a stored password, private key, or key passphrase: fetching the vault key and
  the stored credentials both required "View secrets", which the role does not
  grant, so the credentials never reached the device and every connection
  failed authentication. Connecting now means "use a stored credential without
  seeing it" — "View secrets" still governs reading one back in plain text, and
  "Copy secrets" the clipboard. Editors opened by a role without "View secrets"
  leave the credential fields blank and say why rather than showing the secret,
  and an export carries only the secrets its author is allowed to see. Requires
  a server that grants the same, so self-hosted installs should update the
  server alongside the app.
- A team vault whose stored credentials could not be loaded now says so. The
  hosts in a team vault are listed from data that needs no key, so the vault
  rendered complete and the first sign of trouble was an authentication failure
  at connect time. The vault stays browsable and warns in place instead.
- Updated browserslist past GHSA-73wf-gq98-2v4g.

## [0.32.0] - 2026-09-07

### Added

- Tabs can be renamed. A tab can now carry a name of your own instead of
  always showing the connection it opened: click the label of the tab you are
  already on, double-click it, or pick "Rename…" from the tab context menu or
  the pane header menu. Clearing the name returns the tab to the connection
  name, so a connection renamed upstream only ever moves the fallback. The name
  is device-local but survives a restart, and a shared session co-attached on
  another device inherits the name the origin device gave it. Duplicating a tab
  opens on the connection rather than inheriting the name.
- Split tabs have their own context menu. Right-clicking a unified split tab
  did nothing — only the session-tab button carried a menu, so a session merged
  into a split lost the one its own tab had. The new menu is tab-scoped:
  broadcast input, focus one of the tab's panes, split apart into tabs, and
  close the tab with its session count. Anything acting on a single session
  stays on the pane header, where the target is unambiguous.
- Mobile now shows team-vault first-access state. The mobile shell rendered
  none of it, so a member who opened a team vault they had no key for saw an
  empty hosts list with no explanation, and the role-aware landing never fired.
  The panel is now mounted on mobile too, with the header kept above it — it
  owns the only route to the vault switcher, without which a member stuck on a
  keyless vault could never reach another one. A live terminal or SFTP
  connection stays alive underneath.

### Fixed

- Ctrl+G reaches the shell again when the search widget is closed, so
  bash's Ctrl+R reverse-i-search can be aborted — readline needs the ^G byte
  (0x07) and it was never sent. The terminal claimed the chord unconditionally
  rather than only while its search widget was open, which killed every shell
  and TUI use of the key. Ctrl+G and Ctrl+F also no longer fire twice with the
  search open: one press moved two hits, and Ctrl+F focused the right panel's
  search bar over the widget it had just opened.
- An open context menu no longer swallows the next right-click. The menu sat
  above a full-screen backdrop that also caught the right-click meant for
  whatever was under it, so with one menu open, right-clicking another target
  did nothing at all and the stale menu simply stayed. A left-click outside now
  also reaches what it lands on rather than being absorbed.

## [0.31.1] - 2026-09-01

### Changed

- The option menus across the app now behave alike. The font picker, the
  keychain's key selector, the vault picker, the serial port list and the
  snippet row's menu each positioned and painted themselves, so they missed
  what the shared picker surface already did: re-measuring while the form
  panel scrolls, flipping above the trigger when there is no room below, and
  becoming a bottom sheet on Android. They are now drawn from the same parts as
  every other dropdown, on the same tokens, radii and icon sizes. The snippet
  row's "move to folder" step is a submenu rather than a second menu, and the
  mobile terminal bar's panels menu closes when you tap outside it — until now
  only tapping an item closed it.

### Fixed

- Pasting a directory in the file browser now uses tar acceleration. Copy/paste
  and cut/paste hardcoded it off, so they always fell back to per-file SFTP even
  when both ends supported tar, and never marked the transfer as accelerated —
  dragging the same directory between the panes was fast, pasting it was slow.

## [0.31.0] - 2026-09-01

### Added

- The font pickers now list the fonts actually installed on your machine.
  Where Appearance and the theme editor offered two bundled presets and a
  free-text box, they now enumerate the installed families, preview each one
  in its own face, and filter the terminal picker to monospaced faces with a
  "show all fonts" escape hatch — some fonts misreport their pitch, and Nerd
  Fonts' non-Mono variants report proportional. The free-text box stays, and
  now warns when the family it holds is not installed instead of silently
  falling back to a proportional default.
- A serial console can hand its port back without losing the tab. The status
  bar gains a plug toggle that releases /dev/ttyUSB0 — keeping the tab, its
  scrollback and its configuration — and reopens it on the next click, so a
  board can be flashed without closing anything. Beside it is an
  auto-reconnect toggle, stored on the connection so it survives a restart and
  follows the device; with it off, a drop leaves the port free rather than
  reclaiming it every few seconds under the flashing tool.
- Sharing a private vault now asks before it converts. Adding one person used
  to create a team, link the vault and switch it to cloud sync with no dialog;
  inviting someone now opens a modal stating the three costs first — no
  offline access, members keep a copy of the vault key that removal does not
  take back, and no way back to private — and states that the vault's existing
  contents move with it.

### Fixed

- A custom terminal font no longer stretches the cells. A family typed into
  the theme editor carried no generic fallback, so when it failed to resolve,
  the canvas measured the cell from its own proportional default: cells came
  out about 1.6x too wide while the glyphs still painted at the right size.
  Terminal font stacks now end in `monospace` unless they already carry a
  generic family.
- A snippet with a choice variable asks which option to use. The parser hands
  a choice its first option as the default, and anything with a default
  counted as resolved, so `{{env:choice:dev,staging,prod}}` ran as `dev` and
  the other options were unreachable. The picker now always opens, pre-filled
  with the first option.
- A team member whose role cannot read secrets no longer sees "Access
  revoked". A connect-only member holds no VIEW_SECRETS, so the vault-key
  route answers 403 — which the client read as removal from the team. They
  now get the vault, empty, like any other empty vault.
- Converting a private vault from the share sheet no longer empties it for
  everyone else. The conversion created the team and the key but left the
  vault's contents behind under the old id: the owner still saw the hosts
  while every teammate saw an empty vault, with no warning. Both conversion
  paths now migrate the contents, and do it as a group — a failure unlinks the
  vault and deletes the team rather than leaving a vault that looks complete
  to its owner and empty to everyone else.
- A vault you have just joined unlocks by itself when its key arrives. The
  waiting panel was honest but permanent: nothing re-read the key that had
  landed until you hit Retry or restarted. It also now names who it is waiting
  for, and a member arriving for the first time lands on the surface their
  role can actually use — a connect-only invitee gets connections, not a
  keychain of redacted rows.
- Typing `exit` on a remote shell no longer reconnects it. The close event
  carried no reason, so a deliberate exit and a dropped link looked
  identical; the far side's exit-status is now carried through, and a session
  that ended on purpose stays ended.
- A snippet run from the command palette lands in the focused tab. The target
  was resolved as the first connected session in tab order, so with several
  tabs open a snippet always went to tab 1.
- A plugin installed from the catalogue can be disabled like a bundled one.
  The enable toggle rendered only on bundled rows, so installing a plugin that
  also ships with the app took its toggle away, and themes — which are only
  ever installed — never had one.
- A plugin installed from the catalogue now activates. One whose manifest set
  `defaultEnabled: false` loaded inactive and contributed nothing, which is
  why installing a marketplace theme added no theme to the Appearance list.
  Installing is itself the opt-in; an explicit choice to disable is still
  honoured, including across a reload that previously re-enabled it.
- The role picked for an invitee reaches them. The role was assigned in a
  follow-up call that 404s against a pending invitation, and the error was
  swallowed, so every invitee landed on the default role. Alongside it: a
  failed invite no longer reports success, an invite with no role selected is
  refused rather than falling back to "member", a sync server that cannot be
  reached no longer leaks its URL into the error text, seats no longer render
  "? available · ? total" when the subscription load fails, text on accent
  backgrounds stays readable under a dark accent, and the vault header's
  member stack is reachable by keyboard and touch.

## [0.30.0] - 2026-08-24

### Added

- Your settings are now yours to sync group by group and setting by setting.
  Settings → Sync gains a second block, "Settings", below the existing Sync
  Preferences block that already governed hosts, identities, keys and the rest.
  It carries one switch per group — Themes, Interface, Shortcuts, App settings,
  Recent people — and each individual setting gains a cloud button in its own
  row's hover controls, so a single value can stay on this device without
  switching its whole group off. A held-back value never enters the uploaded
  backup, and a copy already on the server is withdrawn when you switch the
  setting off. Each group also lists what it is keeping local, which is the
  only control for the handful of settings that have no row of their own.
- The default shell is no longer synced unless you ask for it. A shell path is
  wrong on another machine by construction, so it is now device-scoped: it
  stays out of the backup until you opt it in from the Sync panel.
- Your sunrise/sunset coordinates are no longer synced unless you ask for
  them to be. Where you physically are is a property of the machine, not of
  your account, so the theme location is now device-scoped: it stays out of
  the uploaded backup — and out of any third-party sync destination, such as
  the gist-sync plugin — until you opt it in from the cloud button beside the
  latitude and longitude fields.
- Snippets now have their own cloud sync switch. The Sync Preferences block
  gains a Snippets row alongside Hosts, Identities, SSH Keys, Folders and Port
  Forwarding, so the whole collection can stay off the backup — individual
  snippets could already be excluded one at a time from their card. Switching
  Folders off now also stops snippet folders syncing, which is what their cards
  already showed.
- Terminal font size is now a setting of its own in Appearance, overriding the
  active theme, where before changing it meant cloning a theme or scaling the
  whole UI. On mobile a two-finger pinch on the terminal drives the same value.
  It stays on this device — a size that reads well on a phone does not read
  well on a desktop — so it is never synced.

### Changed

- Because the default shell now stays out of the uploaded backup, a device
  still running 0.29.x will have its own default shell cleared back to the
  system default. That older release reads an absent shell as "clear it", and
  it happens again on every later settings change made on an updated device,
  until the older device updates too. Devices on this release are unaffected,
  and the setting itself is never lost — only the older device's copy is
  reset to the default.

### Fixed

- Three Russian strings read wrong. The Interface sync group described itself
  with "раскладки", which reads first as *keyboard* layouts — an active
  collision in a panel that also has a Shortcuts group — and the same word was
  used for terminal panes; both now say what they mean. "Недавние люди" became
  "Недавние контакты", which is what the counts beside it already said.
- Pasting went to the wrong terminal. With more than one terminal on screen,
  the paste landed in whichever session the pane had opened last rather than
  the one that received the keystroke.
- Your own tmux works inside a persistent session again. A persistent session
  wraps the remote shell in Voltius's own tmux, and that wrapper leaked its
  socket and its `C-b` prefix into the shell: `tmux ls` listed Voltius's
  private sessions instead of yours, `tmux attach` refused to nest at all, and
  a forced nest lost every prefix key. The wrapper now clears the multiplexer
  environment and gives up its prefix. The fix reaches new sessions; a session
  started before this release keeps the old wrapper until it is restarted.
- On a host that has screen but not tmux, the wrapper no longer swallows
  `C-a`. A bare `C-a d` inside your own nested screen detached Voltius's
  session instead, closing the connection and reconnecting underneath you.
- Duplicating a session no longer lands in your home directory when the
  original's working directory has since been deleted. The directory probe
  read the kernel's `<path> (deleted)` form verbatim, so the duplicate's `cd`
  could never succeed; it now falls back to the nearest directory that still
  exists. The same stale path also reached the stored working directory and
  the file panel's follow-cwd.
- Exporting or deploying a key whose public half was never stored no longer
  fails with "Public key not found". The public half is derived from the
  private key instead.

## [0.29.0] - 2026-08-20

### Added

- An account signed in to a self-hosted instance is now named as such. The
  switcher row and the account header show the instance host instead of a
  generic "Cloud", with the full URL on hover, and the auth screen's server
  field seeds from the instance this machine last used — so "Add another
  account…" no longer quietly aims a self-hosted user back at the official
  cloud. Rows on the official cloud are unchanged.

### Fixed

- The account switcher no longer loses accounts to the platform keychain's
  size limit. Windows Credential Manager refuses a value over 2560 bytes,
  which two accounts' tokens exceeded on their own, and the rejection was
  swallowed: adding a second account saved nothing, and switching back came
  up with no tabs. Accounts are now stored one entry each, workspace state
  parks in local storage, failures surface as a toast instead of silence, and
  an older single-value list migrates on first read. Restoring a workspace
  also waits for the login sync, so reconnecting no longer errors every
  restored tab.
- A shared team vault's card in the dashboard's Vaults section counted no
  hosts, even though the same hosts were listed everywhere else.
- Installing a snippet from a link writes it to the vault the confirm sheet
  named, even if the vault selection changed while the sheet was open.
- Accepting a plugin-install link while the same plugin was already
  installing from Settings reported success without writing anything; the
  second install is now refused.

## [0.28.0] - 2026-08-19

### Added

- Voltius is packaged for four more channels: the AUR (`voltius-bin`), Flathub,
  Scoop and the Microsoft Store. The Store build installs without the unknown-
  publisher warning Windows shows for the standalone installer.
- Deep links reach more of the app. Notifications, settings and billing each
  have a route, and an invitation by handle, a snippet install or a plugin
  install now opens a confirmation sheet that names exactly what it is about to
  do before anything is applied.
- Links work in their `https://voltius.app/open` form as well as the
  `voltius://` scheme, so they survive the chat clients and mail readers that
  strip custom schemes. On Android that address is registered as an App Link and
  opens the app directly. Sharing an invitation hands out the https form.
- Presence is drawn by one component everywhere it appears — the title bar, the
  share menu, session cards and the member list — so a teammate looks the same
  wherever you run into them.

### Fixed

- The Linux `.deb` declares its dependency on libsecret, which it linked against
  without asking for. On a minimal Debian the app failed to start.
- The generated desktop entry carries a category, so Voltius is filed under
  Development instead of landing in whatever bucket a launcher uses for
  uncategorised apps.
- A confirmation sheet queued behind another no longer inherits the click that
  dismissed the first one, and changing language while one is open no longer
  re-runs its load.
- A plugin install link whose integrity check fails is reported as tampering
  rather than as a malformed link.
- The `/open` App Link matches exact paths instead of a prefix, so the rest of
  voltius.app opens in the browser again.
- The notification bell re-measures when the set of mounted bells changes,
  fixing a popover that could point at the wrong bell on mobile.
- Very small avatars keep their initials legible instead of shrinking them into
  nothing.

## [0.27.0] - 2026-08-17

### Added

- Voltius now answers `voltius://` links. A session invite, a team invite or an
  email verification opens the app straight on the thing it points at, on
  desktop and on mobile. Links are routed through a table that classifies each
  one by how much it is trusted, and a link that arrives before you are signed
  in is queued and replayed once you are. Verifying your email no longer needs
  the manual "I've verified" click.
- Live session invites can be read out loud: alongside the link, a share now
  offers a short spoken code that a teammate can type into the join field.
- Vault backups are visible. When a save is quarantined because it could not be
  opened, the vault panel lists the kept backups with their real sizes and
  offers to restore one, instead of leaving them as files on disk you were never
  told about.
- The People section in the share menu reads as clickable, and Recent entries
  can be pruned.

### Fixed

- A cloud vault is unlocked with the key that actually encrypted it, and that
  key survives re-authenticating with the cloud. Signing back in no longer
  leaves the vault unopenable on the device that created it.
- The vault never deletes `secrets.enc` when no key opens it, writes it
  atomically so an interrupted save cannot truncate it, and stops retention from
  deleting backups a recovery run never attempted.
- Vault failures are told apart from missing data: "vault unavailable" is no
  longer read as "no credentials saved", the locked-store error from the Rust
  side carries the vault-locked code, and that code survives the reconnect loop.
  A form now says outright when a secret could not be read instead of showing a
  blank field.
- Sync now carries the vault list — which vaults exist and what they are
  called — in the encrypted blob, so a second device stops showing objects whose
  vault it cannot name.
- A new vault key is uploaded before the vault is re-encrypted to it, so a
  failure mid-rotation cannot strand the vault.
- An account with no password whose vault cannot be read is sent to recovery,
  and the vault is unlocked before the legacy migration runs.
- Connecting from the SFTP side pane while the vault is locked now shows the
  vault panel rather than failing silently.
- The account quick switcher no longer carries one account's state into
  another's, signing out drops the saved credentials, and the rest of an
  account's local state moves with the account. Reaching a second account from
  the switcher works again.
- Auto-lock is reachable from the account menu.
- An invite link stays reachable after the share menu closes, presence is shown
  on Recent rows with a dot that actually paints, the members popover floats
  above the header, and your own presence is trusted.
- The invite search says it accepts handles, not just email; the members popover
  title is translated in Russian and Chinese.
- A button's ripple releases its listeners and timers when the button unmounts.

## [0.26.1] - 2026-08-16

### Fixed

- Selecting terminal text with "Select to Copy" enabled now copies even when
  the mouse button is released outside the terminal — in the window padding,
  over another pane, or past the window edge. Dragging right to left and
  overshooting the left border no longer silently loses the selection.

## [0.26.0] - 2026-08-16

### Added

- Share a terminal with anyone, not just teammates. The share menu's new People
  tab finds teammates as you type, and anyone else by their @handle or full
  email address. The invite *is* the request: the person gets a notification
  with Join, Decline and Block permanently, and joining is one tap. A host can
  withdraw a pending invite — which frees the guest seat instead of holding it
  until the session ends — and the guest cap is visible while inviting. People
  you invited recently are remembered across your devices, carried in your
  encrypted sync blob rather than stored on the server.
- Every account has an @handle. It shows in the account menu with a copy
  button, avatars fall back to two-letter initials from it, and Settings can
  claim or rename a custom one — all it takes is a verified email address.
  Choosing a custom handle is what makes you findable by people outside your
  teams; the handle you start with already works for anyone you give it to. A
  toggle controls whether people outside your teams may invite you at all.
- The MCP server gained the settings, account, plugin-management and
  marketplace domains: an agent can read and change settings, read your
  subscription, install and manage plugins, browse marketplace sources, export
  and import vault objects, and read a team's server-side audit log. Each
  domain sits behind its own permission and writes audit rows. The ssh-config
  sync is now exposed as an MCP tool.
- Terminal appearance gained line-height, cursor-style and cursor-blink
  settings, and they sync across devices.

### Removed

- The display-name editor is gone. A handle is the single name Voltius shows
  for a person, everywhere.

### Fixed

- Sharing a local shell relayed nothing — guests joined a permanently blank
  terminal. Input and output now flow both ways.
- Your email address is no longer sent over the session WebSocket, where every
  participant could read it; a stranger admitted by a knock previously learned
  everyone's real address.
- A stranger sees no session name until they accept, so a mis-aimed invite
  leaks a handle rather than a hostname, and a knock is labelled from the
  server's record of who sent it rather than a name the sender chose.
- Session and vault keys are wrapped to the recipient's current public key,
  fixing invites that failed for someone who had signed in on another device.
- A rate-limited sign-in reported "Account not found", sending people off to
  create a second account they did not need.
- Settings pulled from another device no longer bounce straight back as a push.
- Closing the window during a shutdown sync could cancel the exit, or close a
  window you had just reopened.
- The cursor keeps blinking under persistent tmux and screen sessions, and the
  GNU screen fallback gets TrueColor.
- The account dropdown no longer waits on a network handle lookup before it
  opens, and signing out clears the cached handle.
- The session guest cap is applied consistently — in the invite-to-session
  menu, in the direct-invite roster, and across the setup-to-active flip.
- Numerous MCP corrections: tighter permission gates on the settings, account
  and team-audit surfaces, audit rows that no longer carry more than they
  should, and stores refreshed before an export reads them.

## [0.25.0] - 2026-08-14

### Added

- A notification inbox collects everything a team throws at you in one place:
  pending invitations, sessions a teammate shared with you, and requests for
  control of a session you are hosting. Each entry is actionable — accept,
  decline, join, grant or deny without hunting for the right screen — and
  resolves itself when the underlying event goes away, so the rail no longer
  polls for shares. On mobile the bell is reachable from every tab.
- Sessions gained one join affordance instead of several, plus an empty state
  that explains what a team session is. An invite code pasted into the default
  search bar now joins that session directly.
- The MCP server gained the team and sharing domains, taking its verb surface
  to 74: an agent can read a team and its members, change a member's role,
  share a session, and revoke a share. The same domains are exposed on
  PluginAPI. Both sets of verbs sit behind their own permission, and every
  membership or sharing call writes an audit row naming the counterparty.
- A session whose MCP client disconnected is now shown as disconnected rather
  than silently live, and the next client can adopt it.

### Fixed

- Accepting or declining an invitation closes the modal only once the call
  succeeds, so a failure no longer looks like it worked.
- A denied control request stays denied until the guest asks again, control
  requests are retracted when the session ends, and landing control on yourself
  now confirms with a toast.
- Hosts are no longer notified about their own share, and a session you left
  stops showing up as unresolved.
- Join is no longer offered on mobile, where a joined session cannot render.
- A team whose vault key has not reached you yet shows an honest
  waiting-for-access state instead of reporting the session as not found.
- The share menu copies the invite code it actually displays, auto-copies on
  generate, and remembers that it did.
- `member_set_role` is callable again, and fails loudly when the roles cannot
  be reloaded instead of reporting a change it did not make.
- Membership verbs send their audit rows to the team server, where they were
  previously dropped.
- A broadcast share is refused before the audit row is written, not after.

### Changed

- After a lagged sync event the session list refetches once, rather than on
  every sync.

## [0.24.0] - 2026-08-13

### Added

- A session can be duplicated straight into a new tab or a split, from the tab's
  context menu or the command palette. The copy opens in the directory the
  original was sitting in, and a quick-connect session keeps the credentials it
  was opened with, so duplicating one no longer asks for a password again.
- The MCP server gained five pane verbs, taking its surface to 64: an agent can
  split a session into a pane, move a session between panes, detach a pane back
  into a tab, focus or maximize one, and toggle broadcast on a pane group. Every
  write is verified against the layout store before it reports success.

### Fixed

- Reconnecting a quick-connect session reused the credentials from the original
  connection instead of failing on a missing password.
- Windows no longer lists WSL as an available shell when no distribution is
  installed (`wsl.exe` ships with stock Windows, so its presence proved
  nothing).

## [0.23.0] - 2026-08-13

### Added

- The MCP server can now send real keystrokes. `send_keys` types into any open
  session — literal text or named keys like `Enter`, `Up`, `Escape`, `C-c`,
  `F1`–`F12` — and returns the screen once it stops changing, so an agent can
  drive a full-screen program (top, less, fzf, vim, whiptail) that `run_command`
  structurally cannot: that verb wraps its input so it can read an exit code,
  and the wrapper is typed into such a program as literal text.
- Ten further verbs join it, taking the MCP surface from 48 to 59. Snippets can
  be run on a host, known hosts listed, trusted and deleted, and shell history
  searched across hosts. Transfers can be listed, cancelled and retried;
  configuration sync state and host reachability can be read.
- Transfers started over MCP now appear in your own transfer queue, marked with
  the name of the client that started them, and can be cancelled from there like
  any other transfer.
- Tabs a connected MCP client is driving are marked in the tab strip and the
  pane header, with the controlling client named in the tooltip, so it is always
  visible which sessions are not being driven by you.
- A failed transfer can be retried from the transfer queue.

### Fixed

- A local shell could come up blank, and starting the app a second time opened a
  second copy instead of focusing the running one.
- Opening a new split tab cloned the previous tab's terminals into it.
- A session opened by an MCP client no longer steals the tab you are working in.
- An SFTP handle evicted from the cache was dropped without being closed,
  leaking it on the server.
- A transfer being retried could be evicted from the queue mid-retry.
- Editing a port-forwarding rule or a snippet over MCP no longer needs the whole
  record restated, and a transfer that failed to start reports the real error
  instead of silently resolving.

## [0.22.0] - 2026-08-11

### Added

- The MCP server gained eleven verbs, taking its own surface to 48: snippets and
  port-forwarding rules can now be listed, created, updated and deleted, and a
  rule's tunnels started, stopped and inspected. Updates read-modify-write the
  current record, so naming one field no longer blanks a snippet's steps. A rule
  in a team vault can have its tunnel started but not edited, and starting one
  needs the gated `ports:forward` grant.
- Every object the MCP surface returns now reports which vault and folder it is
  filed in, and `object_move` / `object_copy` report the destination they wrote
  to — so an agent can confirm where something landed instead of guessing.

### Fixed

- Saving a snippet with a transfer step failed for every user, in the app's own
  UI as much as over MCP ("missing field `direction`"). Transfer steps now
  round-trip their full shape, including mode and conflict handling; snippets
  saved under the old shape still load.
- The SFTP file pane's header and rows are laid out on one shared grid: columns
  no longer drift apart when resized, the pane scrolls sideways instead of
  clipping the right-hand columns out of reach, and column widths and visibility
  survive a pane remount.
- The right-panel SFTP tab now rides the terminal's own SSH connection. It used
  to dial a second one that died on sleep, failing every operation with "Channel
  send error" until the app restarted.
- Alt-clicking a link inside a TUI that opens URLs itself (Claude Code) opened
  it twice; OSC 8 hyperlinks opened nothing at all. Both now go through the same
  policy.
- Downloading a missing path from a container, or checking whether one exists,
  could report success when the command's exit status was lost.
- A host-to-host directory transfer used the same temp archive name on both
  ends, so a same-host transfer collided with itself.
- The WSL distro list rendered twice in the host picker.
- The host picker's NEW HOST button did nothing visible and is gone.
- The theme badge no longer shows a meaningless infinity glyph.
- MCP refusals are marked explicitly instead of inferred from result shape.
- Importing a key through the UI now validates its public half.

## [0.21.1] - 2026-08-11

### Fixed

- Republishes 0.21.0, whose release only carried the Windows x64 installers and
  the Android APK. A network failure part-way through the build split the
  release in two, so the macOS, Linux and Windows ARM downloads never appeared
  and the updater manifest offered an update to Windows x64 only. No
  application code changed between 0.21.0 and 0.21.1.

## [0.21.0] - 2026-08-11

### Added

- Published container ports are now clickable everywhere Docker lists them —
  the container list, the stack view and the mobile screen. Clicking one opens
  it in your browser, or copies the address; a port on a remote host is
  tunnelled to this machine first, automatically, and an existing tunnel is
  reused.
- The MCP server gained eleven verbs, taking its own surface to 37 (52 with the
  bundled plugins' tools). An agent can now organise your vault, not just read
  and write inside it: `vault_list/create/rename/delete`,
  `folder_list/create/rename/delete`, `object_move` and `object_copy` — the same
  cut/copy-and-paste the pages do, including whole folder subtrees — and
  `key_add_to_host`, which appends a saved key's public half to a host's
  `authorized_keys` over SSH. Deleting a vault or folder cascades, moving
  objects into a different vault has to be asked for explicitly, and team vaults
  are refused throughout.
- Plugins gained four new gated namespaces mirroring that surface: `api.vaults`,
  `api.folders`, `api.objects` and `api.ports.reach`. Object moves are gated per
  object type rather than wholesale — a plugin allowed to file snippets cannot
  move your keys — and snippets and port forwarding rules now have their own
  write permissions. Every new permission ships with plain-language consent
  copy, and the install dialog now distinguishes read-only grants (a container
  list, a vault name) from the destructive ones.

### Fixed

- Ad-hoc port forwarding tunnels no longer die when their host reconnects, and
  tunnel channels now open on the session's current SSH handle — after a sleep
  or a dropped link, forwarding kept using the handle that was already gone.
- File panes keep working after the SSH link behind them is replaced, instead
  of failing every operation until the tab is reopened.
- The titlebar no longer swallows clicks on the close and new-tab buttons.
- Docker no longer lists the same published port twice when it is bound on both
  IPv4 and IPv6, and pressing Enter on a port chip in the mobile view acts on
  the chip instead of the row behind it.
- `ssh_exec_command` now reports a command's exit code and stderr rather than
  presenting a failed command as a success — this silently affected Proxmox
  actions.
- An MCP tool call that the app refuses is now returned to the client as an
  error instead of a successful result carrying a refusal message.

### Security

- Pinned js-yaml to 4.3.1 or later, clearing CVE-2026-59870.

## [0.20.0] - 2026-08-10

### Added

- A host's Shell integration override is now three-state — Inherit, On, Off —
  matching Persistent session. Before, the override could only turn shell
  integration off, so a host could never force it on while the global toggle was
  off. Existing hosts keep their behaviour: an override that said "disabled"
  becomes an explicit Off, everything else inherits.

### Fixed

- Closing the app no longer waits with the window still on screen while an
  enabled plugin runs its quit-time work — the Gist sync plugin's push to GitHub
  made closing take about two seconds. The window now closes immediately and the
  sync finishes in the background. Thanks to @Flash303 for the report and the
  fix.
- Persistent sessions now work against dropbear servers (OpenWrt/ImmortalWrt and
  other embedded targets). The bootstrap payload was base64-encoded twice and
  ran to 21,718 bytes with persistent sessions and shell integration both on,
  past dropbear's 9,000-byte limit, which killed the connection the moment
  authentication succeeded — the session appeared stuck on "Authenticating"
  forever.
- A host whose only Advanced override was Persistent session now shows the
  usual dirty dot when the section is collapsed, instead of hiding the override
  entirely. The two global toggle descriptions also name where the per-host
  overrides live.

## [0.19.0] - 2026-08-09

### Added

- Voltius can now act as an MCP server, so Claude Code and other MCP clients
  drive your infrastructure directly: 41 tools covering keys, identities,
  connections, sessions, commands and file transfers. It is off by default —
  turn it on in Settings → Integrations, which also carries the one-line client
  setup command and what granting a client this access means.
- Plugins can contribute their own MCP tools. With the server on, the bundled
  Docker, Proxmox, process manager and monitoring plugins contribute 15 verbs
  between them — container and image listings, LXC actions, snapshots, process
  listing and metrics — and each plugin can be excluded on its own.
- An MCP client can read its own audit trail through `audit_query`, behind a new
  danger-gated `audit:read` permission.
- Plugins get a gated SFTP file domain and a gated `api.mcp` capability for
  contributing tools.

### Fixed

- A Proxmox command that failed reported success. Creating, rolling back or
  deleting an LXC snapshot returned OK even when Proxmox refused the operation,
  so a rollback could target a snapshot that was never created.
- Creating a folder from the Snippets page put it in the Personal vault instead
  of the vault being viewed.
- Team-vault connections were adopted and rewritten by SSH config sync.
- Streaming a container's logs left a listener behind after the call finished.
- Russian was missing plural forms in the MCP integrations screen.

## [0.18.0] - 2026-08-06

### Added

- Pasting a host into another vault now carries its key and identity across, so
  the pasted host still connects instead of landing without credentials.
- `useT` and `useSessionById` are available to plugins from `@voltius/ui`.

### Fixed

- Renaming a folder moved it into the Personal vault. Any folder kept in another
  vault was silently relocated, taking everything filed in it along.
- Moving a key, identity, connection or folder to another vault unpinned it, as
  did renaming or reparenting a folder.
- Members of a team vault received a passphrase-protected connection key without
  its passphrase, so they could not connect. Both the current and the legacy
  storage paths now publish it.
- The folder picker in the host, serial-host, key and identity editors offered
  every page's folders, so a host could be filed into a keychain folder — the
  editor then showed it in a folder its own page does not list, leaving it
  sitting unfiled at the top level. Creating a folder from the key or identity
  editor made a host folder for the same reason.
- Pasting a copied object no longer appends "(copy)" when nothing of that name
  is there to collide with.

## [0.17.1] - 2026-08-05

### Added

- Plugins can record audit events through `api.audit.record`, behind a new
  danger-gated `audit` permission that has to be granted explicitly. The action
  set is closed, so a plugin cannot invent event types.
- `registerGlobalPanel` returns a control handle, letting a plugin open, close
  and resize its own panel.
- `ConnectionAvatar` and `ConfirmModal` are available to plugins from
  `@voltius/ui`.

### Fixed

- Pasting into another vault put the object back in the vault it came from.
  A vault's root now names that vault as the destination, so a paste there
  changes vault and asks for confirmation first. Cutting between two vault
  roots was also silently discarded as a no-op.

## [0.17.0] - 2026-08-05

### Added

- Cut, copy and paste for vault objects on Hosts, Keychain, Port Forwarding and
  Snippets — objects and folders alike. `Ctrl+X` / `Ctrl+C` / `Ctrl+V` by
  default, rebindable in Settings → Shortcuts, and offered in the right-click
  menu on a single item as well as on a multi-selection. A pill shows what is on
  the clipboard; `Escape` or its clear button empties it. Cut moves, copy
  duplicates, and the clipboard is kept after a copy so it can be pasted more
  than once.
- A paste that would move objects into a different vault asks for confirmation
  first, naming the destination.

### Changed

- Deleting a folder now deletes everything inside it, on every tab. Previously
  its contents were left behind — subfolders survived but became invisible.
  Because the delete now cascades, it can no longer be undone.
- A paste is refused when it would leave a reference pointing outside the
  destination vault: a host whose identity or key stays behind, a port
  forwarding rule whose host stays behind, or a snippet whose snippet-call
  target stays behind. Use "Move to vault", which brings the referenced objects
  along.

### Fixed

- Team vaults: moving any object out of a team vault failed with
  "Connection &lt;id&gt; not found".
- Team vaults: the write-permission check rejected every team vault as
  "Vault permission data is corrupted", and a team using a custom-named role
  with write permissions was refused locally even though the server allowed it.
- Team vaults: an object's password or key material stayed in the vault after
  the object left it, readable by everyone still in that vault. Removing an
  object from a team vault now removes its secrets too.
- Keychain: "Move to vault" and "Copy to vault" moved the key or identity
  without its key material, leaving it unusable in the destination.
- Snippets: folders belonging to a team vault were not shown on the Snippets
  page.
- Port forwarding: moving a rule between vaults gave it a new id, breaking
  anything that referenced it.
- Each paste is a single undo entry, and undo restores objects to the vault and
  folder they came from.

## [0.16.1] - 2026-08-04

### Fixed

- Snippets: a snippet's variable prompt was dismissed when the picker navigated
  away from the Snippets page, so the snippet ran with empty variables or did
  not run at all.

## [0.16.0] - 2026-08-04

### Added

- Hosts: a Pre/Post command can now be a saved snippet instead of a single
  inline command, and runs its whole sequence — multi-step, snippet calls and
  file transfers included. Pick one with the `{}` button beside either field.
  Snippet variables are prompted for on connect (and on disconnect for a
  post-command) and remembered per host; `password` variables are never
  remembered, and "Ask for variables each time" turns remembering off for a
  host. Inline commands are unchanged (#63).
- Snippets: a Community tab for browsing and installing snippets and packs from
  the public catalogue. Every step is shown exactly as it will run before you
  install, a snippet that calls another pulls its target in and says so, and
  what lands in your vault is a plain owned snippet.
- Snippets: "Share to community" on a snippet's or folder's menu turns it into a
  catalogue entry. Nothing is uploaded — you get the JSON to submit and a
  prefilled GitHub link. Before that it scans the steps for private keys,
  passwords, API tokens and routable hosts, and warns if it finds any.
- Hosts: the latency shown for a connected host is now measured over the SSH
  session itself instead of a separate connection.

### Fixed

- Hosts: connection status probing hammered hosts often enough that rate-limit
  firewalls (ufw `limit`, fail2ban) would lock users out of their own servers.
  Probes now run from a single scheduler with jitter, deduplicated per
  host:port, at much longer intervals (#90).
- Hosts: the status dot could flicker, and a stalled jump-host lookup could
  freeze a host's status indefinitely.
- Snippets: a snippet that calls another one imported as a dangling reference,
  because export carried a machine-local id. Nested calls now survive
  export/import, and an export that would produce a broken reference fails
  visibly instead of silently.
- Hosts: a post-command snippet resolved `{{connection.*}}` against the local
  shell instead of the host it just disconnected from.
- Hosts: when several snippet variables were prompted in a row, each prompt
  inherited the previous one's typed values, passwords included.
- Serial: the Pre/Post command fields on a serial connection were saved but
  never actually run, and closing a tab no longer waits for the port to be
  released.
- Links: external links on the signup screen, the changelog popup, the roles
  section and in Gist Sync did nothing when clicked. They now open in your
  browser.
- Themes: the drop shadow under page toolbars was a near-black smudge on light
  themes; it now follows the light-appearance shadow tokens.

## [0.15.1] - 2026-08-03

### Fixed

- SSH: connecting with an RSA key to an older server — notably OpenWrt routers
  running dropbear before 2020.79 — was rejected even though the server accepts
  the key. The signature algorithm is now taken from what the server says it
  supports (#85).
- SSH: a server that accepted the connection but never answered the
  authentication request left the app on "Authenticating" forever. It now stops
  with an explanation instead of waiting indefinitely.
- Plugins: the built-in plugins reported an update was available when their code
  was already identical to the published one.

## [0.15.0] - 2026-08-03

### Added

- Plugins: if none of the built-in plugins can load, the app now says so instead
  of quietly showing an empty plugin list.

### Fixed

- Plugins: plugin names in the right-hand rail and in Settings now follow the
  language you pick, instead of staying in whichever language the app started in.
- Plugins: a plugin that was disabled could still briefly publish its state after
  being switched off.
- Icons: the Docker and GitHub icons were fetched over the network, so they were
  blank on a first launch without internet. Every icon now ships with the app.

### Removed

- Plugins: the unimplemented `sidebarItems` and `contextMenuItems` plugin APIs,
  along with their permissions. Use `ui.registerContribution` instead.

### Security

- The app window now runs under a content security policy, so a plugin can no
  longer load remote code or reach an arbitrary host directly (#84).
- Plugins: a plugin can no longer replace the app's own icons.

## [0.14.1] - 2026-07-31

### Fixed

- Windows: the app could not be packaged at all, so 0.14.0 produced no Windows
  installers. Everything in 0.14.0 reaches Windows users with this release.

## [0.14.0] - 2026-07-31

### Added

- Plugins: the six built-in plugins — SSH Config Sync, GitHub Gist Sync, Metrics,
  Docker, Proxmox LXC and Process Manager — now run as ordinary plugins on the
  public plugin API. You can disable, uninstall and reinstall any of them, and
  they can receive fixes without waiting for a full app release.
- Plugins: your installed-plugin list now syncs, and a new device restores it
  automatically.
- Plugins: finer-grained permissions. Docker, Proxmox and Processes now separate
  read-only access from management, and read-only permissions appear as their own
  tier in the install dialog instead of being flagged as destructive.
- Plugins: `api.i18n`, so plugin authors can translate their interface.
- Plugins: installs are checked against the plugin's minimum app version, and a
  plugin's stylesheet is verified against a published hash before it is applied.
- Sessions: right-click a remote session to kill it, with an undo window before
  it takes effect.

### Fixed

- Proxmox: snapshot names were read with a leading tree character, which broke
  rolling back and deleting snapshots (#83).
- Plugins: plugin ids are now validated consistently at install and load (#79).

### Security

- Docker: container and stack identifiers are now shell-quoted when building
  remote commands, so a name containing shell metacharacters cannot alter the
  command that runs on the host.

## [0.13.0] - 2026-07-29

### Added

- Simplified Chinese (简体中文) interface language, contributed by
  [@CoconutHR](https://github.com/CoconutHR). Pick it under Appearance settings;
  like every language, it syncs across your devices.
- Plugins: an update flow. Voltius now detects when an installed plugin has a
  newer version, offers a one-click update, and asks you to re-consent if the
  update declares permissions you had not already granted (#52).
- Plugins: bundle integrity. A plugin's bundle hash is verified on install and
  recorded, plugins that cannot be verified carry an "unverified" badge, and
  install failures are surfaced instead of failing quietly (#44).
- Plugins: new capabilities for plugin authors — session open/close lifecycle
  verbs, a streaming `http.stream` verb backed by server-sent events, terminal
  reading (snapshot and live stream), selection reading, and OS-keychain storage
  for plugin secrets.
- Plugins: two new UI surfaces — a shell-level panel mount and a reusable
  `titlebar.right` status-bar slot.
- Settings: plugin pages now appear as expandable children under the Plugins
  nav entry rather than as flat top-level items, on both desktop and mobile.
- SFTP: a "Copy path" action in the file-row context menu on desktop (#62).
- Sync: an exclusion filter, so objects you exclude are stripped from outbound
  sync on push, on pull merge, and from the gist-sync export path (#43, #47).
- Themes: Dracula and Monokai reworked with real elevation and text ramps
  instead of flat approximations (#40, #60).

### Fixed

- Terminal: the wheel and touchpad now scroll full-screen terminal apps (vim,
  less, htop) instead of doing nothing, and Select-to-Copy is respected there
  (#50).
- Team vaults: members who accepted an invitation while the vault owner was
  offline could be left without a vault key and silently unable to decrypt.
  Key distribution is now reconciled for those members (#41, #49).
- Audit log: the local per-vault log is capped, so a full quota can no longer
  silently stop recording new entries.
- Settings: the About-page links and the update-download button now open.
- Themes: on-accent text now picks its colour at the WCAG 0.179 luminance
  crossover, fixing low-contrast label text on some accent colours.
- Interface languages: corrected the Select-to-Copy setting description.

### Security

- Plugins: the gated capability tier — reading, watching, and typing into your
  terminal sessions, plus per-plugin keychain storage — is now grantable to
  third-party marketplace plugins behind explicit, danger-styled install-time
  consent. It was previously first-party-only. The install and update dialogs
  now show every declared permission in plain language, with the powerful ones
  called out in a separate warning block; a plugin that declares one always
  prompts for consent, even when install review is turned off. Command injection
  (`sessions.sendCommand`) moved from the public `sessions:write` permission to
  a new gated `terminal:write`, split from terminal reading. Keychain storage is
  now isolated per plugin (keys are namespaced `plugin:<id>:`), so one plugin can
  no longer read or overwrite another's secrets. No installed plugin gains
  anything without a fresh consent, and no shipped build exposed cross-plugin
  keychain data. Side-loaded and locally-scanned plugins still load without a
  consent prompt — writing to the plugins folder already implies full app
  privileges — so only install a local bundle you trust.
- Updated the bundled `quinn-proto` dependency to 0.11.15, picking up the fix
  for GHSA-4w2j-m93h-cj5j (#82).

## [0.12.0] - 2026-07-22

### Added

- Light/dark theme switching — switch manually from the Command Palette, the
  sidebar account menu, or Appearance settings, with live preview as you browse
- Automatic theme switching — follow the system appearance, a fixed schedule, or
  local sunrise/sunset
- New built-in "Voltius Light" theme
- Importing an SSH config now adopts existing matching connections instead of
  creating duplicates (#39)

### Changed

- Terminal behavior toggles (scrollback, minimap, select-to-copy, plain paste)
  now live in their own dedicated Terminal settings section (#37)

### Fixed

- Session cards no longer clip their shadows at the scroll edge (team and
  cross-device sessions)

## [0.11.0] - 2026-07-21

### Added

- Search within the Docker panel — a per-sub-tab find-bar filters resources live
  as you type, and Ctrl+F focuses it
- Redesigned snippet step editor — drag to reorder step cards with a clearer
  visual hierarchy, plus a slide-over picker for choosing remote paths

### Fixed

- Sync: a secret you changed locally is no longer overwritten by a stale copy
  from the server (#35)

## [0.10.1] - 2026-07-20

### Fixed

- Android: native IME bridge so the on-screen keyboard types into the terminal
  correctly, and the keyboard now dismisses when the terminal unmounts (#34)

## [0.10.0] - 2026-07-19

### Added

- Per-host notes — attach freeform notes to any host, kept in sync with the
  host's data
- Plain-paste toggle for the terminal — bypass bracketed paste when a remote
  program mishandles it
- Russian language support, selectable from the language picker in Appearance
  settings (#26)

### Fixed

- Country flag emoji now render as actual flags on Windows instead of
  two-letter codes (#31)
- Linux: worked around a WebKitGTK white-screen on AppImage under Wayland
- SSH: shell-integration wrappers now inherit the pty, so commands like
  `sudo -i` behave correctly

## [0.9.3] - 2026-07-19

### Fixed

- Auto port-forwarding no longer hijacks a local port that another process
  already uses. On Windows, connecting to a Docker-published service on
  `127.0.0.1` (e.g. MongoDB on `27017`) could reach Voltius's tunnel instead of
  the real service; Voltius now detects the in-use port and falls back to the
  next free one (#33)

## [0.9.2] - 2026-07-13

### Fixed

- SSH Config Sync and GitHub Gist Sync no longer keep syncing after the plugin
  is disabled — a disabled plugin now stays fully inert (no file watcher, no
  background sync, no push on quit)
- SFTP file panes now remember the "show hidden files" setting across panes,
  sessions, and relaunches, so dotfiles stay visible once you enable them

## [0.9.1] - 2026-07-13

### Fixed

- macOS: the app bundle is now ad-hoc signed, so a directly downloaded `.dmg`
  no longer fails on Apple Silicon with "Voltius.app is damaged and cannot be
  opened"; the standard Gatekeeper prompt appears instead

## [0.9.0] - 2026-07-05

### Added

- Multi-language support — the entire app can now run in French, selectable
  from a new language picker in Appearance settings (built on i18next)
- Snippet sequences — build multi-step snippets from script, file-transfer, and
  nested-snippet steps, run them across multiple hosts with variable prompts,
  choose a per-target conflict policy for transfers, and see a run-summary
  toast; includes a mobile step-list editor
- In-app bug reporting — generate a redacted diagnostics zip from a new
  Diagnostics settings section (or the command palette, dropdown, about page,
  and error toasts), backed by unified logging with a verbose toggle
- SFTP file-pane clipboard and keyboard navigation — copy/cut/paste files
  including across hosts, Explorer-style navigation keys (Backspace to go up,
  Alt-arrows for history, Home/End, Esc, F5 to refresh), and type-ahead search

## [0.8.1] - 2026-07-02

### Fixed

- Windows OpenSSH sessions that connected but showed a blank terminal now fall
  back to a plain shell
- Host metrics sparklines reset when switching hosts, so a newly selected host
  no longer briefly shows the previous host's graph data

## [0.8.0] - 2026-06-30

### Added

- SFTP intra-pane drag-to-move — drag files within a pane, including onto
  parent and breadcrumb drop targets, in both the terminal SFTP panel and
  fullscreen panes

### Fixed

- Ports tab badge counts the current host instead of all sessions
- Port-forward tunnels are cancelled on teardown so the local listener is freed
- WSL distro is pre-warmed so cold-start sessions don't hang
- Git Bash launches correctly (the `--rcfile` argument is passed before `-i`)
- Docker stack services refresh on poll and after actions
- Dropped a redundant SFTP panel drag ghost

## [0.7.1] - 2026-06-28

### Fixed

- Windows and macOS builds — renamed a mobile-terminal helper module so its
  filename no longer collides with a component file by letter case only, which
  broke the build on case-insensitive filesystems

## [0.7.0] - 2026-06-28

### Added

- Port forwarding panel overhaul — inline quick-forward row to create ad-hoc
  tunnels, save ad-hoc/auto tunnels as named rules with inline rename, copy
  localhost:port from active tunnel rows, an active-tunnel count badge on the
  ports rail icon, and a panel header with active count and section labels
- Auto port-forwarding is now shared across all terminals of the same host
  instead of being set up per-terminal
- Mobile terminal gestures — swipe-to-scroll, long-press text selection with a
  copy/paste toolbar, blank-area paste, and double-tap for Tab
- OSC 52 clipboard support, with a shared copy/paste helper across the terminal
- Per-connection toggle for legacy SSH algorithms, for connecting to old devices
- SFTP "follow cwd" now works through tmux and screen by polling the multiplexer

### Fixed

- New-session host status dot now reflects true reachability
- Pane close button closes the session instead of just detaching it
- Mobile terminal toolbar fixes — Copy now works, the toolbar is positioned
  correctly and closes on teardown, and swipe-scroll no longer triggers a stray
  tap

## [0.6.0] - 2026-06-25

### Added

- Built-in code editor for remote files — open and edit files over SFTP, edit
  local files, and diff local↔remote or across hosts, powered by CodeMirror 6
  with syntax highlighting for many languages and theming from the app palette
- VS Code-style editor tab bar — drag tabs to reorder, drag a tab into the
  editor area to open a diff, tab overflow handling, and type icons
- Diff view with apply ribbons, prev/next chunk navigation, collapse-unchanged,
  editable diffs with undo/redo, and color-coded chunks (green add / red delete
  / yellow modified)
- Auto-save — global and per-editor toggle, manual or debounced save, and a
  configurable max file size
- Double-click to open, dirty-close guard, and non-destructive save-error
  handling
- FTP and FTPS support

## [0.5.1] - 2026-06-18

### Fixed

- Linux: produce the aarch64 (ARM) packages again — the build host now ships
  xdg-open, which the URL-opener plugin needs to bundle into the AppImage

## [0.5.0] - 2026-06-18

### Added

- Voltius for Android — the full app now runs on Android (signed arm64 APK),
  with the terminal, hosts and folders, snippets, SFTP, Docker/metrics/processes
  panels, Proxmox, native keychain, and SAF download folders
- Updater: download banner and external-update status for installs that can't
  self-update
- Install options: Homebrew cask, winget, apt/yum package repos, and a client
  `setup.sh`

### Fixed

- Linux: the keychain now persists via the Secret Service instead of volatile
  kernel keyutils
- Updater: surface install errors instead of silently restarting, guard against
  concurrent update checks, and stop reusing a cross-session disk cache

## [0.4.0] - 2026-06-12

### Added

- Persistent SSH sessions via tmux/screen, enabled by default
- Cross-device shared sessions — pick up live sessions from another device
- Restore workspace on launch, behind a restore-workspace toggle
- New Session quick-launcher popover from the + button
- Ephemeral ssh/serial/local quick-connect from OmniSearch
- Local shell profiles as a Local section in the New Session popover and OmniSearch
- "Connect & Save" creates or updates a saved host for ephemeral connections
- Copy hostname/IP from the host context menu

### Changed

- Glass cards and glossy icon tiles for team & remote-device session cards
- Vault header content now counts as icon + count

### Fixed

- Default keepalive to balanced across frontend and backend, with stored-preference migration
- Short-circuit personal-vault writes before the keychain read (vault auth)

## [0.3.1] - 2026-06-09

### Changed

- Linux: the Termius importer now reads the master key through the system
  libsecret instead of a bundled D-Bus client — simpler dependencies and a
  slightly smaller Linux binary, with no change to import behavior

## [0.3.0] - 2026-06-09

### Added

- In-app "What's New" changelog modal with consolidated update controls
- X (Twitter) link in the About section
- Per-host shell integration is now inherit-aware
- SSH auto-retries transient connection failures, with configurable keepalive

### Changed

- Redesigned the interface around a unified glass/depth design language —
  grid cards, modals, buttons, toggles, form fields, command palette, and
  object avatars now share consistent elevation, focus rings, and surfaces

### Fixed

- Closing a pane in a multi-pane tab now preserves its siblings
- Closing a multi-pane tab removes its sessions synchronously
- SSH falls back to POSIX sh integration when the remote lacks bash
- Partial connection updates are routed correctly through the form mapper
- Inherited shell-integration toggle is no longer visually dimmed
- Text selection is suppressed while dragging panes

## [0.2.2] - 2026-06-08

### Fixed

- macOS release build failing to compile: enable the `keychain` feature on `apple-native-keyring-store` (required on macOS)

## [0.2.1] - 2026-06-08

### Fixed

- Termius import on Linux now reads the master key from the Secret Service (libsecret), fixing "Termius key not found in OS keychain" (#12)

## [0.2.0] - 2026-06-06

### Added

- Badge tar-accelerated transfers in the transfer queue
- Fall back to plain transfer when tar is unavailable
- Local-to-local SFTP transfers with progress
- Cancel-all button in the transfer queue
- Browse WSL distros as local SFTP hosts
- Toolbar layout controls replaced with always-visible icon pills
- Single and bulk export for snippets and PF rules

### Fixed

- Solid background for InfoTooltip
- Remote read handles now closed to prevent handle-limit exhaustion
- Symlinks dereferenced for tar downloads to local Windows paths
- Clipboard now uses native Tauri plugin to avoid WebView permission prompt
- Right-panel search results deduplicated when no folders exist
- No longer navigates into a folder when confirming its deletion
- Docked transfer queue styling matches global widget style

### Security

- Bumped russh 0.60 → 0.61.1 (fixes 3 SSH advisories)
- Bumped tar 0.4.45 → 0.4.46 (fixes GHSA-3pv8-6f4r-ffg2)

## [0.1.54] - 2026-06-03

### Added

- macOS `.dmg` installers, plus `.app` updater artifacts so macOS auto-updates work.

## [0.1.52] - 2026-06-03

### Added

- Fedora / RHEL builds: releases now include a native `.rpm` package, installable
  with `sudo dnf install ./Voltius-*.x86_64.rpm`.

### Fixed

- Release build profile settings are now applied (they were previously ignored),
  producing roughly 10% smaller binaries.
