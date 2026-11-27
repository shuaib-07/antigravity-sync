use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{Html, IntoResponse, Response};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use crate::server::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AcpConversationSummary {
    project_dir: String,
    project_name: String,
    project_path: String,
    conv_id: String,
    title: String,
    last_mod_ms: u64,
    running: bool,
    step_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AcpStepItem {
    kind: String,
    id: String,
    text: String,
    thought: String,
    tool_name: String,
}

fn studio_conversations_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".android")
        .join("studio")
        .join("agent")
        .join("conversations")
}

fn read_project_path(proj_dir: &Path) -> String {
    let props = proj_dir.join("project.properties");
    let Ok(raw) = fs::read_to_string(props) else {
        return String::new();
    };
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("projectPath=") {
            return rest.replace("\\:", ":").trim().to_string();
        }
    }
    String::new()
}

fn project_display_name(dir_name: &str, project_path: &str) -> String {
    if !project_path.is_empty() {
        if let Some(last) = project_path.split(['/', '\\']).filter(|s| !s.is_empty()).last() {
            return last.to_string();
        }
    }
    dir_name
        .rsplit_once('-')
        .map(|(head, _)| head.to_string())
        .unwrap_or_else(|| dir_name.to_string())
}

fn list_acp_conversations() -> Vec<AcpConversationSummary> {
    let base = studio_conversations_dir();
    let Ok(projects) = fs::read_dir(&base) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for proj_entry in projects.flatten() {
        let proj_path_fs = proj_entry.path();
        if !proj_path_fs.is_dir() {
            continue;
        }
        let proj_dir_name = proj_entry.file_name().to_string_lossy().to_string();
        let ws_path = read_project_path(&proj_path_fs);
        let proj_name = project_display_name(&proj_dir_name, &ws_path);

        let Ok(convs) = fs::read_dir(&proj_path_fs) else {
            continue;
        };
        for conv_entry in convs.flatten() {
            let conv_path = conv_entry.path();
            if !conv_path.is_dir() {
                continue;
            }
            let meta_file = conv_path.join("metadata.json");
            let Ok(meta_raw) = fs::read_to_string(&meta_file) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<serde_json::Value>(&meta_raw) else {
                continue;
            };
            let conv_id = conv_entry.file_name().to_string_lossy().to_string();
            let title = meta
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Untitled Conversation")
                .to_string();
            let last_mod_ms = meta
                .get("lastModificationTime")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let step_count = meta
                .get("trajectoryNextId")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as usize;
            let in_prog = fs::read_to_string(conv_path.join("in_progress_steps.json"))
                .map(|s| s.trim().len() > 2)
                .unwrap_or(false);

            out.push(AcpConversationSummary {
                project_dir: proj_dir_name.clone(),
                project_name: proj_name.clone(),
                project_path: ws_path.clone(),
                conv_id,
                title,
                last_mod_ms,
                running: in_prog,
                step_count,
            });
        }
    }

    out.sort_by(|a, b| b.last_mod_ms.cmp(&a.last_mod_ms));
    out
}

fn is_safe_segment(s: &str) -> bool {
    !s.is_empty() && !s.contains("..") && !s.contains('/') && !s.contains('\\')
}

fn parse_step_value(val: &serde_json::Value) -> Option<AcpStepItem> {
    let kind = val.get("type").and_then(|v| v.as_str())?;
    let id = val
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    match kind {
        "UserQueryStep" => {
            let text = val
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if text.trim().is_empty() {
                return None;
            }
            Some(AcpStepItem {
                kind: "user".to_string(),
                id,
                text,
                thought: String::new(),
                tool_name: String::new(),
            })
        }
        "ModelResponseStep" => {
            let text = val
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let thought = val
                .get("thought")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if text.trim().is_empty() && thought.trim().is_empty() {
                return None;
            }
            Some(AcpStepItem {
                kind: "model".to_string(),
                id,
                text,
                thought,
                tool_name: String::new(),
            })
        }
        "ToolCallStep" => {
            let tool_name = val
                .get("toolName")
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            Some(AcpStepItem {
                kind: "tool".to_string(),
                id,
                text: String::new(),
                thought: String::new(),
                tool_name,
            })
        }
        _ => None,
    }
}

fn read_acp_conversation(proj_dir: &str, conv_id: &str) -> (Vec<AcpStepItem>, bool) {
    if !is_safe_segment(proj_dir) || !is_safe_segment(conv_id) {
        return (Vec::new(), false);
    }
    let conv_path = studio_conversations_dir().join(proj_dir).join(conv_id);
    let steps_file = conv_path.join("steps.jsonl");
    let mut items = Vec::new();

    if let Ok(f) = fs::File::open(&steps_file) {
        let reader = BufReader::new(f);
        for line in reader.lines().map_while(Result::ok) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if let Some(item) = parse_step_value(&val) {
                    items.push(item);
                }
            }
        }
    }

    let mut running = false;
    if let Ok(raw) = fs::read_to_string(conv_path.join("in_progress_steps.json")) {
        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw) {
            running = !arr.is_empty();
            for val in &arr {
                if let Some(item) = parse_step_value(val) {
                    items.push(item);
                }
            }
        }
    }

    if items.len() > 200 {
        items = items.split_off(items.len() - 200);
    }
    (items, running)
}

fn query_param(query: &str, key: &str) -> String {
    for part in query.split('&') {
        if let Some((k, v)) = part.split_once('=') {
            if k == key {
                return urlencoding::decode(v)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| v.to_string());
            }
        }
    }
    String::new()
}

pub async fn handle_acp_ui(
    _state: AppState,
    uri: Uri,
    _headers: HeaderMap,
    forward_path: &str,
    prefix_base: &str,
) -> Response {
    let query = uri.query().unwrap_or("");
    if forward_path == "/api/list" {
        let convs = list_acp_conversations();
        return (
            StatusCode::OK,
            [("Access-Control-Allow-Origin", "*")],
            axum::Json(serde_json::json!({ "ok": true, "conversations": convs })),
        )
            .into_response();
    }

    if forward_path == "/api/conv" {
        let proj = query_param(query, "proj");
        let id = query_param(query, "id");
        let (items, running) = read_acp_conversation(&proj, &id);
        return (
            StatusCode::OK,
            [("Access-Control-Allow-Origin", "*")],
            axum::Json(serde_json::json!({ "ok": true, "running": running, "items": items })),
        )
            .into_response();
    }

    let is_light = query_param(query, "hostTheme") == "light";
    let html = build_acp_html(prefix_base, is_light);
    (
        StatusCode::OK,
        [("Access-Control-Allow-Origin", "*")],
        Html(html),
    )
        .into_response()
}

fn build_acp_html(prefix_base: &str, is_light: bool) -> String {
    let theme_class = if is_light { "light" } else { "dark" };
    format!(
        r#"<!doctype html>
<html lang="en" class="{theme_class}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>Android Studio (ACP)</title>
<style>
:root{{--bg:#09090b;--card:#141418;--surface:#18181b;--border:rgba(255,255,255,.1);--fg:#fafafa;--muted:#a1a1aa;--code:#111115;--accent:#22c55e;--accent-bg:rgba(34,197,94,.12)}}
html.light{{--bg:#ffffff;--card:#f4f4f5;--surface:#f4f4f5;--border:rgba(0,0,0,.1);--fg:#09090b;--muted:#71717a;--code:#e4e4e7;--accent:#16a34a;--accent-bg:rgba(22,163,74,.1)}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--fg);font-family:"Google Sans",system-ui,-apple-system,sans-serif;height:100vh;display:flex;flex-direction:column;overflow:hidden}}
#hdr{{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border);background:var(--bg);flex-shrink:0}}
#hdr-left{{display:flex;align-items:center;gap:10px;min-width:0;flex:1}}
#menu-btn{{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--fg);cursor:pointer;flex-shrink:0}}
#conv-title{{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
#conv-sub{{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
#status{{font-size:11px;font-weight:500;color:var(--muted);padding:3px 9px;border-radius:999px;border:1px solid var(--border);flex-shrink:0;display:inline-flex;align-items:center;gap:5px}}
#status.run{{color:var(--accent);border-color:var(--accent);background:var(--accent-bg)}}
#drawer{{position:fixed;inset:0;z-index:50;display:none;background:rgba(0,0,0,.55);backdrop-filter:blur(3px)}}
#drawer.open{{display:flex}}
#drawer-panel{{width:84%;max-width:340px;height:100%;background:var(--bg);border-right:1px solid var(--border);display:flex;flex-direction:column;overflow:hidden}}
#drawer-hdr{{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--border);font-size:13px;font-weight:600}}
#drawer-list{{flex:1;overflow-y:auto;padding:8px}}
.proj-hdr{{font-size:11.5px;font-weight:600;color:var(--muted);padding:10px 10px 4px;display:flex;align-items:center;gap:6px}}
.conv-row{{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 10px;border-radius:10px;cursor:pointer;font-size:13px;color:var(--fg)}}
.conv-row:hover,.conv-row.active{{background:var(--surface)}}
.dot{{width:7px;height:7px;border-radius:50%;background:var(--accent);flex-shrink:0}}
#chat{{flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:14px}}
.msg-user{{align-self:flex-end;max-width:88%;padding:10px 14px;border-radius:16px;background:var(--surface);border:1px solid var(--border);font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}}
.msg-model{{align-self:stretch;font-size:14px;line-height:1.6;color:var(--fg);word-break:break-word}}
.msg-model h1,.msg-model h2,.msg-model h3,.msg-model h4{{margin:12px 0 6px;font-weight:600;line-height:1.3}}
.msg-model h3{{font-size:15px}}.msg-model h4{{font-size:14px}}
.msg-model p{{margin:6px 0}}
.msg-model ul,.msg-model ol{{margin:6px 0;padding-left:20px}}
.msg-model li{{margin:3px 0}}
.msg-model hr{{border:none;border-top:1px solid var(--border);margin:12px 0}}
.msg-model code{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:var(--code);padding:1px 5px;border-radius:5px;border:1px solid var(--border)}}
.msg-model pre{{background:var(--code);border:1px solid var(--border);border-radius:10px;padding:10px 12px;overflow-x:auto;margin:8px 0}}
.msg-model pre code{{background:none;border:none;padding:0;font-size:12px;line-height:1.45}}
.msg-model a{{color:#60a5fa;text-decoration:none}}
details.tool-group,details.thought{{font-size:12px;color:var(--muted);background:var(--card);border:1px solid var(--border);border-radius:10px;padding:7px 11px}}
details.thought{{margin-bottom:8px}}
details summary{{cursor:pointer;font-weight:500;user-select:none}}
.tool-items{{margin-top:6px;display:flex;flex-wrap:wrap;gap:5px}}
.tool-tag{{font-family:ui-monospace,monospace;font-size:11px;padding:2px 7px;border-radius:6px;background:var(--surface);border:1px solid var(--border)}}
#composer-wrap{{padding:10px 14px 12px;border-top:1px solid var(--border);background:var(--bg);flex-shrink:0}}
#composer-box{{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-radius:16px;background:var(--surface);border:1px solid var(--border);font-size:12.5px;color:var(--muted)}}
</style>
</head>
<body>
<div id="hdr">
  <div id="hdr-left">
    <button id="menu-btn" type="button" title="Conversations">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
    </button>
    <div style="min-width:0">
      <div id="conv-title">Android Studio (ACP)</div>
      <div id="conv-sub">Loading...</div>
    </div>
  </div>
  <span id="status">Idle</span>
</div>
<div id="drawer">
  <div id="drawer-panel">
    <div id="drawer-hdr">
      <span>Android Studio Chats</span>
      <button id="drawer-close" type="button" style="background:none;border:none;color:var(--muted);font-size:18px;cursor:pointer">✕</button>
    </div>
    <div id="drawer-list"></div>
  </div>
  <div id="drawer-backdrop" style="flex:1"></div>
</div>
<div id="chat"></div>
<div id="composer-wrap">
  <div id="composer-box">
    <span>Android Studio ACP · Live mirror (auto-syncs every 2s)</span>
    <span style="font-size:11px;opacity:.75">Read-only</span>
  </div>
</div>
<script>
(function(){{
  var P = {prefix_json};
  var chat = document.getElementById('chat');
  var statusEl = document.getElementById('status');
  var titleEl = document.getElementById('conv-title');
  var subEl = document.getElementById('conv-sub');
  var drawer = document.getElementById('drawer');
  var drawerList = document.getElementById('drawer-list');
  var convs = [];
  var curKey = '';
  var lastRenderKey = '';

  function esc(s){{return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}}

  function inlineMd(s){{
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  }}

  function renderMd(raw){{
    var lines = String(raw||'').replace(/\r\n/g,'\n').split('\n');
    var out = [], inCode = false, codeBuf = [], inUl = false;
    function closeUl(){{ if (inUl){{ out.push('</ul>'); inUl = false; }} }}
    for (var i = 0; i < lines.length; i++) {{
      var l = lines[i];
      if (l.trim().indexOf('```') === 0) {{
        closeUl();
        if (!inCode) {{ inCode = true; codeBuf = []; }}
        else {{ out.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>'); inCode = false; }}
        continue;
      }}
      if (inCode) {{ codeBuf.push(l); continue; }}
      var t = l.trim();
      if (!t) {{ closeUl(); continue; }}
      if (t === '---' || t === '***') {{ closeUl(); out.push('<hr>'); continue; }}
      var hm = t.match(/^(#{{1,4}})\s+(.+)$/);
      if (hm) {{ closeUl(); var lvl = hm[1].length; out.push('<h' + lvl + '>' + inlineMd(hm[2]) + '</h' + lvl + '>'); continue; }}
      var lm = t.match(/^[-*]\s+(.+)$/);
      if (lm) {{ if (!inUl){{ out.push('<ul>'); inUl = true; }} out.push('<li>' + inlineMd(lm[1]) + '</li>'); continue; }}
      closeUl();
      out.push('<p>' + inlineMd(t) + '</p>');
    }}
    closeUl();
    if (inCode) out.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>');
    return out.join('');
  }}

  function renderDrawer(){{
    var byProj = {{}}, order = [];
    for (var i = 0; i < convs.length; i++) {{
      var c = convs[i];
      if (!byProj[c.projectName]) {{ byProj[c.projectName] = []; order.push(c.projectName); }}
      byProj[c.projectName].push(c);
    }}
    var html = '';
    for (var p = 0; p < order.length; p++) {{
      var pn = order[p];
      html += '<div class="proj-hdr"><span>📁</span><span>' + esc(pn) + '</span></div>';
      var list = byProj[pn];
      for (var j = 0; j < list.length; j++) {{
        var item = list[j];
        var k = item.projectDir + '|' + item.convId;
        html += '<div class="conv-row' + (k === curKey ? ' active' : '') + '" data-key="' + esc(k) + '">' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(item.title) + '</span>' +
          (item.running ? '<span class="dot"></span>' : '') +
          '</div>';
      }}
    }}
    drawerList.innerHTML = html || '<div style="padding:16px;color:var(--muted);font-size:13px">No Android Studio conversations found.</div>';
    var rows = drawerList.querySelectorAll('.conv-row');
    for (var r = 0; r < rows.length; r++) {{
      rows[r].onclick = function(){{
        curKey = this.getAttribute('data-key');
        lastRenderKey = '';
        drawer.className = '';
        updateHeader();
        loadConv();
      }};
    }}
  }}

  function updateHeader(){{
    for (var i = 0; i < convs.length; i++) {{
      var k = convs[i].projectDir + '|' + convs[i].convId;
      if (k === curKey) {{
        titleEl.textContent = convs[i].title;
        subEl.textContent = convs[i].projectName + ' · Android Studio ACP';
        return;
      }}
    }}
  }}

  function loadList(){{
    fetch(P + '/api/list').then(function(r){{return r.json();}}).then(function(d){{
      convs = d.conversations || [];
      if (!convs.length) {{
        subEl.textContent = 'No conversations found';
        chat.innerHTML = '<div style="color:var(--muted);text-align:center;margin-top:40px">Start an Antigravity chat in Android Studio to view it live here.</div>';
        return;
      }}
      if (!curKey || !convs.some(function(c){{return (c.projectDir + '|' + c.convId) === curKey;}})) {{
        curKey = convs[0].projectDir + '|' + convs[0].convId;
      }}
      updateHeader();
      renderDrawer();
      loadConv();
    }}).catch(function(){{}});
  }}

  function loadConv(){{
    if (!curKey || curKey.indexOf('|') < 0) return;
    var parts = curKey.split('|');
    fetch(P + '/api/conv?proj=' + encodeURIComponent(parts[0]) + '&id=' + encodeURIComponent(parts[1]))
      .then(function(r){{return r.json();}})
      .then(function(d){{
        statusEl.textContent = d.running ? '● Running' : 'Idle';
        statusEl.className = d.running ? 'run' : '';
        var items = d.items || [];
        var rk = curKey + ':' + items.length + ':' + (items.length ? items[items.length-1].id : '') + ':' + d.running;
        if (rk === lastRenderKey) return;
        var nearBottom = (chat.scrollHeight - chat.scrollTop - chat.clientHeight) < 100;
        lastRenderKey = rk;
        var html = '';
        var toolBatch = [];
        function flushTools(){{
          if (!toolBatch.length) return;
          var tags = '';
          var tail = toolBatch.slice(-12);
          for (var t = 0; t < tail.length; t++) tags += '<span class="tool-tag">' + esc(tail[t]) + '</span>';
          html += '<details class="tool-group"><summary>Used ' + toolBatch.length + ' tool' + (toolBatch.length === 1 ? '' : 's') + '</summary><div class="tool-items">' + tags + '</div></details>';
          toolBatch = [];
        }}
        for (var i = 0; i < items.length; i++) {{
          var it = items[i];
          if (it.kind === 'tool') {{ toolBatch.push(it.toolName || 'tool'); continue; }}
          flushTools();
          if (it.kind === 'user') {{
            html += '<div class="msg-user">' + esc(it.text) + '</div>';
          }} else if (it.kind === 'model') {{
            var th = it.thought ? ('<details class="thought"><summary>Thought</summary><div style="margin-top:6px">' + renderMd(it.thought) + '</div></details>') : '';
            html += '<div class="msg-model">' + th + renderMd(it.text) + '</div>';
          }}
        }}
        flushTools();
        chat.innerHTML = html || '<div style="color:var(--muted);text-align:center;margin-top:40px">No messages yet.</div>';
        if (nearBottom || items.length) chat.scrollTop = chat.scrollHeight;
      }}).catch(function(){{}});
  }}

  document.getElementById('menu-btn').onclick = function(){{ renderDrawer(); drawer.className = 'open'; }};
  document.getElementById('drawer-close').onclick = function(){{ drawer.className = ''; }};
  document.getElementById('drawer-backdrop').onclick = function(){{ drawer.className = ''; }};
  loadList();
  setInterval(loadConv, 2000);
  setInterval(loadList, 8000);
}})();
</script>
</body>
</html>"#,
        theme_class = theme_class,
        prefix_json = serde_json::to_string(prefix_base).unwrap_or_else(|_| "\"\"".to_string()),
    )
}
