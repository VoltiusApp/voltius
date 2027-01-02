# Development

How to build and run Voltius from source. [CONTRIBUTING.md](../CONTRIBUTING.md) covers issues, commit messages and pull requests.

## Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [pnpm](https://pnpm.io/), installed with `npm i -g pnpm`
- [Rust](https://rustup.rs/) (stable toolchain)
- the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform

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

## Run the tests

```bash
pnpm test                # frontend
pnpm build               # the Rust crates embed dist/, so build it once first
cargo test --workspace   # Rust
```

CI runs both on every pull request, with `cargo fmt`, `cargo clippy`, builds for each platform, CodeQL, and tests against real SSH, database, VNC and RDP servers. The encryption code is also fuzzed every week.

## Cross-compiling in Docker

`Dockerfile.cross-compile` builds Windows (x64/ARM64) and Linux (x64/ARM64) binaries without setting up a toolchain on your machine. Tauri requires `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_KEY_PASSWORD` to be set even without code signing. Any non-empty value works.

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

## Adding a field to a saved object

Snippets, port forwarding rules, identities, keys and folders are described field by field in `src/plugins/objectTables.ts`, hosts in `src/plugins/toolSurface/tools/connections.ts`. The MCP tool schemas come from there, and so do reads and partial updates, except for hosts. After adding a field to the object's `FormData` type, `tsc` fails until the field has a schema there or is marked `hidden` with a reason. The schema must match the type exactly, nested fields included, or be marked `narrowed`.

Hide a field, or give it its own permission, if it can hold a secret or make something run.

## Tech stack

| Layer       | Tech                               |
|-------------|------------------------------------|
| Frontend    | React 19, TypeScript, Tailwind CSS |
| Desktop and mobile | Rust, Tauri 2 (Windows, macOS, Linux, Android, iOS) |
| Web portal  | `voltius-crypto` compiled to WebAssembly |
| Sync server | Rust, Axum, PostgreSQL             |
| Terminal    | xterm.js (WebGL accelerated)       |
| SSH/SFTP    | russh                              |
| Security    | Argon2id, HKDF-SHA256, XChaCha20-Poly1305 (E2EE) |
