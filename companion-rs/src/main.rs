#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acp_ui;
mod autostart;
mod discovery;
mod ls_proxy;
mod pairing;
mod server;
mod transcript;
mod tunnel;
mod ui;

use reqwest::Client;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, RwLock};

use discovery::{default_antigravity_dir, DiscoverySnapshot};
use pairing::PairingManager;
use server::{build_router, spawn_poller, AppState};
use tunnel::TunnelManager;
use ui::CompanionApp;

fn detect_lan_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn detect_tailscale_ip() -> Option<String> {
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        for (_name, ip) in ifaces {
            if let std::net::IpAddr::V4(v4) = ip {
                let o = v4.octets();
                // Tailscale CGNAT range: 100.64.0.0/10
                if o[0] == 100 && (64..=127).contains(&o[1]) {
                    return Some(v4.to_string());
                }
            }
        }
    }
    None
}

fn terminate_existing_instances() {
    let my_pid = std::process::id();
    let mut sys = sysinfo::System::new();
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        sysinfo::ProcessRefreshKind::nothing(),
    );
    let mut killed = false;
    for (pid, proc_info) in sys.processes() {
        let p = pid.as_u32();
        if p == my_pid {
            continue;
        }
        let name = proc_info.name().to_string_lossy().to_lowercase();
        if name == "antigravity-sync.exe" || name == "antigravity-sync" {
            if proc_info.kill() {
                killed = true;
            }
        }
    }
    if killed {
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

fn main() {
    terminate_existing_instances();
    let port: u16 = std::env::var("AGY_SYNC_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(47820);
    let antigravity_dir = default_antigravity_dir();
    let mut pairing_mgr = PairingManager::load(&antigravity_dir);
    let _ = pairing_mgr.issue_pairing_code(10 * 60 * 1000);

    let lan_ip = detect_lan_ip();
    let lan_url = format!("http://{}:{}", lan_ip, port);

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("Failed to create tokio runtime");

    let http_client = Client::builder()
        .no_proxy()
        .build()
        .expect("Failed to build reqwest client");

    let (ws_tx, _) = broadcast::channel(64);
    let tunnel = Arc::new(TunnelManager::new());
    let state = AppState {
        antigravity_dir: antigravity_dir.clone(),
        pairing: Arc::new(Mutex::new(pairing_mgr)),
        snapshot: Arc::new(RwLock::new(DiscoverySnapshot::default())),
        gzip_cache: Arc::new(RwLock::new(HashMap::new())),
        http_client,
        ws_tx,
        tunnel,
        lan_url,
        port,
    };

    let rt_handle = rt.handle().clone();
    let server_state = state.clone();
    rt.spawn(async move {
        let app = build_router(server_state.clone());
        let addr = SocketAddr::from(([0, 0, 0, 0], port));
        let mut listener = None;
        for _ in 0..10 {
            match tokio::net::TcpListener::bind(addr).await {
                Ok(l) => {
                    listener = Some(l);
                    break;
                }
                Err(_) => tokio::time::sleep(std::time::Duration::from_millis(200)).await,
            }
        }
        spawn_poller(server_state);
        if let Some(l) = listener {
            let _ = axum::serve(l, app).await;
        }
    });

    let icon_bytes = include_bytes!("../assets/icon_64.rgba").to_vec();
    let app_icon = eframe::egui::IconData {
        rgba: icon_bytes,
        width: 64,
        height: 64,
    };

    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_inner_size([580.0, 840.0])
            .with_min_inner_size([540.0, 720.0])
            .with_icon(std::sync::Arc::new(app_icon))
            .with_resizable(true),
        ..Default::default()
    };

    let ui_state = state.clone();
    let _ = eframe::run_native(
        "Antigravity Sync",
        options,
        Box::new(move |cc| Ok(Box::new(CompanionApp::new(cc.egui_ctx.clone(), ui_state, rt_handle)))),
    );
}
