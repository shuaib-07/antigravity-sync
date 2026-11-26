import http from 'node:http';
import zlib from 'node:zlib';
import { getAntigravityDir, listAllSessions, callConversationService } from './discovery.mjs';
import { readTranscriptDelta } from './transcript.mjs';
import { PairingManager } from './pairing.mjs';
import { acceptWebSocketUpgrade } from './ws.mjs';
import { RelayUplink } from './relay-client.mjs';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

/**
 * Starts the Desktop Companion HTTP + WebSocket sync server.
 */
export async function createCompanionServer(options = {}) {
  const antigravityDir = options.antigravityDir || getAntigravityDir();
  const customPollMs = options.pollIntervalMs;
  const pairing = new PairingManager(antigravityDir);
  await pairing.load();

  const clients = new Set();
  const sessionStates = new Map();
  const transcriptOffsets = new Map();
  const staticGzipCache = new Map();
  let lastSnapshot = { hubs: [], sessions: [] };
  let relayUplink = null;
  let polling = false;
  let stopped = false;
  let pollTimer = null;

  function broadcast(event) {
    for (const client of clients) {
      client.sendJson(event);
    }
    if (relayUplink) {
      relayUplink.send(event);
    }
  }

  async function pollOnce() {
    if (polling) return;
    polling = true;
    try {
      const snapshot = await listAllSessions(antigravityDir);
      lastSnapshot = snapshot;

      for (const session of snapshot.sessions) {
        const prev = sessionStates.get(session.id);
        if (!prev) {
          sessionStates.set(session.id, session.runState);
        } else if (prev !== session.runState) {
          sessionStates.set(session.id, session.runState);
          const transition =
            prev === 'RUN_STATE_RUNNING' && session.runState === 'RUN_STATE_IDLE'
              ? 'completed'
              : session.runState === 'RUN_STATE_RUNNING'
                ? 'started'
                : 'changed';

          broadcast({
            type: 'session_state',
            transition,
            session,
            timestamp: new Date().toISOString(),
          });
        }

        // Stream transcript deltas only when a client is connected or a session is running
        if (clients.size > 0 && (session.runState === 'RUN_STATE_RUNNING' || transcriptOffsets.has(session.id))) {
          const offset = transcriptOffsets.get(session.id) ?? 0;
          const { entries, nextOffset } = await readTranscriptDelta(session.id, offset, antigravityDir);
          transcriptOffsets.set(session.id, nextOffset);
          if (entries.length > 0) {
            broadcast({
              type: 'transcript_delta',
              conversationId: session.id,
              ide: session.ide,
              entries,
            });
          }
        }
      }

      if (clients.size > 0 || relayUplink) {
        broadcast({
          type: 'sessions_snapshot',
          hostId: pairing.state.hostId,
          hostname: pairing.state.hostname,
          hubs: snapshot.hubs.map((h) => ({
            pid: h.pid,
            ide: h.ide,
            appName: h.appName || '',
            httpPort: h.httpPort,
            lsVersion: h.lsVersion,
            workspace: h.workspace || '',
          })),
          sessions: snapshot.sessions,
        });
      }
    } catch {
      // Keep polling even if a transient read fails
    } finally {
      polling = false;
    }
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers':
          'Content-Type, Authorization, Connect-Protocol-Version, Connect-Timeout-Ms, x-codeium-csrf-token, x-antigravity-csrf-token',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname.startsWith('/ls-proxy/')) {
      const rest = url.pathname.slice('/ls-proxy/'.length);
      const pathTokMatch = rest.match(/^(?:(\d+)\/)?t\/([^/]+)(\/.*)?$/);
      const authHeader = req.headers.authorization || '';
      const qToken = url.searchParams.get('token') || url.searchParams.get('csrf_token') || '';
      const cookieHeader = req.headers.cookie || '';
      const cookieMatch = cookieHeader.match(/(?:^|;\s*)agy_sync_token=([^;]+)/);
      const cToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
      const pToken = pathTokMatch ? decodeURIComponent(pathTokMatch[2]) : '';
      const tok = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : (pToken || qToken || cToken);
      if (!pairing.verifyToken(tok)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      if (!lastSnapshot.hubs.length) {
        await pollOnce();
      }
      let hub = lastSnapshot.hubs[0];
      let forwardPath = '/' + rest;
      let prefixBase = '/ls-proxy';

      if (pathTokMatch) {
        const reqPort = pathTokMatch[1] ? Number(pathTokMatch[1]) : 0;
        if (reqPort) {
          const matched = lastSnapshot.hubs.find((h) => h.httpPort === reqPort);
          if (matched) hub = matched;
          prefixBase = `/ls-proxy/${reqPort}/t/${encodeURIComponent(tok)}`;
        } else {
          prefixBase = `/ls-proxy/t/${encodeURIComponent(tok)}`;
        }
        forwardPath = pathTokMatch[3] || '/';
      } else {
        const portMatch = rest.match(/^(\d+)(\/.*)?$/);
        if (portMatch) {
          const reqPort = Number(portMatch[1]);
          const matched = lastSnapshot.hubs.find((h) => h.httpPort === reqPort);
          if (matched) hub = matched;
          forwardPath = portMatch[2] || '/';
          prefixBase = `/ls-proxy/${reqPort}`;
        }
      }
      if (!hub) {
        sendJson(res, 503, { ok: false, error: 'No live Antigravity Language Server hub found' });
        return;
      }

      const forwardHeaders = { ...req.headers };
      delete forwardHeaders.host;
      delete forwardHeaders.authorization;
      delete forwardHeaders.origin;
      delete forwardHeaders.referer;
      forwardHeaders['accept-encoding'] = 'identity';
      forwardHeaders['x-codeium-csrf-token'] = hub.csrfToken;
      forwardHeaders['x-antigravity-csrf-token'] = hub.csrfToken;

      const qs = url.searchParams.toString();
      const targetPath = qs ? `${forwardPath}?${qs}` : forwardPath;
      const isStaticAsset = req.method === 'GET' && /\.(js|css|woff2?|svg|png|wasm)$/i.test(forwardPath);
      const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
      const cacheKey = isStaticAsset ? `${hub.httpPort}:${forwardPath}` : '';
      if (cacheKey && acceptsGzip && staticGzipCache.has(cacheKey)) {
        const cached = staticGzipCache.get(cacheKey);
        res.writeHead(200, {
          'Content-Type': cached.contentType,
          'Content-Encoding': 'gzip',
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(cached.gz);
        return;
      }

      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: hub.httpPort,
          path: targetPath,
          method: req.method,
          headers: forwardHeaders,
        },
        (proxyRes) => {
          res.socket?.setNoDelay(true);
          const respHeaders = { ...proxyRes.headers };
          delete respHeaders['x-frame-options'];
          delete respHeaders['content-security-policy'];
          respHeaders['access-control-allow-origin'] = '*';
          respHeaders['access-control-allow-headers'] =
            'Content-Type, Authorization, Connect-Protocol-Version, Connect-Timeout-Ms, x-codeium-csrf-token, x-antigravity-csrf-token';
          if (qToken) {
            respHeaders['set-cookie'] = `agy_sync_token=${encodeURIComponent(tok)}; Path=/ls-proxy; SameSite=Lax`;
          }

          const ct = String(respHeaders['content-type'] || '');
          if (ct.includes('text/html')) {
            const chunks = [];
            proxyRes.on('data', (c) => chunks.push(c));
            proxyRes.on('end', () => {
              let html = Buffer.concat(chunks).toString('utf8');
              html = html.replace('"csrfToken":""', `"csrfToken":${JSON.stringify(hub.csrfToken || '')}`);
              const shim =
                `<base href="${prefixBase}/">` +
                `<script>(function(){` +
                `var P="${prefixBase}";var T=${JSON.stringify(tok)};var C=${JSON.stringify(hub.csrfToken || '')};` +
                `try{window.history.replaceState(window.history.state,'','/'+(location.search||'')+(location.hash||''));}catch(_){}` +
                `function rw(u){` +
                `try{if(!u)return u;var s=String(u);` +
                `if(s.indexOf('data:')===0||s.indexOf('blob:')===0)return u;` +
                `var p=s;` +
                `if(s.indexOf('http://')===0||s.indexOf('https://')===0||s.indexOf('ws://')===0||s.indexOf('wss://')===0){` +
                `var pu=new URL(s);` +
                `if(pu.host!==location.host&&pu.hostname!=='127.0.0.1'&&pu.hostname!=='localhost')return u;` +
                `p=pu.pathname+pu.search;` +
                `}else if(s.charAt(0)!=='/'){p='/'+s;}` +
                `if(p.indexOf('/ls-proxy/')===0)return u;` +
                `return P+p;` +
                `}catch(_){}return u;}` +
                `var origF=window.fetch;if(origF){window.fetch=function(r,i){` +
                `var self=this,args=arguments;` +
                `try{var isReq=typeof r!=='string'&&r&&typeof r==='object'&&'url'in r;` +
                `var u=isReq?r.url:String(r||'');var nu=rw(u);` +
                `if(nu!==u){var o=Object.assign({},i||{});var h=new Headers(o.headers||(isReq?r.headers:undefined)||{});` +
                `h.set('Authorization','Bearer '+T);h.set('x-codeium-csrf-token',C);h.set('x-antigravity-csrf-token',C);o.headers=h;` +
                `if(isReq){o.method=o.method||r.method;o.signal=o.signal||r.signal;o.credentials=o.credentials||r.credentials;` +
                `if(o.method!=='GET'&&o.method!=='HEAD'&&o.body===undefined){return r.arrayBuffer().then(function(b){o.body=b;return origF.call(self,nu,o);});}}` +
                `return origF.call(self,nu,o).then(function(rs){if(!rs.ok){dlog('FETCH_'+rs.status,nu);}return rs;},function(er){dlog('FETCH_FAIL',nu+' -> '+(er&&er.message||er));throw er;});}}catch(_){}return origF.apply(self,args);};}` +
                `var origX=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){` +
                `var a=Array.prototype.slice.call(arguments);a[1]=rw(u);return origX.apply(this,a);};` +
                `var origWS=window.WebSocket;if(origWS){window.WebSocket=function(u,pr){` +
                `var nu=rw(u);if(nu.indexOf('/')===0){nu=(location.protocol==='https:'?'wss://':'ws://')+location.host+nu;}` +
                `dlog('WS_DIAL',nu);` +
                `var ws=pr!==undefined?new origWS(nu,pr):new origWS(nu);` +
                `ws.addEventListener('open',function(){dlog('WS_OPEN',nu);});` +
                `ws.addEventListener('error',function(){dlog('WS_ERR',nu);});` +
                `ws.addEventListener('close',function(ev){dlog('WS_CLOSE',nu+' code='+ev.code+' reason='+(ev.reason||''));});` +
                `return ws;};` +
                `window.WebSocket.prototype=origWS.prototype;` +
                `window.WebSocket.CONNECTING=origWS.CONNECTING;window.WebSocket.OPEN=origWS.OPEN;` +
                `window.WebSocket.CLOSING=origWS.CLOSING;window.WebSocket.CLOSED=origWS.CLOSED;}` +
                `var imgDesc=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');` +
                `if(imgDesc&&imgDesc.set){Object.defineProperty(HTMLImageElement.prototype,'src',{` +
                `get:imgDesc.get,set:function(v){return imgDesc.set.call(this,rw(v));},configurable:true});}` +
                `var origSetAttr=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){` +
                `if(this.tagName==='IMG'&&String(n).toLowerCase()==='src'){v=rw(v);}` +
                `return origSetAttr.call(this,n,v);};` +
                `var errs=[];function dlog(lv,m){try{window.parent.postMessage({__agyDebugLog:true,level:lv,msg:String(m)},'*');}catch(_){}}` +
                `function showErr(m){errs.push(String(m));dlog('ERR',m);setTimeout(function(){var r=document.getElementById('root');` +
                `if(r&&r.childNodes.length===0&&!document.getElementById('agy-err')){` +
                `var d=document.createElement('pre');d.id='agy-err';d.style.cssText='color:#f87171;padding:12px;font-size:12px;white-space:pre-wrap;word-break:break-word';` +
                `d.textContent=errs.join('\\n');document.body.appendChild(d);}},1500);}` +
                `var oCE=console.error;console.error=function(){dlog('CONSOLE_ERR',Array.prototype.map.call(arguments,function(a){return typeof a==='object'&&a&&a.message?a.message:String(a);}).join(' '));return oCE.apply(this,arguments);};` +
                `var oCW=console.warn;console.warn=function(){dlog('WARN',Array.prototype.map.call(arguments,function(a){return String(a);}).join(' '));return oCW.apply(this,arguments);};` +
                `window.addEventListener('error',function(e){showErr(e.message||'Script error');});` +
                `window.addEventListener('unhandledrejection',function(e){showErr(e.reason&&(e.reason.stack||e.reason.message)||e.reason);});` +
                `dlog('BOOT','origin='+location.origin+' path='+location.pathname+' base='+P);` +
                `})();</script>`;
              html = html.replace('<head>', '<head>' + shim);
              html = html.replace(/(href|src)="\/(?!\/)/g, `$1="${prefixBase}/`);
              delete respHeaders['content-length'];
              res.writeHead(proxyRes.statusCode || 200, respHeaders);
              res.end(html);
            });
            return;
          }

          if (cacheKey && acceptsGzip && (proxyRes.statusCode || 200) === 200) {
            const chunks = [];
            proxyRes.on('data', (c) => chunks.push(c));
            proxyRes.on('end', () => {
              const rawBuf = Buffer.concat(chunks);
              zlib.gzip(rawBuf, { level: 6 }, (err, gz) => {
                if (err) {
                  res.writeHead(200, respHeaders);
                  res.end(rawBuf);
                  return;
                }
                staticGzipCache.set(cacheKey, { contentType: ct || 'application/octet-stream', gz });
                delete respHeaders['content-length'];
                respHeaders['content-encoding'] = 'gzip';
                respHeaders['cache-control'] = 'public, max-age=86400';
                res.writeHead(200, respHeaders);
                res.end(gz);
              });
            });
            return;
          }

          if ((proxyRes.statusCode || 200) >= 400) {
            console.error(`[ls-proxy] ${req.method} ${forwardPath} -> ${proxyRes.statusCode}`);
          }
          res.writeHead(proxyRes.statusCode || 200, respHeaders);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on('socket', (sock) => sock.setNoDelay(true));
      res.on('close', () => {
        if (!res.writableFinished) proxyReq.destroy();
      });
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          sendJson(res, 502, { ok: false, error: err.message });
        } else {
          res.end();
        }
      });
      req.pipe(proxyReq);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        hostId: pairing.state.hostId,
        hostname: pairing.state.hostname,
        hubs: lastSnapshot.hubs.length,
        sessions: lastSnapshot.sessions.length,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/pair') {
      try {
        const body = await readJsonBody(req);
        const result = await pairing.redeemCode(body.code, body.deviceName);
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 401, { ok: false, error: err.message });
      }
      return;
    }

    // All remaining endpoints require Bearer token
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!pairing.verifyToken(token)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/sessions') {
      const snapshot = await listAllSessions(antigravityDir);
      sendJson(res, 200, {
        ok: true,
        hostId: pairing.state.hostId,
        hostname: pairing.state.hostname,
        sessions: snapshot.sessions,
      });
      return;
    }

    const transcriptMatch = url.pathname.match(/^\/sessions\/([^/]+)\/transcript$/);
    if (req.method === 'GET' && transcriptMatch) {
      const convId = decodeURIComponent(transcriptMatch[1]);
      const offset = Number(url.searchParams.get('offset') || '0');
      const delta = await readTranscriptDelta(convId, Number.isFinite(offset) ? offset : 0, antigravityDir);
      sendJson(res, 200, { ok: true, conversationId: convId, ...delta });
      return;
    }

    const promptMatch = url.pathname.match(/^\/sessions\/([^/]+)\/prompt$/);
    if (req.method === 'POST' && promptMatch) {
      try {
        const convId = decodeURIComponent(promptMatch[1]);
        const body = await readJsonBody(req);
        if (!body.text || typeof body.text !== 'string') {
          sendJson(res, 400, { ok: false, error: 'Missing prompt text' });
          return;
        }
        const hub = lastSnapshot.hubs[0];
        if (!hub) {
          sendJson(res, 503, { ok: false, error: 'No live Antigravity Language Server hub found' });
          return;
        }
        // Create a follow-up conversation or continue in project context
        const created = await callConversationService(hub, 'CreateConversation', {
          title: `Follow-up (${convId.slice(0, 8)})`,
          prompt: [{ text: body.text }],
        });
        sendJson(res, 200, { ok: true, conversation: created.conversation || null });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname.startsWith('/ls-proxy/')) {
      const rest = url.pathname.slice('/ls-proxy/'.length);
      const pathTokMatch = rest.match(/^(?:(\d+)\/)?t\/([^/]+)(\/.*)?$/);
      const qTok = url.searchParams.get('token') || '';
      const cookieHeader = req.headers.cookie || '';
      const cookieMatch = cookieHeader.match(/(?:^|;\s*)agy_sync_token=([^;]+)/);
      const cTok = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
      const pTok = pathTokMatch ? decodeURIComponent(pathTokMatch[2]) : '';
      if (!pairing.verifyToken(pTok || qTok || cTok)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      let hub = lastSnapshot.hubs[0];
      let forwardPath = '/' + rest;
      if (pathTokMatch) {
        const reqPort = pathTokMatch[1] ? Number(pathTokMatch[1]) : 0;
        if (reqPort) {
          const matched = lastSnapshot.hubs.find((h) => h.httpPort === reqPort);
          if (matched) hub = matched;
        }
        forwardPath = pathTokMatch[3] || '/';
      } else {
        const portMatch = rest.match(/^(\d+)(\/.*)?$/);
        if (portMatch) {
          const reqPort = Number(portMatch[1]);
          const matched = lastSnapshot.hubs.find((h) => h.httpPort === reqPort);
          if (matched) hub = matched;
          forwardPath = portMatch[2] || '/';
        }
      }
      if (!hub) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }
      const qs = url.searchParams.toString();
      const targetPath = qs ? `${forwardPath}?${qs}` : forwardPath;
      const fwdHeaders = { ...req.headers };
      delete fwdHeaders.host;
      delete fwdHeaders.origin;
      delete fwdHeaders.referer;
      fwdHeaders['x-codeium-csrf-token'] = hub.csrfToken;
      fwdHeaders['x-antigravity-csrf-token'] = hub.csrfToken;
      const upReq = http.request({
        hostname: '127.0.0.1',
        port: hub.httpPort,
        path: targetPath,
        method: 'GET',
        headers: fwdHeaders,
      });
      upReq.on('response', (upRes) => {
        socket.write(`HTTP/1.1 ${upRes.statusCode || 502} ${upRes.statusMessage || 'Error'}\r\n\r\n`);
        socket.destroy();
      });
      upReq.on('upgrade', (upRes, upSock, upHead) => {
        socket.setNoDelay(true);
        upSock.setNoDelay(true);
        let raw = `HTTP/1.1 101 Switching Protocols\r\n`;
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (v !== undefined) raw += `${k}: ${Array.isArray(v) ? v.join(', ') : v}\r\n`;
        }
        raw += '\r\n';
        socket.write(raw);
        if (upHead && upHead.length) socket.write(upHead);
        if (head && head.length) upSock.write(head);
        upSock.pipe(socket);
        socket.pipe(upSock);
        const cleanup = () => {
          if (!socket.destroyed) socket.destroy();
          if (!upSock.destroyed) upSock.destroy();
        };
        socket.on('close', cleanup);
        socket.on('error', cleanup);
        upSock.on('close', cleanup);
        upSock.on('error', cleanup);
      });
      upReq.on('error', () => socket.destroy());
      upReq.end();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token') || '';
    if (!pairing.verifyToken(token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    let conn;
    conn = acceptWebSocketUpgrade(
      req,
      socket,
      async (rawMsg) => {
        try {
          const msg = JSON.parse(rawMsg);
          if (msg.type === 'subscribe_transcript' && msg.conversationId) {
            const { entries, nextOffset } = await readTranscriptDelta(
              msg.conversationId,
              msg.offset ?? 0,
              antigravityDir
            );
            transcriptOffsets.set(msg.conversationId, nextOffset);
            conn.sendJson({
              type: 'transcript_delta',
              conversationId: msg.conversationId,
              entries,
              nextOffset,
            });
          }
        } catch {
          // Ignore invalid client messages
        }
      },
      () => {
        if (conn) clients.delete(conn);
      }
    );

    if (conn) {
      clients.add(conn);
      conn.sendJson({
        type: 'sessions_snapshot',
        hostId: pairing.state.hostId,
        hostname: pairing.state.hostname,
        hubs: lastSnapshot.hubs.map((h) => ({
          pid: h.pid,
          ide: h.ide,
          appName: h.appName || '',
          httpPort: h.httpPort,
          lsVersion: h.lsVersion,
          workspace: h.workspace || '',
        })),
        sessions: lastSnapshot.sessions,
      });
    }
  });

  function nextPollDelayMs() {
    if (customPollMs !== undefined) return customPollMs;
    const hasRunning = lastSnapshot.sessions.some((s) => s.runState === 'RUN_STATE_RUNNING');
    if (clients.size === 0 && !relayUplink) return 15000;
    return hasRunning ? 2500 : 5000;
  }

  function scheduleNextPoll() {
    if (stopped) return;
    pollTimer = setTimeout(async () => {
      await pollOnce();
      scheduleNextPoll();
    }, nextPollDelayMs());
  }

  await pollOnce();
  scheduleNextPoll();

  if (options.relayUrl && options.googleIdToken) {
    relayUplink = new RelayUplink({
      relayUrl: options.relayUrl,
      googleIdToken: options.googleIdToken,
      hostId: pairing.state.hostId,
      hostname: pairing.state.hostname,
      lanUrl: options.lanUrl || '',
      onRpcRequest: async (msg) => {
        if (msg.method === 'get_transcript' && msg.conversationId) {
          const delta = await readTranscriptDelta(msg.conversationId, msg.offset ?? 0, antigravityDir);
          return { ok: true, conversationId: msg.conversationId, ...delta };
        }
        if (msg.method === 'send_prompt' && msg.conversationId && msg.text) {
          const hub = lastSnapshot.hubs[0];
          if (!hub) return { ok: false, error: 'No live hub' };
          const created = await callConversationService(hub, 'CreateConversation', {
            title: `Follow-up (${msg.conversationId.slice(0, 8)})`,
            prompt: [{ text: msg.text }],
          });
          return { ok: true, conversation: created.conversation || null };
        }
        return { ok: false, error: 'Unknown RPC method' };
      },
    });
    relayUplink.start();
  }

  return {
    server,
    pairing,
    pollOnce,
    async close() {
      stopped = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (relayUplink) relayUplink.close();
      for (const client of clients) client.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
