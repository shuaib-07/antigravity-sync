use axum::body::Body;
use axum::extract::ws::{Message as AxumMsg, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::{SinkExt, StreamExt};
use std::io::Write;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as TungMsg;

use crate::discovery::HubInfo;
use crate::server::AppState;

fn parse_ls_proxy_path(raw_path: &str, query: Option<&str>) -> (Option<u16>, String, String, String) {
    let rest = raw_path.strip_prefix("/ls-proxy/").unwrap_or("");
    let segs: Vec<&str> = rest.split('/').collect();

    let mut req_port: Option<u16> = None;
    let mut tok = String::new();
    let mut forward_path = "/".to_string();
    let mut prefix_base = "/ls-proxy".to_string();

    if segs.len() >= 3 && segs[0].parse::<u16>().is_ok() && segs[1] == "t" {
        req_port = segs[0].parse::<u16>().ok();
        tok = urlencoding::decode(segs[2])
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| segs[2].to_string());
        let tail = segs[3..].join("/");
        forward_path = if tail.is_empty() { "/".to_string() } else { format!("/{}", tail) };
        prefix_base = format!("/ls-proxy/{}/t/{}", segs[0], segs[2]);
    } else if segs.len() >= 2 && segs[0] == "t" {
        tok = urlencoding::decode(segs[1])
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| segs[1].to_string());
        let tail = segs[2..].join("/");
        forward_path = if tail.is_empty() { "/".to_string() } else { format!("/{}", tail) };
        prefix_base = format!("/ls-proxy/t/{}", segs[1]);
    } else if !segs.is_empty() && segs[0].parse::<u16>().is_ok() {
        req_port = segs[0].parse::<u16>().ok();
        let tail = segs[1..].join("/");
        forward_path = if tail.is_empty() { "/".to_string() } else { format!("/{}", tail) };
        prefix_base = format!("/ls-proxy/{}", segs[0]);
    }

    if tok.is_empty() {
        if let Some(q) = query {
            for pair in q.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if k == "token" || k == "csrf_token" {
                        tok = urlencoding::decode(v).map(|s| s.into_owned()).unwrap_or_else(|_| v.to_string());
                        break;
                    }
                }
            }
        }
    }

    (req_port, tok, forward_path, prefix_base)
}

fn build_head_shim(prefix_base: &str, tok: &str, csrf: &str) -> String {
    let tok_json = serde_json::to_string(tok).unwrap_or_else(|_| "\"\"".to_string());
    let csrf_json = serde_json::to_string(csrf).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"<base href="{prefix}/"><script>(function(){{var P="{prefix}";var T={tok};var C={csrf};try{{window.history.replaceState(window.history.state,'','/'+(location.search||'')+(location.hash||''));}}catch(_){{}}function rw(u){{try{{if(!u)return u;var s=String(u);if(s.indexOf('data:')===0||s.indexOf('blob:')===0)return u;var p=s;if(s.indexOf('http://')===0||s.indexOf('https://')===0||s.indexOf('ws://')===0||s.indexOf('wss://')===0){{var pu=new URL(s);if(pu.host!==location.host&&pu.hostname!=='127.0.0.1'&&pu.hostname!=='localhost')return u;p=pu.pathname+pu.search;}}else if(s.charAt(0)!=='/'){{p='/'+s;}}if(p.indexOf('/ls-proxy/')===0)return u;return P+p;}}catch(_){{}}return u;}}var origF=window.fetch;if(origF){{window.fetch=function(r,i){{var self=this,args=arguments;try{{var isReq=typeof r!=='string'&&r&&typeof r==='object'&&'url'in r;var u=isReq?r.url:String(r||'');var nu=rw(u);if(nu!==u){{var o=Object.assign({{}},i||{{}});var h=new Headers(o.headers||(isReq?r.headers:undefined)||{{}});h.set('Authorization','Bearer '+T);h.set('x-codeium-csrf-token',C);h.set('x-antigravity-csrf-token',C);o.headers=h;if(isReq){{o.method=o.method||r.method;o.signal=o.signal||r.signal;o.credentials=o.credentials||r.credentials;if(o.method!=='GET'&&o.method!=='HEAD'&&o.body===undefined){{return r.arrayBuffer().then(function(b){{o.body=b;return origF.call(self,nu,o);}});}}}}return origF.call(self,nu,o);}}}}catch(_){{}}return origF.apply(self,args);}};}}var origX=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){{var a=Array.prototype.slice.call(arguments);a[1]=rw(u);return origX.apply(this,a);}};var origWS=window.WebSocket;if(origWS){{window.WebSocket=function(u,pr){{var nu=rw(u);if(nu.indexOf('/')===0){{nu=(location.protocol==='https:'?'wss://':'ws://')+location.host+nu;}}return pr!==undefined?new origWS(nu,pr):new origWS(nu);}};window.WebSocket.prototype=origWS.prototype;window.WebSocket.CONNECTING=origWS.CONNECTING;window.WebSocket.OPEN=origWS.OPEN;window.WebSocket.CLOSING=origWS.CLOSING;window.WebSocket.CLOSED=origWS.CLOSED;}}var imgDesc=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');if(imgDesc&&imgDesc.set){{Object.defineProperty(HTMLImageElement.prototype,'src',{{get:imgDesc.get,set:function(v){{return imgDesc.set.call(this,rw(v));}},configurable:true}});}}var origSetAttr=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){{if(this.tagName==='IMG'&&String(n).toLowerCase()==='src'){{v=rw(v);}}return origSetAttr.call(this,n,v);}};window.addEventListener('message',function(ev){{var d=ev&&ev.data;if(!d||!d.__agPasteImage||!d.base64)return;try{{var bin=atob(d.base64);var bytes=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);var f=new File([bytes],d.filename||'pasted_image.png',{{type:d.mimeType||'image/png',lastModified:Date.now()}});var dt=new DataTransfer();dt.items.add(f);var t=document.activeElement;if(!t||!(t.tagName==='TEXTAREA'||t.isContentEditable||(t.getAttribute&&t.getAttribute('role')==='textbox'))){{t=document.querySelector('[contenteditable="true"],textarea,[role="textbox"]')||document.body;}}if(t&&t.focus)try{{t.focus();}}catch(_){{}}var pe=typeof ClipboardEvent==='function'?new ClipboardEvent('paste',{{bubbles:true,cancelable:true,clipboardData:dt}}):new Event('paste',{{bubbles:true,cancelable:true}});try{{if(!pe.clipboardData||!pe.clipboardData.files||!pe.clipboardData.files.length)Object.defineProperty(pe,'clipboardData',{{configurable:true,get:function(){{return dt;}}}});}}catch(_){{}}if(!t.dispatchEvent(pe)||pe.defaultPrevented)return;var fi=document.querySelector('input[type="file"]');if(fi){{fi.files=dt.files;fi.dispatchEvent(new Event('change',{{bubbles:true}}));}}}}catch(_){{}}}});function _isComp(el){{return !!(el&&(el.tagName==='TEXTAREA'||el.isContentEditable||(el.getAttribute&&el.getAttribute('role')==='textbox')||(el.closest&&el.closest('[contenteditable="true"],textarea,[role="textbox"]'))));}}document.addEventListener('focusin',function(e){{try{{window.parent.postMessage({{__agyComposerFocus:_isComp(e.target)}},'*');}}catch(_){{}}}},true);document.addEventListener('focusout',function(){{setTimeout(function(){{try{{window.parent.postMessage({{__agyComposerFocus:_isComp(document.activeElement)}},'*');}}catch(_){{}}}},100);}},true);}})();</script>"#,
        prefix = prefix_base,
        tok = tok_json,
        csrf = csrf_json
    )
}

fn find_hub(hubs: &[HubInfo], req_port: Option<u16>) -> Option<HubInfo> {
    if let Some(p) = req_port {
        if let Some(h) = hubs.iter().find(|h| h.http_port == p) {
            return Some(h.clone());
        }
    }
    hubs.iter().find(|h| h.http_port > 0).cloned()
}

pub async fn handle_ls_proxy(
    state: AppState,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    ws: Option<WebSocketUpgrade>,
    body: axum::body::Bytes,
) -> Response {
    let raw_path = uri.path();
    let (req_port, mut tok, forward_path, prefix_base) = parse_ls_proxy_path(raw_path, uri.query());

    if tok.is_empty() {
        if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
            if let Some(b) = auth.strip_prefix("Bearer ") {
                tok = b.trim().to_string();
            }
        }
    }

    let valid = state
        .pairing
        .lock()
        .map(|p| p.verify_token(&tok))
        .unwrap_or(false);
    if !valid {
        return (
            StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({"ok":false,"error":"Unauthorized"})),
        )
            .into_response();
    }

    if req_port == Some(0) {
        return crate::acp_ui::handle_acp_ui(state, uri, headers, &forward_path, &prefix_base).await;
    }

    let hub = {
        let snap = state.snapshot.read().await;
        find_hub(&snap.hubs, req_port)
    };
    let Some(hub) = hub else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({"ok":false,"error":"No live Antigravity hub found"})),
        )
            .into_response();
    };

    if hub.http_port == 0 {
        return crate::acp_ui::handle_acp_ui(state, uri, headers, &forward_path, &prefix_base).await;
    }

    let target_path = match uri.query() {
        Some(q) if !q.is_empty() => format!("{}?{}", forward_path, q),
        _ => forward_path.clone(),
    };

    if let Some(ws_upgrade) = ws {
        let ws_url = format!("ws://127.0.0.1:{}{}", hub.http_port, target_path);
        let csrf = hub.csrf_token.clone();
        return ws_upgrade.on_upgrade(move |client_ws| proxy_ws(client_ws, ws_url, csrf));
    }

    let is_static = method == Method::GET
        && [".js", ".css", ".woff", ".woff2", ".svg", ".png", ".wasm"]
            .iter()
            .any(|ext| forward_path.to_lowercase().ends_with(ext));
    let accepts_gzip = headers
        .get("accept-encoding")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.contains("gzip"))
        .unwrap_or(false);
    let cache_key = if is_static {
        format!("{}:{}", hub.http_port, forward_path)
    } else {
        String::new()
    };

    if !cache_key.is_empty() && accepts_gzip {
        if let Some((ct, gz)) = state.gzip_cache.read().await.get(&cache_key).cloned() {
            return Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", ct)
                .header("Content-Encoding", "gzip")
                .header("Cache-Control", "public, max-age=86400")
                .header("Access-Control-Allow-Origin", "*")
                .body(Body::from(gz))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    }

    let target_url = format!("http://127.0.0.1:{}{}", hub.http_port, target_path);
    let mut req_builder = state.http_client.request(method.clone(), &target_url);

    for (k, v) in headers.iter() {
        let name = k.as_str().to_lowercase();
        if matches!(
            name.as_str(),
            "host" | "authorization" | "origin" | "referer" | "accept-encoding" | "content-length"
        ) {
            continue;
        }
        req_builder = req_builder.header(k, v);
    }
    req_builder = req_builder
        .header("accept-encoding", "identity")
        .header("x-codeium-csrf-token", &hub.csrf_token)
        .header("x-antigravity-csrf-token", &hub.csrf_token);

    if !body.is_empty() {
        req_builder = req_builder.body(body);
    }

    let Ok(up_res) = req_builder.send().await else {
        return (
            StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({"ok":false,"error":"Upstream connection failed"})),
        )
            .into_response();
    };

    let status = up_res.status();
    let up_headers = up_res.headers().clone();
    let ct = up_headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if ct.contains("text/html") {
        let Ok(raw_text) = up_res.text().await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let csrf_json = serde_json::to_string(&hub.csrf_token).unwrap_or_else(|_| "\"\"".to_string());
        let mut html = raw_text.replace("\"csrfToken\":\"\"", &format!("\"csrfToken\":{}", csrf_json));
        let shim = build_head_shim(&prefix_base, &tok, &hub.csrf_token);
        html = html.replacen("<head>", &format!("<head>{}", shim), 1);
        html = html
            .replace("href=\"/", &format!("href=\"{}/", prefix_base))
            .replace("src=\"/", &format!("src=\"{}/", prefix_base));

        return Response::builder()
            .status(status)
            .header("Content-Type", ct)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from(html))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    if !cache_key.is_empty() && accepts_gzip && status == StatusCode::OK {
        let Ok(raw_bytes) = up_res.bytes().await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        if enc.write_all(&raw_bytes).is_ok() {
            if let Ok(gz) = enc.finish() {
                let ctype = if ct.is_empty() {
                    "application/octet-stream".to_string()
                } else {
                    ct.clone()
                };
                state
                    .gzip_cache
                    .write()
                    .await
                    .insert(cache_key, (ctype.clone(), gz.clone()));
                return Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Type", ctype)
                    .header("Content-Encoding", "gzip")
                    .header("Cache-Control", "public, max-age=86400")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Body::from(gz))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", ct)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from(raw_bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let mut builder = Response::builder().status(status);
    for (k, v) in up_headers.iter() {
        let name = k.as_str().to_lowercase();
        if matches!(
            name.as_str(),
            "x-frame-options" | "content-security-policy" | "transfer-encoding" | "connection"
        ) {
            continue;
        }
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_str().as_bytes()),
            HeaderValue::from_bytes(v.as_bytes()),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    builder = builder.header("Access-Control-Allow-Origin", "*");

    let stream = up_res.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn proxy_ws(client_ws: WebSocket, ws_url: String, csrf: String) {
    let Ok(mut req) = ws_url.into_client_request() else {
        return;
    };
    if let Ok(hv) = HeaderValue::from_str(&csrf) {
        req.headers_mut().insert("x-codeium-csrf-token", hv.clone());
        req.headers_mut().insert("x-antigravity-csrf-token", hv);
    }

    let Ok((up_ws, _)) = tokio_tungstenite::connect_async(req).await else {
        return;
    };

    let (mut c_tx, mut c_rx) = client_ws.split();
    let (mut u_tx, mut u_rx) = up_ws.split();

    let c_to_u = async {
        while let Some(Ok(msg)) = c_rx.next().await {
            let tmsg = match msg {
                AxumMsg::Text(t) => TungMsg::Text(t.to_string().into()),
                AxumMsg::Binary(b) => TungMsg::Binary(b),
                AxumMsg::Ping(p) => TungMsg::Ping(p),
                AxumMsg::Pong(p) => TungMsg::Pong(p),
                AxumMsg::Close(_) => {
                    let _ = u_tx.close().await;
                    break;
                }
            };
            if u_tx.send(tmsg).await.is_err() {
                break;
            }
        }
    };

    let u_to_c = async {
        while let Some(Ok(msg)) = u_rx.next().await {
            let amsg = match msg {
                TungMsg::Text(t) => AxumMsg::Text(t.to_string().into()),
                TungMsg::Binary(b) => AxumMsg::Binary(b),
                TungMsg::Ping(p) => AxumMsg::Ping(p),
                TungMsg::Pong(p) => AxumMsg::Pong(p),
                TungMsg::Close(_) => {
                    let _ = c_tx.close().await;
                    break;
                }
                _ => continue,
            };
            if c_tx.send(amsg).await.is_err() {
                break;
            }
        }
    };

    tokio::select! {
        _ = c_to_u => {},
        _ = u_to_c => {},
    }
}
