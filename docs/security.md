# Architecture and security

Voltius keeps your data on your device and works without an account. It encrypts private keys and passwords before writing them to disk. Host details are stored locally as plain JSON and are encrypted before they are synced.

## Protecting the vault

There are three ways to protect the vault.

### OS keychain, without an account

Voltius uses the secure storage of your system: macOS Keychain, Windows Credential Manager or Secret Service (via keytar/libsecret). You don't need a master password. Devices on the same network can still be paired by comparing a 6-digit code, and then sync directly.

### Master password

The vault is encrypted with a passphrase you choose, using Argon2id for key derivation and XChaCha20-Poly1305 for the data. By default, Voltius remembers the password in the OS keychain and opens the vault at launch without asking. On Linux and Windows, other programs running as you can read it there. To be asked at every launch, turn off **Remember master password** in **Settings › Account**.

### Voltius account

A free account pairs your devices automatically for local network sync and turns on file transfer with My Devices. Voltius Cloud (Pro) adds end-to-end encrypted sync through the Voltius server, so your devices stay in sync even when they are never online at the same time. It also keeps an encrypted backup.

## Signing in with an SSH agent

If you set a host's key to **SSH agent**, the agent on your device signs the login and Voltius never gets the key. FIDO2 security keys such as a YubiKey work this way too. [Signing in with an SSH agent](ssh-agent.md) covers the setup, including macOS.

## Web portal

You can also register and log in at [app.voltius.app](https://app.voltius.app). The portal runs the same `voltius-crypto` crate as the app, compiled to WebAssembly, and derives the keys in your browser with Argon2id and HKDF-SHA256. The server only receives an `auth_key`, never your password or encryption key.

## Terminal sharing

What you type and see in a shared terminal is end-to-end encrypted. Its name is not: the Voltius server gets it as plain text. That is the name of the tab or the host, or `user@host:port` if the host has no name. You can change it in the share menu before you share.

## Sync

Your devices can sync through Voltius Cloud, directly over the local network, or through a plugin that uses your own storage (Gist, Cloudflare or S3). Vault data is encrypted before it leaves the device in all three cases. The Voltius server, which handles both login and sync, can't read what is in your vault, and neither can GitHub, Cloudflare or your storage provider.

### Local network sync

Local network sync never goes through a server. Devices find each other over mDNS (`_voltius._tcp`) or at remembered and Tailscale/VPN addresses, then open a `Noise_NN_25519_ChaChaPoly_BLAKE2s` channel.

Inside that channel, each side proves that it holds the vault key. The proof is an HMAC-SHA256 over the handshake hash, with a key that HKDF derives from the vault key or from the group secret agreed during pairing with the 6-digit code. Each side also signs the handshake with its Ed25519 device key, which the other side pins. Only then do they exchange the same XChaCha20-Poly1305 blob that the cloud would store.

Team vaults are not included. They only sync through the server.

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

        subgraph PortalReg ["Web Portal (app.voltius.app)"]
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

    subgraph AuthLayer ["1. Vault Unlock (Tauri Desktop, voltius-crypto · native Rust)"]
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

    RegLayer -.->|"account created, use the same\ncredentials in desktop Cloud Account"| Cloud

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

    Note1>All synced vault data is ciphertext.\nAuth and sync are one server. Neither it nor GitHub can read the vault.\nLocal network sync talks to your own devices only.]:::note
    SyncLayer --- Note1
```

</details>
