import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayServer } from '../src/server.mjs';

test('Relay registers host under Google account, discovers it, and forwards WebSocket frames', async () => {
  const relay = createRelayServer({
    verifyGoogleToken: async (tok) => {
      if (tok === 'valid-google-token') {
        return { sub: 'google-sub-123', email: 'user@example.com', name: 'Test User' };
      }
      throw new Error('Bad token');
    },
  });

  await new Promise((resolve) => relay.server.listen(0, '127.0.0.1', resolve));
  const { port } = relay.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Register host
  const regRes = await fetch(`${baseUrl}/api/hosts/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      googleIdToken: 'valid-google-token',
      hostId: 'host-abc',
      hostname: 'ShuaibPC',
      lanUrl: 'http://192.168.0.241:47820',
    }),
  });
  assert.equal(regRes.status, 200);
  const regData = await regRes.json();
  assert.equal(regData.hostId, 'host-abc');
  assert.ok(regData.relayToken);

  // 2. Phone discovers hosts using same Google token
  const listRes = await fetch(`${baseUrl}/api/hosts`, {
    headers: { Authorization: 'Bearer valid-google-token' },
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.hosts.length, 1);
  assert.equal(listData.hosts[0].hostname, 'ShuaibPC');
  assert.ok(listData.hosts[0].relayToken);

  // 3. Connect host & client WebSockets and verify frame forwarding
  const wsUrl = `ws://127.0.0.1:${port}/ws/relay`;
  const hostWs = new WebSocket(`${wsUrl}?token=${encodeURIComponent(regData.relayToken)}`);
  const clientWs = new WebSocket(`${wsUrl}?token=${encodeURIComponent(listData.hosts[0].relayToken)}`);

  await Promise.all([
    new Promise((r) => hostWs.addEventListener('open', r, { once: true })),
    new Promise((r) => clientWs.addEventListener('open', r, { once: true })),
  ]);

  const received = await new Promise((resolve) => {
    clientWs.addEventListener('message', (ev) => resolve(JSON.parse(ev.data)), { once: true });
    hostWs.send(JSON.stringify({ type: 'sessions_snapshot', sessions: [{ id: 's1' }] }));
  });

  assert.equal(received.type, 'sessions_snapshot');
  assert.equal(received.sessions[0].id, 's1');

  hostWs.close();
  clientWs.close();
  await relay.close();
});
