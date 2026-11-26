# Antigravity Sync — Pure Rust Desktop Companion & Automated Relay Plan

## Overview
Replace the Node.js `companion/` CLI with a single standalone Windows executable (`antigravity-sync.exe`, ~10–15 MB) written in Rust, paired with 1-click Remote Access (Cloudflare Quick Tunnel + Google OAuth Relay) and QR-code pairing in the Android app.

---

## 1. Pure Rust Desktop Companion (`companion-rs/`)

### Tech Stack
- **Runtime & HTTP/WS Server**: `tokio` + `axum` + `tokio-tungstenite` + `reqwest`
- **System Tray & Native Window**: `tray-icon` + `eframe` / `egui`
- **QR Code Generation**: `qrcode` (rendered directly inside the `egui` window)
- **Discovery & Storage**:
  - `sysinfo` / Win32 `CreateToolhelp32Snapshot` for instant parent-process lookup (zero `powershell.exe` spawning)
  - `rusqlite` (bundled) reading a temp copy of `conversation_summaries.db` (zero SQLite lock contention with `language_server.exe`)
  - `serde` / `serde_json` for `sync_devices.json` compatibility

### Features
1. **System Tray + Compact Native Window**:
   - Displays **LAN Connect URL**, **6-digit Pairing Code**, and **Scannable QR Code** (`antigravity-sync://pair?url=...&remoteUrl=...&code=...`).
   - Lists live IDE hubs (`ShuaibPC · Desktop - Antigravity`, `Antigravity IDE`, `Visual Studio Code`, `Android Studio`) with port & connection status.
   - **Start on Windows Login** toggle (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`).
   - **Minimize to Tray** on window close; tray menu with *Open*, *Copy Pairing Code*, and *Quit*.
2. **Wire-Compatible Sync & `/ls-proxy/` Engine**:
   - Implements `/health`, `/pair`, `/sessions`, `/sessions/:id/transcript`, `/ws`, and `/ls-proxy/<hubPort>/t/<token>/*`.
   - In-memory `gzip` + `Cache-Control` caching for `main.js` and CSS assets.
   - `<head>` shim injection (`<base>`, `history.replaceState(..., '/')`, `fetch`/`Request`/`XHR`/`WebSocket`/`img.src` rewriting, `WebSocket.OPEN` constants).
   - Bidirectional `/connect-websocket` proxy with `Origin` stripping and `TCP_NODELAY`.

---

## 2. Automated Remote Access & Google Relay (Zero Manual Setup)

### Option A: 1-Click Remote Access Tunnel (No Cloud Account Required)
- Clicking **Enable Remote Access** in the Rust desktop window checks `%LOCALAPPDATA%\AntigravitySync\cloudflared.exe` (downloads from official GitHub releases if absent) and starts a Quick Tunnel to `http://127.0.0.1:47820`.
- Captures the generated `https://*.trycloudflare.com` URL and embeds it in the QR code so the phone gets both LAN and Remote URLs automatically.

### Option B: Permanent Google Relay (OAuth PKCE)
- **Desktop**: **Sign in with Google** button opens the browser OAuth PKCE flow to `http://127.0.0.1:<ephemeral>/callback`, obtains the Google ID/refresh token automatically, and connects the Relay uplink.
- **Android**: **Sign in with Google** + **Scan QR Code** in **Settings → Remote PCs** pairs both LAN and Remote URLs in one tap with no manual IP or token entry.

---

## 3. Milestones
1. **Phase 1**: Scaffold `companion-rs/` (`discovery`, `pairing`, `server`, `ls_proxy`, `ws`) with unit tests matching `companion/test/`.
2. **Phase 2**: Add `tray-icon` + `eframe`/`egui` window, QR code, and Windows auto-start toggle.
3. **Phase 3**: Add 1-click `cloudflared` remote tunnel + Google OAuth PKCE in `companion-rs/`.
4. **Phase 4**: Add QR Code scanner + Google Sign-In pairing in `app/` and `web/src/patches/remote_sync/panel.js`, then build & verify `dist/antigravity.apk`.
