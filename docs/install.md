# Installing Voltius

## <img src="../.github/media/icons/linux.svg" alt="" height="22" align="center" /> Linux

One command installs the app on Debian/Ubuntu, Fedora/RHEL and Arch:

```bash
curl -fsSL https://repo.voltius.app/setup.sh | sudo bash
```

On Debian/Ubuntu and Fedora/RHEL it adds the Voltius repository, so updates come with `sudo apt upgrade` or `sudo dnf upgrade`. The packages are GPG-signed and available for `amd64`/`x86_64` and `arm64`/`aarch64`. On Arch it installs `voltius-bin` from the AUR with `paru` or `yay`.

Prebuilt Linux packages need glibc 2.39 or newer. That means Ubuntu 24.04, Debian 13, Fedora 40, RHEL 10 or another distro from 2024 or later. On older releases, use the Flatpak below or [build from source](development.md#run-and-build).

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
[ezhkov](https://aur.archlinux.org/account/ezhkov/) from the community maintains this package, our CI doesn't publish it. There is also `voltius`, which builds from source, and `voltius-git` for the latest `main`. If one of them falls behind, use a direct download.

**Flatpak (FlatPark)**
```bash
flatpak install https://dl.flatpark.org/app.voltius.Voltius.flatpakref
```
[jing2uo](https://github.com/jing2uo) from the community maintains it on [FlatPark](https://flatpark.org/apps/app.voltius.Voltius), our CI doesn't publish it. It installs the official `.deb` unmodified and follows releases automatically. For now it is `x86_64` only.
</details>

## <img src="../.github/media/icons/apple.svg" alt="" height="22" align="center" /> macOS

```sh
brew install --cask voltiusapp/voltius/voltius
```

Voltius is signed and notarized by Apple. After updating from an older version,
macOS asks once for access to the keychain. Choose **Always Allow**.

## <img src="../.github/media/icons/windows.svg" alt="" height="22" align="center" /> Windows

```sh
winget install --id Voltius.Voltius -e
```

The app isn't code-signed yet, so Windows SmartScreen may warn about an unverified publisher.
Choose **More info → Run anyway**.

## <img src="../.github/media/icons/android.svg" alt="" height="22" align="center" /> Android

We recommend [Obtainium](https://github.com/ImranR98/Obtainium). It watches the releases of this
repo and installs each one as soon as it is published.

[<img src="../.github/media/badge_obtainium.png" alt="Get it on Obtainium" height="54">](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.voltius.app%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2FVoltiusApp%2Fvoltius%22%2C%22author%22%3A%22VoltiusApp%22%2C%22name%22%3A%22Voltius%22%7D)

Tap the badge **on your phone**. It opens Obtainium with the source filled in, or offers to
install Obtainium first. To add it by hand, choose **Add App** and enter
`https://github.com/VoltiusApp/voltius`.

Voltius is on Google Play too:

[<img src="../.github/media/badge_google_play.png" alt="Get it on Google Play" height="54">](https://play.google.com/store/apps/details?id=com.voltius.app)

You need Android 7.0 or newer on an `arm64-v8a` device. That covers every current phone, but not
x86_64 emulators or Chromebooks. The local terminal and the serial console only exist on desktop.

The APK on GitHub and the Google Play build are signed with the same key, so one can update the
other. If you have an APK from anywhere else, including one you built yourself, the update fails
with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. You have to uninstall that one first, which deletes its
local data.

<details>
<summary>Obtainium notes</summary>

- Android asks you to allow **Install unknown apps** for Obtainium on the first install.
- GitHub allows 60 API calls per hour and IP address without a login. If update checks
  start failing, add a personal access token in Obtainium under **Settings → Source-specific → GitHub**.
- If you use neither Obtainium nor Google Play, download `Voltius_<version>_aarch64.apk` from the
  [latest release](https://github.com/VoltiusApp/voltius/releases/latest). You then have to update by hand.
</details>

## <img src="../.github/media/icons/apple.svg" alt="" height="22" align="center" /> iOS

[<img src="../.github/media/badge_app_store.svg" alt="Download on the App Store" height="54">](https://apps.apple.com/app/voltius-ssh/id6826655375)
[<img src="https://img.shields.io/badge/Beta-TestFlight-0D96F6?style=for-the-badge&logo=apple&logoColor=white" alt="Join the beta on TestFlight" height="54">](https://testflight.apple.com/join/fmM14xtc)

Voltius runs on iPhones with iOS 16 or newer. The TestFlight beta gets each version as soon as it is released, before App Store review.

## Other downloads

Direct installers (`.dmg`, `.msi`, `.exe`, `.AppImage`) are on
[voltius.app/download](https://voltius.app/download). On macOS and Windows,
Voltius then updates itself.
