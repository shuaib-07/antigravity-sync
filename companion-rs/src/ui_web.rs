use axum::extract::State;
use axum::response::{Html, IntoResponse};
use axum::Json;
use qrcode::render::svg;
use qrcode::QrCode;
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;

use crate::autostart::{is_autostart_enabled, set_autostart};
use crate::server::AppState;

fn setup_marker_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("AntigravitySync")
        .join("setup_done")
}

fn is_setup_done() -> bool {
    setup_marker_path().exists()
}

fn mark_setup_done() {
    let p = setup_marker_path();
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(p, b"1");
}

fn make_qr_svg(uri: &str) -> String {
    let Ok(code) = QrCode::new(uri.as_bytes()) else {
        return String::new();
    };
    code.render::<svg::Color>()
        .min_dimensions(156, 156)
        .max_dimensions(156, 156)
        .dark_color(svg::Color("#09090b"))
        .light_color(svg::Color("#ffffff"))
        .build()
}

pub async fn ui_index_handler() -> Html<&'static str> {
    Html(include_str!("../assets/ui.html"))
}

pub async fn ui_state_handler(State(state): State<AppState>) -> impl IntoResponse {
    let t = state
        .tunnel
        .state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let (hostname, code, device_count, pairing_uri) = {
        let mut p = state.pairing.lock().unwrap();
        let pending = p.current_code();
        let uri = p.build_pairing_uri(&state.lan_url, &t.public_url, &pending.code);
        (
            p.state.hostname.clone(),
            pending.code,
            p.state.devices.len(),
            uri,
        )
    };
    let hubs = state.snapshot.read().await.hubs.clone();
    let qr_svg = make_qr_svg(&pairing_uri);
    let show_wizard = !is_setup_done() || device_count == 0;

    Json(serde_json::json!({
        "hostname": hostname,
        "code": code,
        "lanUrl": state.lan_url,
        "remoteUrl": t.public_url,
        "tunnelStatus": t.status_text,
        "tunnelRunning": t.running,
        "deviceCount": device_count,
        "qrSvg": qr_svg,
        "hubs": hubs,
        "autostart": is_autostart_enabled(),
        "showWizard": show_wizard,
    }))
}

pub async fn ui_new_code_handler(State(state): State<AppState>) -> impl IntoResponse {
    let code = state
        .pairing
        .lock()
        .map(|mut p| p.issue_pairing_code(10 * 60 * 1000).code)
        .unwrap_or_default();
    Json(serde_json::json!({ "ok": true, "code": code }))
}

#[derive(Deserialize)]
pub struct ToggleBody {
    pub enabled: bool,
}

pub async fn ui_tunnel_handler(
    State(state): State<AppState>,
    Json(body): Json<ToggleBody>,
) -> impl IntoResponse {
    if body.enabled {
        state.tunnel.start(state.port);
    } else {
        state.tunnel.stop();
    }
    Json(serde_json::json!({ "ok": true }))
}

pub async fn ui_autostart_handler(Json(body): Json<ToggleBody>) -> impl IntoResponse {
    match set_autostart(body.enabled) {
        Ok(()) => Json(serde_json::json!({ "ok": true, "enabled": is_autostart_enabled() })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn ui_wizard_done_handler() -> impl IntoResponse {
    mark_setup_done();
    Json(serde_json::json!({ "ok": true }))
}

pub async fn ui_quit_handler(State(state): State<AppState>) -> impl IntoResponse {
    state.tunnel.stop();
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        std::process::exit(0);
    });
    Json(serde_json::json!({ "ok": true }))
}
