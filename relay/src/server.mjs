import http from 'node:http';
import crypto from 'node:crypto';
import { acceptWebSocketUpgrade } from '../../companion/src/ws.mjs';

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
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(data));
}

/**
 * Verifies a Google ID token via Google's tokeninfo endpoint (or custom verifier in tests).
 */
export async function defaultVerifyGoogleToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Google ID token');
  }
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    { signal: AbortSignal.timeout(5000) }
  );
  if (!res.ok) {
    throw new Error(`Invalid Google ID token (HTTP ${res.status})`);
  }
  const info = await res.json();
  if (!info.sub) {
    throw new Error('Google token missing subject');
  }
  return {
    sub: info.sub,
    email: info.email || '',
    name: info.name || info.email || 'User',
  };
}

/**
 * Creates the hybrid Cloud Relay HTTP + WebSocket server.
 */
export function createRelayServer(options = {}) {
  const verifyGoogleToken = options.verifyGoogleToken || defaultVerifyGoogleToken;
  const accounts = new Map(); // sub -> { hosts: Map<hostId, hostMeta>, pushTokens: Set<string> }
  const hostSockets = new Map(); // hostId -> WsConnection
  const clientSockets = new Map(); // hostId -> Set<WsConnection>
  const relayTokens = new Map(); // token -> { sub, hostId, role }

  function getAccount(sub) {
    let acc = accounts.get(sub);
    if (!acc) {
      acc = { hosts: new Map(), pushTokens: new Set() };
      accounts.set(sub, acc);
    }
    return acc;
  }

  async function authenticateRequest(req) {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (relayTokens.has(bearer)) {
      return { ...relayTokens.get(bearer), mode: 'relay_token' };
    }
    const user = await verifyGoogleToken(bearer);
    return { sub: user.sub, email: user.email, mode: 'google' };
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        accounts: accounts.size,
        connectedHosts: hostSockets.size,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/hosts/register') {
      try {
        const body = await readJsonBody(req);
        const user = await verifyGoogleToken(body.googleIdToken);
        const hostId = body.hostId || crypto.randomUUID();
        const relayToken = crypto.randomBytes(32).toString('hex');

        const acc = getAccount(user.sub);
        acc.hosts.set(hostId, {
          hostId,
          hostname: body.hostname || 'PC',
          lanUrl: body.lanUrl || '',
          updatedAt: new Date().toISOString(),
        });
        relayTokens.set(relayToken, { sub: user.sub, hostId, role: 'host' });

        sendJson(res, 200, {
          ok: true,
          hostId,
          relayToken,
          sub: user.sub,
        });
      } catch (err) {
        sendJson(res, 401, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/hosts') {
      try {
        const auth = await authenticateRequest(req);
        const acc = getAccount(auth.sub);
        const hosts = [];
        for (const h of acc.hosts.values()) {
          const clientToken = crypto.randomBytes(24).toString('hex');
          relayTokens.set(clientToken, { sub: auth.sub, hostId: h.hostId, role: 'client' });
          hosts.push({
            ...h,
            online: hostSockets.has(h.hostId),
            relayToken: clientToken,
          });
        }
        sendJson(res, 200, { ok: true, hosts });
      } catch (err) {
        sendJson(res, 401, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/push/register') {
      try {
        const auth = await authenticateRequest(req);
        const body = await readJsonBody(req);
        if (body.fcmToken) {
          getAccount(auth.sub).pushTokens.add(body.fcmToken);
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 401, { ok: false, error: err.message });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws/relay') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token') || '';
    const auth = relayTokens.get(token);
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const { hostId, role } = auth;
    let conn;
    conn = acceptWebSocketUpgrade(
      req,
      socket,
      (rawMsg) => {
        if (role === 'host') {
          const peers = clientSockets.get(hostId);
          if (peers) {
            for (const c of peers) {
              c.sendText(rawMsg);
            }
          }
        } else if (role === 'client') {
          const hostConn = hostSockets.get(hostId);
          if (hostConn) {
            hostConn.sendText(rawMsg);
          }
        }
      },
      () => {
        if (role === 'host' && hostSockets.get(hostId) === conn) {
          hostSockets.delete(hostId);
        } else if (role === 'client') {
          const peers = clientSockets.get(hostId);
          if (peers) {
            peers.delete(conn);
            if (peers.size === 0) clientSockets.delete(hostId);
          }
        }
      }
    );

    if (conn) {
      if (role === 'host') {
        hostSockets.set(hostId, conn);
      } else {
        if (!clientSockets.has(hostId)) clientSockets.set(hostId, new Set());
        clientSockets.get(hostId).add(conn);
      }
    }
  });

  return {
    server,
    async close() {
      for (const h of hostSockets.values()) h.close();
      for (const set of clientSockets.values()) {
        for (const c of set) c.close();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
