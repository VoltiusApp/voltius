# Development

How to build and run Voltius from source. [CONTRIBUTING.md](../CONTRIBUTING.md) covers issues, commit messages and pull requests.

## Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [pnpm](https://pnpm.io/) — `npm i -g pnpm`
- [Rust](https://rustup.rs/) (stable toolchain)
- Tauri prerequisites for your platform — see [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites/)

## Run and build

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

## Cross-compiling in Docker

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

## Tech stack

| Layer       | Tech                               |
|-------------|------------------------------------|
| Frontend    | React 19, TypeScript, Tailwind CSS |
| Desktop & mobile | Rust, Tauri 2 (Windows, macOS, Linux, Android, iOS) |
| Web portal  | `voltius-crypto` compiled to WebAssembly |
| Sync Server | Rust, Axum, PostgreSQL             |
| Terminal    | xterm.js (WebGL Accelerated)       |
| SSH/SFTP    | russh                              |
| Security    | Argon2id, HKDF-SHA256, XChaCha20-Poly1305 (E2EE) |
