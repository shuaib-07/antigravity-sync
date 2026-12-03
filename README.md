<div align="center">

  <img src="docs/assets/logo.png" alt="Antigravity Sync" width="88" height="88" style="border-radius: 20px;" />

  # Antigravity Sync

**Autonomous AI development on Android & ARM64 + Native Rust Desktop Companion for live cross-device IDE sync.**

  [![Android](https://img.shields.io/badge/Android-7.0%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://android.com)
  [![ARM64](https://img.shields.io/badge/ARM64-v8.0--A%2B-1A73E8?style=for-the-badge&logo=arm&logoColor=white)](https://arm.com)
  [![Rust Companion](https://img.shields.io/badge/Rust-Desktop_Sync-000000?style=for-the-badge&logo=rust&logoColor=white)](companion-rs/)
  [![Version](https://img.shields.io/badge/Version-3.0.6-6750A4?style=for-the-badge&logo=github&logoColor=white)](https://github.com/shuaib-07/antigravity-sync/releases)
  [![Core](https://img.shields.io/badge/Core-2.37.0-4285F4?style=for-the-badge&logo=google&logoColor=white)](modules/core/spec/version.env)
  [![License](https://img.shields.io/badge/License-Apache_2.0-E65100?style=for-the-badge&logo=apache&logoColor=white)](LICENSE)

  <sub>Styled with [m3-Markdown-Badges](https://ziadoua.github.io/m3-Markdown-Badges/) · Built on [salmanbappi/antigravity-android](https://github.com/salmanbappi/antigravity-android)</sub>

  <br/>

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero_light.png">
    <img alt="Antigravity Sync Interface" src="docs/assets/hero_dark.png" width="100%" style="border-radius: 12px; border: 1px solid rgba(128,128,128,0.2);" />
  </picture>

</div>

---

### Overview

**Antigravity Sync** pairs a lightweight **Rust (`egui`) Desktop Companion** (`antigravity-sync.exe`) with **Antigravity for Android** so you can control live desktop IDE sessions (`Antigravity`, `Antigravity IDE`, `VS Code`, and `Android Studio ACP`) directly from your phone — over **Local LAN Wi-Fi**, **Tailscale (100% Free, Permanent)**, or an optional **Temporary Cloudflare Quick Tunnel** — alongside full autonomous agentic coding directly on mobile hardware.

No PRoot, chroot, or virtualization overhead. On-device sessions run bare-metal inside native Android userspace (Bionic), unleashing the full read/write speed of UFS storage and physical CPU cores. Driven by Gemini models, the agent inspects repositories, authors code across multiple files, compiles binaries, and runs tests completely on-device.

---

### Key Features

* **Remote PC Sync (LAN + Tailscale + Temporary Quick Tunnel):**
  * **Dual LAN + Tailscale Auto-Switching:** Scan the QR code once to save **both** your PC's Local LAN URL and Tailscale `100.x.y.z` URL — automatically using LAN on home Wi-Fi (Tailscale OFF) and Tailscale over 5G/external Wi-Fi (Tailscale ON) with no re-pairing needed.
  * **Native Rust (`egui`) Desktop Companion:** Instant startup, low RAM footprint, system tray minimize/restore, paired device deduplication/revoke, live **Android Studio (ACP Plugin)** mirror, and WiX MSI installer (`AntigravitySync-Setup.msi`).
  * **Step-by-Step Tailscale Setup Guide & Connection Safeguards:** Built into both Desktop & Mobile (`Settings -> Remote PC`), including settings to turn **Use Tailscale DNS** OFF on mobile and desktop, ensure no exit node is selected on PC, and configure Private DNS so internet never drops.
  * **Optional Temporary Cloudflare Quick Tunnel:** Zero-account instant `trycloudflare.com` link for quick sessions (with clear notice that the URL changes and requires re-pairing after app close or PC restart).
* **Autonomous Agent:** Plans tasks, edits code across project trees, executes shell tools, and fixes build errors.
* **Elevated Control (Root & Shizuku):** Optional native `uid=0` support (`agy-root`, `su`, `sudo`, `agy-sys`) for KernelSU/bakaSU/Magisk/APatch with Doze/OOM anti-kill resilience, alongside non-root Shizuku (`uid=2000`) via `rish`.
* **Chat Image Paste & Background Alerts:** Paste screenshots directly from Android clipboard or keyboard (`commitContent`), plus clickable background agent completion notifications (for both Local and Remote PC sessions).
* **Native In-App GitHub Updater & About Page:** Check GitHub Releases (`shuaib-07/antigravity-sync`), view **What's New** modal release notes, and download & install APK/MSI updates directly inside the app (`Settings -> About` on Android, **About & Updates** card on Desktop).
* **Built-in `pkg` Manager:** Fast package manager installing development runtimes (`git`, `python`, `node`, `clang`) from Termux repos.
* **Adaptive Viewports:** Seamless touch-first mobile UI with optional desktop layout and side-by-side packaging (`com.agy.sync` alongside `com.agy`).
* **In-Place Upgrades:** Consistent keystore guarantees updating APKs without losing sessions or workspace data, paired with `agy-upgrade` CLI backup/restore.

---

### App Previews & Cross-Device Sync

<div align="center">
  <h4>Desktop Companion & Live PC Discovery</h4>
  <p>
    <a href="docs/assets/Screenshots/desktop_companion.png"><img src="docs/assets/Screenshots/desktop_companion.png" width="370" alt="Antigravity Sync Desktop Companion" title="Desktop Companion (v3.0.4+)" style="border-radius: 12px; margin-right: 12px;" /></a>
    <a href="docs/assets/Screenshots/mobile_remote_pc_sidebar.png"><img src="docs/assets/Screenshots/mobile_remote_pc_sidebar.png" width="220" alt="Remote PC IDE Hubs in Mobile Sidebar" title="Mobile Remote PC Sidebar" style="border-radius: 12px;" /></a>
  </p>
  <sub>Native Rust egui Desktop Companion (with Windows & Tailscale Startup Toggles & DNS Safeguards) &bull; Live Antigravity, Antigravity IDE &amp; VS Code Discovery</sub>
</div>

<br/>

<p align="center">
  <a href="docs/assets/Screenshots/mobile_remote_pc_sidebar.png"><img src="docs/assets/Screenshots/mobile_remote_pc_sidebar.png" width="165" alt="Remote PC Hubs" title="Remote PC Hubs" /></a>
  <a href="docs/assets/Screenshots/mobile_live_chat_mirror.png"><img src="docs/assets/Screenshots/mobile_live_chat_mirror.png" width="165" alt="Live Chat Session Mirror" title="Live Chat Session Mirror" /></a>
  <a href="docs/assets/Screenshots/mobile_remote_pc_pairing.png"><img src="docs/assets/Screenshots/mobile_remote_pc_pairing.png" width="165" alt="LAN + Tailscale Pairing" title="LAN + Tailscale Pairing" /></a>
  <a href="docs/assets/Screenshots/mobile_tailscale_guide.png"><img src="docs/assets/Screenshots/mobile_tailscale_guide.png" width="165" alt="Tailscale Setup Guide" title="Tailscale Setup Guide" /></a>
</p>

<p align="center">
  <a href="docs/assets/Screenshots/mobile_tailscale_safeguards.png"><img src="docs/assets/Screenshots/mobile_tailscale_safeguards.png" width="165" alt="Connection Safeguards" title="Connection Safeguards" /></a>
  <a href="docs/assets/Screenshots/mobile_settings_permissions.png"><img src="docs/assets/Screenshots/mobile_settings_permissions.png" width="165" alt="General Settings & Permissions" title="General Settings & Permissions" /></a>
  <a href="docs/assets/Screenshots/mobile_swarm_hive.png"><img src="docs/assets/Screenshots/mobile_swarm_hive.png" width="165" alt="Swarm Hive View" title="Swarm Hive View" /></a>
  <a href="docs/assets/Screenshots/mobile_swarm_graph.png"><img src="docs/assets/Screenshots/mobile_swarm_graph.png" width="165" alt="Swarm Mention Graph" title="Swarm Mention Graph" /></a>
</p>

<p align="center">
  <sub>Remote PC Hubs &bull; Live Chat Mirror &bull; LAN/Tailscale Auto-Switch &bull; Tailscale Guide &bull; Safeguards &bull; Settings &bull; Swarm Hive &bull; Swarm Graph</sub>
</p>

---

### Tech Stack

[![Android](https://img.shields.io/badge/Java-Android_SDK-ED8B00?style=for-the-badge&logo=openjdk&logoColor=white)](app/)
[![Rust](https://img.shields.io/badge/Rust-egui_&_Axum-DEA584?style=for-the-badge&logo=rust&logoColor=black)](companion-rs/)
[![Tailscale](https://img.shields.io/badge/Tailscale-Remote_Access-242424?style=for-the-badge&logo=tailscale&logoColor=white)](https://tailscale.com)
[![WiX](https://img.shields.io/badge/Windows-WiX_MSI-0078D4?style=for-the-badge&logo=windows&logoColor=white)](companion-rs/wix/main.wxs)

---

### Building from Source

#### Android APK (`com.agy.sync`)
```bash
bash modules/builder/build_apk.sh
# Output: dist/antigravity.apk
```

#### Windows Desktop Companion & MSI (`AntigravitySync-Setup.msi`)
```powershell
cd companion-rs
cargo test
cargo build --release
wix build wix\main.wxs -ext WixToolset.UI.wixext -ext WixToolset.Util.wixext -o ..\dist\AntigravitySync-Setup.msi
```

---

### Credits & License

* **Upstream Project:** Built on top of [salmanbappi/antigravity-android](https://github.com/salmanbappi/antigravity-android).
* **License:** Distributed under the [Apache License 2.0](LICENSE).

<div align="center">
  <sub>Join the upstream <a href="https://discord.gg/gqPrxydDdS">Discord Community</a> &bull; Licensed under the <a href="LICENSE">Apache 2.0 License</a></sub>
</div>
