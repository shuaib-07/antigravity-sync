use reqwest::Client;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HubInfo {
    pub pid: u32,
    pub ide: String,
    pub app_name: String,
    pub http_port: u16,
    pub ls_version: String,
    pub workspace: String,
    #[serde(skip_serializing)]
    pub csrf_token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub run_state: String,
    pub update_time: String,
    pub project_id: String,
    pub project_name: String,
    pub ide: String,
    pub hub_port: u16,
    pub ls_version: String,
}

#[derive(Debug, Clone, Default)]
pub struct DiscoverySnapshot {
    pub hubs: Vec<HubInfo>,
    pub sessions: Vec<SessionSummary>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubFile {
    pid: u32,
    http_port: u16,
    ls_version: Option<String>,
    csrf_token: Option<String>,
}

#[derive(Default)]
struct ProjectNameCache {
    db_path: PathBuf,
    mtime_ms: u64,
    fetched_at_ms: u64,
    by_conv: HashMap<String, String>,
    by_proj: HashMap<String, String>,
}

static PARENT_CACHE: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
static PROJ_CACHE: OnceLock<Mutex<ProjectNameCache>> = OnceLock::new();

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn default_antigravity_dir() -> PathBuf {
    if let Ok(v) = std::env::var("ANTIGRAVITY_DATA_DIR") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".gemini")
        .join("antigravity")
}

pub fn classify_ide(process_name: &str) -> String {
    let lower = process_name.to_lowercase();
    if lower.contains("antigravity") {
        return "desktop".to_string();
    }
    if lower.contains("code") || lower.contains("cursor") || lower.contains("windsurf") {
        return "vscode".to_string();
    }
    if lower.contains("studio") || lower.contains("idea") || lower.contains("jetbrains") {
        return "android-studio".to_string();
    }
    if lower.contains("node") || lower.contains("cmd") || lower.contains("powershell") || lower.contains("bash") {
        return "cli".to_string();
    }
    "unknown".to_string()
}

pub fn format_app_name(process_name: &str, ide: &str) -> String {
    let raw = process_name.trim();
    let lower = raw.to_lowercase();
    if lower.contains("antigravity ide") {
        return "Antigravity IDE".to_string();
    }
    if lower.contains("antigravity") {
        return "Antigravity".to_string();
    }
    if lower.contains("cursor") {
        return "Cursor".to_string();
    }
    if lower.contains("windsurf") {
        return "Windsurf".to_string();
    }
    if lower.contains("code") {
        return "Visual Studio Code".to_string();
    }
    if lower.contains("studio") || lower.contains("idea") {
        return "Android Studio".to_string();
    }
    if !raw.is_empty() && raw != "unknown" {
        return raw.trim_end_matches(".exe").trim_end_matches(".EXE").to_string();
    }
    match ide {
        "vscode" => "Visual Studio Code".to_string(),
        "android-studio" => "Android Studio".to_string(),
        _ => "Antigravity".to_string(),
    }
}

pub fn extract_project_name(project_id: &str) -> String {
    let raw = project_id.trim();
    if raw.is_empty() {
        return "Other Chats".to_string();
    }
    if raw.len() == 36 && raw.chars().filter(|&c| c == '-').count() == 4 {
        return "Other Chats".to_string();
    }
    let cleaned = raw
        .strip_prefix("file:///")
        .or_else(|| raw.strip_prefix("file://"))
        .unwrap_or(raw)
        .trim_end_matches('/');
    let decoded = urlencoding::decode(cleaned)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| cleaned.to_string());
    decoded
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .last()
        .map(|s| s.to_string())
        .unwrap_or_else(|| raw.to_string())
}

fn load_project_name_map(antigravity_dir: &Path) -> (HashMap<String, String>, HashMap<String, String>) {
    let db_path = antigravity_dir.join("conversation_summaries.db");
    let now = now_ms();
    let cache_lock = PROJ_CACHE.get_or_init(|| Mutex::new(ProjectNameCache::default()));

    if let Ok(mut guard) = cache_lock.lock() {
        if guard.db_path == db_path && now.saturating_sub(guard.fetched_at_ms) < 60_000 {
            return (guard.by_conv.clone(), guard.by_proj.clone());
        }
        let mtime_ms = fs::metadata(&db_path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if mtime_ms == 0 {
            return (HashMap::new(), HashMap::new());
        }
        if guard.db_path == db_path && guard.mtime_ms == mtime_ms {
            guard.fetched_at_ms = now;
            return (guard.by_conv.clone(), guard.by_proj.clone());
        }
        drop(guard);

        // Lock-free temp copy of conversation_summaries.db (+ WAL/SHM)
        let tmp_base = std::env::temp_dir().join(format!("agy_sync_rs_{}.db", std::process::id()));
        let mut by_conv = HashMap::new();
        let mut by_proj = HashMap::new();

        if fs::copy(&db_path, &tmp_base).is_ok() {
            for suffix in ["-wal", "-shm"] {
                let src = PathBuf::from(format!("{}{}", db_path.display(), suffix));
                let dst = PathBuf::from(format!("{}{}", tmp_base.display(), suffix));
                let _ = fs::copy(&src, &dst);
            }
            if let Ok(conn) = Connection::open_with_flags(&tmp_base, OpenFlags::SQLITE_OPEN_READ_ONLY) {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT conversation_id, project_id, workspace_uris FROM conversation_summaries",
                ) {
                    let rows = stmt.query_map([], |row| {
                        let cid: Option<String> = row.get(0)?;
                        let pid: Option<String> = row.get(1)?;
                        let uris: Option<String> = row.get(2)?;
                        Ok((cid.unwrap_or_default(), pid.unwrap_or_default(), uris.unwrap_or_default()))
                    });
                    if let Ok(iter) = rows {
                        for (cid, pid, uris) in iter.flatten() {
                            if let Ok(arr) = serde_json::from_str::<Vec<String>>(&uris) {
                                if let Some(first) = arr.first() {
                                    let ws = extract_project_name(first);
                                    if ws != "Other Chats" {
                                        if !cid.is_empty() {
                                            by_conv.insert(cid, ws.clone());
                                        }
                                        if !pid.is_empty() {
                                            by_proj.insert(pid, ws);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for suffix in ["", "-wal", "-shm"] {
                let _ = fs::remove_file(format!("{}{}", tmp_base.display(), suffix));
            }
        }

        if let Ok(mut guard) = cache_lock.lock() {
            guard.db_path = db_path;
            guard.mtime_ms = mtime_ms;
            guard.fetched_at_ms = now;
            guard.by_conv = by_conv.clone();
            guard.by_proj = by_proj.clone();
        }
        return (by_conv, by_proj);
    }

    (HashMap::new(), HashMap::new())
}

fn discover_candidate_hubs(antigravity_dir: &Path) -> Vec<(HubFile, String, String)> {
    let daemon_dir = antigravity_dir.join("daemon");
    let Ok(entries) = fs::read_dir(&daemon_dir) else {
        return Vec::new();
    };

    let mut raw_hubs = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("hub_") || !name.ends_with(".json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(entry.path()) {
            if let Ok(hub) = serde_json::from_str::<HubFile>(&raw) {
                raw_hubs.push(hub);
            }
        }
    }
    if raw_hubs.is_empty() {
        return Vec::new();
    }

    let cache = PARENT_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut need_sys = false;
    let mut cached_map = cache.lock().map(|g| g.clone()).unwrap_or_default();
    for h in &raw_hubs {
        if !cached_map.contains_key(&h.pid) {
            need_sys = true;
            break;
        }
    }

    let mut sys = System::new();
    if need_sys {
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing(),
        );
    } else {
        let pids: Vec<Pid> = raw_hubs.iter().map(|h| Pid::from_u32(h.pid)).collect();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&pids),
            true,
            ProcessRefreshKind::nothing(),
        );
    }

    let mut alive_pids = HashSet::new();
    let mut out = Vec::new();

    for hub in raw_hubs {
        let pid = Pid::from_u32(hub.pid);
        let Some(proc_info) = sys.process(pid) else {
            continue;
        };
        alive_pids.insert(hub.pid);

        let parent_name = if let Some(cached) = cached_map.get(&hub.pid) {
            cached.clone()
        } else {
            let pname = proc_info
                .parent()
                .and_then(|ppid| sys.process(ppid))
                .map(|p| p.name().to_string_lossy().to_string())
                .unwrap_or_default();
            cached_map.insert(hub.pid, pname.clone());
            pname
        };

        let ide = classify_ide(&parent_name);
        let app_name = format_app_name(&parent_name, &ide);
        out.push((hub, ide, app_name));
    }

    if let Ok(mut guard) = cache.lock() {
        for pid in alive_pids {
            if let Some(v) = cached_map.get(&pid) {
                guard.insert(pid, v.clone());
            }
        }
        guard.retain(|pid, _| {
            let p = Pid::from_u32(*pid);
            sys.process(p).is_some()
        });
    }

    out
}

pub async fn list_all_sessions(client: &Client, antigravity_dir: &Path) -> DiscoverySnapshot {
    let candidates = discover_candidate_hubs(antigravity_dir);
    let (by_conv, by_proj) = load_project_name_map(antigravity_dir);

    let mut live_hubs = Vec::new();
    let mut by_id: HashMap<String, SessionSummary> = HashMap::new();

    let mut join_set = tokio::task::JoinSet::new();
    for (hub, ide, app_name) in candidates {
        let c = client.clone();
        join_set.spawn(async move {
            let csrf = hub.csrf_token.clone().unwrap_or_default();
            let url = format!(
                "http://127.0.0.1:{}/product.v1.ConversationService/ListConversations",
                hub.http_port
            );
            let resp = c
                .post(&url)
                .timeout(Duration::from_millis(5000))
                .header("Content-Type", "application/json")
                .header("Connect-Protocol-Version", "1")
                .header("x-antigravity-csrf-token", &csrf)
                .json(&serde_json::json!({}))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let data = resp.json::<serde_json::Value>().await.ok()?;
            Some((hub, ide, app_name, csrf, data))
        });
    }

    while let Some(joined) = join_set.join_next().await {
        let Ok(Some((hub, ide, app_name, csrf, data))) = joined else {
            continue;
        };

        let mut hub_workspace = String::new();
        let mut latest_ws_time = String::new();

        if let Some(convs) = data.get("conversations").and_then(|v| v.as_array()) {
            for conv in convs {
                let id = conv.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if id.is_empty() {
                    continue;
                }
                let state = conv.get("state");
                let meta = conv.get("metadata");
                let ann = conv.get("annotations");

                let update_time = state
                    .and_then(|s| s.get("updateTime"))
                    .and_then(|v| v.as_str())
                    .or_else(|| meta.and_then(|m| m.get("createTime")).and_then(|v| v.as_str()))
                    .unwrap_or("")
                    .to_string();
                let proj_id = meta
                    .and_then(|m| m.get("projectId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let resolved_proj = by_conv
                    .get(&id)
                    .or_else(|| by_proj.get(&proj_id))
                    .cloned()
                    .unwrap_or_else(|| extract_project_name(&proj_id));

                if resolved_proj != "Other Chats" && update_time >= latest_ws_time {
                    latest_ws_time = update_time.clone();
                    hub_workspace = resolved_proj.clone();
                }

                let summary = state
                    .and_then(|s| s.get("summary"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = ann
                    .and_then(|a| a.get("title"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| {
                        if summary.is_empty() {
                            "Untitled Session".to_string()
                        } else {
                            summary.chars().take(80).collect()
                        }
                    });
                let run_state = state
                    .and_then(|s| s.get("runState"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("RUN_STATE_IDLE")
                    .to_string();

                let replace = by_id
                    .get(&id)
                    .map(|e| update_time > e.update_time)
                    .unwrap_or(true);
                if replace {
                    by_id.insert(
                        id.clone(),
                        SessionSummary {
                            id,
                            title,
                            summary,
                            run_state,
                            update_time,
                            project_id: proj_id,
                            project_name: resolved_proj,
                            ide: ide.clone(),
                            hub_port: hub.http_port,
                            ls_version: hub.ls_version.clone().unwrap_or_else(|| "unknown".to_string()),
                        },
                    );
                }
            }
        }

        live_hubs.push(HubInfo {
            pid: hub.pid,
            ide,
            app_name,
            http_port: hub.http_port,
            ls_version: hub.ls_version.unwrap_or_else(|| "unknown".to_string()),
            workspace: hub_workspace,
            csrf_token: csrf,
        });
    }

    // Detect Android Studio Antigravity ACP plugin (stdio-only, no HTTP hub port)
    let mut acp_sys = System::new();
    acp_sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing(),
    );
    for (pid, proc_info) in acp_sys.processes() {
        let name = proc_info.name().to_string_lossy().to_lowercase();
        if name.contains("agy_acp_server") {
            live_hubs.push(HubInfo {
                pid: pid.as_u32(),
                ide: "android-studio".to_string(),
                app_name: "Android Studio (ACP Plugin)".to_string(),
                http_port: 0,
                ls_version: "acp".to_string(),
                workspace: "stdio — no web UI".to_string(),
                csrf_token: String::new(),
            });
            break;
        }
    }

    live_hubs.sort_by_key(|h| h.http_port);
    let mut sessions: Vec<SessionSummary> = by_id.into_values().collect();
    sessions.sort_by(|a, b| b.update_time.cmp(&a.update_time));

    DiscoverySnapshot {
        hubs: live_hubs,
        sessions,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_classify_and_format() {
        assert_eq!(classify_ide("Antigravity.exe"), "desktop");
        assert_eq!(format_app_name("Antigravity.exe", "desktop"), "Antigravity");
        assert_eq!(format_app_name("Antigravity IDE.exe", "desktop"), "Antigravity IDE");
        assert_eq!(classify_ide("Code.exe"), "vscode");
        assert_eq!(format_app_name("Code.exe", "vscode"), "Visual Studio Code");
        assert_eq!(classify_ide("studio64.exe"), "android-studio");
        assert_eq!(format_app_name("studio64.exe", "android-studio"), "Android Studio");
    }
}
