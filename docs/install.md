# Installing Voltius

## <img src="../.github/media/icons/linux.svg" alt="" height="22" align="center" /> Linux

One command installs the app on Debian/Ubuntu, Fedora/RHEL and Arch:

```bash
curl -fsSL https://repo.voltius.app/setup.sh | sudo bash
```

On Debian/Ubuntu and Fedora/RHEL it adds the signed Voltius repository, so updates arrive through your normal `sudo apt upgrade` / `sudo dnf upgrade`. Packages are GPG-signed and provided for both `amd64`/`x86_64` and `arm64`/`aarch64`. On Arch it installs `voltius-bin` from the AUR with `paru` or `yay`.

Prebuilt Linux packages need **glibc 2.39 or newer**: Ubuntu 24.04+, Debian 13+, Fedora 40+, RHEL 10+ or another 2024-or-later distro. On older releases, use the Flatpak below or [build from source](development.md#run-and-build).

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

**<img src="../.github/media/icons/archlinux.svg" alt="" height="16" align="center" /> Arch (AUR)**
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

## <img src="../.github/media/icons/apple.svg" alt="" height="22" align="center" /> macOS — Homebrew

```sh
brew install --cask voltiusapp/voltius/voltius
```

Voltius is signed and notarized by Apple. After updating from an older version,
macOS asks once for access to the keychain: choose **Always Allow**.

## <img src="../.github/media/icons/windows.svg" alt="" height="22" align="center" /> Windows — winget

```sh
winget install --id Voltius.Voltius -e
```

Windows SmartScreen may warn that the publisher is unverified (the app is not yet
code-signed) — choose **More info → Run anyway**.

## <img src="../.github/media/icons/android.svg" alt="" height="22" align="center" /> Android — Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) is the recommended way: it watches this
repo's releases and installs each one as soon as it is published, the way a store would.

[<img src="../.github/media/badge_obtainium.png" alt="Get it on Obtainium" height="54">](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.voltius.app%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2FVoltiusApp%2Fvoltius%22%2C%22author%22%3A%22VoltiusApp%22%2C%22name%22%3A%22Voltius%22%7D)

Tap that badge **on the phone**: it opens Obtainium with the source pre-filled, or offers
to install Obtainium first. By hand: **Add App** → `https://github.com/VoltiusApp/voltius`.

Or get it from Google Play:

[<img src="../.github/media/badge_google_play.png" alt="Get it on Google Play" height="54">](https://play.google.com/store/apps/details?id=com.voltius.app)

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

## <img src="../.github/media/icons/apple.svg" alt="" height="22" align="center" /> iOS — App Store

[<img src="../.github/media/badge_app_store.svg" alt="Download on the App Store" height="54">](https://apps.apple.com/app/voltius-ssh/id6826655375)
[<img src="https://img.shields.io/badge/Beta-TestFlight-0D96F6?style=for-the-badge&logo=apple&logoColor=white" alt="Join the beta on TestFlight" height="54">](https://testflight.apple.com/join/fmM14xtc)

iPhone, iOS 16+. The TestFlight beta gets each version as soon as it is released, before App Store review.

## Other downloads

Direct installers (`.dmg`, `.msi`, `.exe`, `.AppImage`) are on
[voltius.app/download](https://voltius.app/download). Voltius updates itself in-app
on macOS and Windows after installation.
