use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Path as AxumPath, Query, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, RwLock};

use crate::discovery::{list_all_sessions, DiscoverySnapshot};
use crate::ls_proxy::handle_ls_proxy;
use crate::pairing::PairingManager;
use crate::transcript::read_transcript_delta;
use crate::tunnel::TunnelManager;

#[derive(Clone)]
pub struct AppState {
    pub antigravity_dir: PathBuf,
    pub pairing: Arc<Mutex<PairingManager>>,
    pub snapshot: Arc<RwLock<DiscoverySnapshot>>,
    pub gzip_cache: Arc<RwLock<HashMap<String, (String, Vec<u8>)>>>,
    pub http_client: Client,
    pub ws_tx: broadcast::Sender<String>,
    pub tunnel: Arc<TunnelManager>,
    pub lan_url: String,
    pub port: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    code: String,
    #[serde(default)]
    device_name: String,
}

#[derive(Deserialize)]
struct WsQuery {
    token: Option<String>,
}

#[derive(Deserialize)]
struct OffsetQuery {
    offset: Option<u64>,
}

fn check_bearer(headers: &HeaderMap, pairing: &Arc<Mutex<PairingManager>>) -> bool {
    let tok = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.trim())
        .unwrap_or("");
    pairing
        .lock()
        .map(|p| p.verify_token(tok))
        .unwrap_or(false)
}

async fn health_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let snap = state.snapshot.read().await;
    let (host_id, hostname) = state
        .pairing
        .lock()
        .map(|p| (p.state.host_id.clone(), p.state.hostname.clone()))
        .unwrap_or_default();
    Json(serde_json::json!({
        "ok": true,
        "hostId": host_id,
        "hostname": hostname,
        "hubs": snap.hubs.len(),
        "sessions": snap.sessions.len(),
    }))
}

async fn pair_handler(
    State(state): State<AppState>,
    Json(body): Json<PairRequest>,
) -> Response {
    let res = state
        .pairing
        .lock()
        .map_err(|_| "Lock error".to_string())
        .and_then(|mut p| p.redeem_code(&body.code, &body.device_name));

    match res {
        Ok(r) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "ok": true,
                "hostId": r.host_id,
                "hostname": r.hostname,
                "deviceId": r.device_id,
                "token": r.token,
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"ok": false, "error": e})),
        )
            .into_response(),
    }
}

async fn sessions_handler(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !check_bearer(&headers, &state.pairing) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"ok": false, "error": "Unauthorized"})),
        )
            .into_response();
    }
    let snap = list_all_sessions(&state.http_client, &state.antigravity_dir).await;
    let (host_id, hostname) = state
        .pairing
        .lock()
        .map(|p| (p.state.host_id.clone(), p.state.hostname.clone()))
        .unwrap_or_default();
    Json(serde_json::json!({
        "ok": true,
        "hostId": host_id,
        "hostname": hostname,
        "hubs": snap.hubs,
        "sessions": snap.sessions,
    }))
    .into_response()
}

async fn transcript_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(conv_id): AxumPath<String>,
    Query(q): Query<OffsetQuery>,
) -> Response {
    if !check_bearer(&headers, &state.pairing) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"ok": false, "error": "Unauthorized"})),
        )
            .into_response();
    }
    let delta = read_transcript_delta(&state.antigravity_dir, &conv_id, q.offset.unwrap_or(0));
    Json(serde_json::json!({
        "ok": true,
        "conversationId": conv_id,
        "entries": delta.entries,
        "nextOffset": delta.next_offset,
    }))
    .into_response()
}

async fn ws_handler(
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let tok = q.token.unwrap_or_default();
    let ok = state
        .pairing
        .lock()
        .map(|p| p.verify_token(&tok))
        .unwrap_or(false);
    if !ok {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    ws.on_upgrade(move |socket| handle_sync_ws(state, socket))
}

async fn handle_sync_ws(state: AppState, socket: WebSocket) {
    let (mut tx, mut rx) = socket.split();
    let mut b_rx = state.ws_tx.subscribe();

    if let Ok(msg) = build_snapshot_json(&state).await {
        let _ = tx.send(Message::Text(msg.into())).await;
    }

    let send_task = tokio::spawn(async move {
        while let Ok(msg) = b_rx.recv().await {
            if tx.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let agy_dir = state.antigravity_dir.clone();
    while let Some(Ok(msg)) = rx.next().await {
        if let Message::Text(txt) = msg {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                if val.get("type").and_then(|v| v.as_str()) == Some("subscribe_transcript") {
                    if let Some(cid) = val.get("conversationId").and_then(|v| v.as_str()) {
                        let off = val.get("offset").and_then(|v| v.as_u64()).unwrap_or(0);
                        let delta = read_transcript_delta(&agy_dir, cid, off);
                        let payload = serde_json::json!({
                            "type": "transcript_delta",
                            "conversationId": cid,
                            "entries": delta.entries,
                            "nextOffset": delta.next_offset,
                        });
                        let _ = state.ws_tx.send(payload.to_string());
                    }
                }
            }
        }
    }

    send_task.abort();
}

async fn ls_proxy_entry(
    State(state): State<AppState>,
    req: Request<Body>,
) -> Response {
    let (mut parts, body) = req.into_parts();
    let method = parts.method.clone();
    let uri = parts.uri.clone();
    let headers = parts.headers.clone();
    let ws = WebSocketUpgrade::from_request_parts(&mut parts, &state).await.ok();
    let bytes = if ws.is_some() {
        axum::body::Bytes::new()
    } else {
        axum::body::to_bytes(body, 64 * 1024 * 1024)
            .await
            .unwrap_or_default()
    };
    handle_ls_proxy(state, method, uri, headers, ws, bytes).await
}

async fn build_snapshot_json(state: &AppState) -> Result<String, serde_json::Error> {
    let snap = state.snapshot.read().await;
    let (host_id, hostname) = state
        .pairing
        .lock()
        .map(|p| (p.state.host_id.clone(), p.state.hostname.clone()))
        .unwrap_or_default();
    serde_json::to_string(&serde_json::json!({
        "type": "sessions_snapshot",
        "hostId": host_id,
        "hostname": hostname,
        "hubs": snap.hubs,
        "sessions": snap.sessions,
    }))
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/pair", post(pair_handler))
        .route("/sessions", get(sessions_handler))
        .route("/sessions/{id}/transcript", get(transcript_handler))
        .route("/ws", get(ws_handler))
        .route("/ls-proxy/{*rest}", any(ls_proxy_entry))
        .with_state(state)
}

pub fn spawn_poller(state: AppState) {
    tokio::spawn(async move {
        let mut prev_states: HashMap<String, String> = HashMap::new();
        loop {
            let snap = list_all_sessions(&state.http_client, &state.antigravity_dir).await;
            let has_running = snap
                .sessions
                .iter()
                .any(|s| s.run_state == "RUN_STATE_RUNNING");

            for s in &snap.sessions {
                if let Some(prev) = prev_states.get(&s.id) {
                    if prev != &s.run_state {
                        let transition =
                            if prev == "RUN_STATE_RUNNING" && s.run_state == "RUN_STATE_IDLE" {
                                "completed"
                            } else if s.run_state == "RUN_STATE_RUNNING" {
                                "started"
                            } else {
                                "changed"
                            };
                        let ev = serde_json::json!({
                            "type": "session_state",
                            "transition": transition,
                            "session": s,
                        });
                        let _ = state.ws_tx.send(ev.to_string());
                    }
                }
                prev_states.insert(s.id.clone(), s.run_state.clone());
            }

            {
                let mut w = state.snapshot.write().await;
                *w = snap;
            }

            if state.ws_tx.receiver_count() > 0 {
                if let Ok(msg) = build_snapshot_json(&state).await {
                    let _ = state.ws_tx.send(msg);
                }
            }

            let delay_ms = if state.ws_tx.receiver_count() == 0 {
                12_000
            } else if has_running {
                2_500
            } else {
                5_000
            };
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
    });
}
