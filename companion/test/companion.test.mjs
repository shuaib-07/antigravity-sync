import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { classifyIde, extractProjectName } from '../src/discovery.mjs';
import { readTranscriptDelta, cleanUserContent } from '../src/transcript.mjs';
import { createCompanionServer } from '../src/server.mjs';

async function makeTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'agy-sync-test-'));
}

test('classifyIde maps desktop, vscode, android-studio, and cli', () => {
  assert.equal(classifyIde('Antigravity.exe'), 'desktop');
  assert.equal(classifyIde('Code.exe'), 'vscode');
  assert.equal(classifyIde('studio64.exe'), 'android-studio');
  assert.equal(classifyIde('powershell.exe'), 'cli');
  assert.equal(classifyIde('other.exe'), 'unknown');
});

test('extractProjectName and cleanUserContent format project & user messages cleanly', () => {
  assert.equal(extractProjectName('file:///c:/antigravity-android'), 'antigravity-android');
  assert.equal(extractProjectName('C:\\zapfast\\'), 'zapfast');
  assert.equal(extractProjectName(''), 'Other Chats');
  const cleaned = cleanUserContent('<USER_REQUEST>\nfix bug\n</USER_REQUEST><ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>');
  assert.equal(cleaned, 'fix bug');
});

test('readTranscriptDelta reads incremental JSONL entries by byte offset', async () => {
  const dir = await makeTempDir();
  const convId = 'conv-123';
  const logsDir = path.join(dir, 'brain', convId, '.system_generated', 'logs');
  await fs.mkdir(logsDir, { recursive: true });
  const logFile = path.join(logsDir, 'transcript.jsonl');

  const line1 = JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'hi' }) + '\n';
  await fs.writeFile(logFile, line1, 'utf8');

  const d1 = await readTranscriptDelta(convId, 0, dir);
  assert.equal(d1.entries.length, 1);
  assert.equal(d1.entries[0].content, 'hi');

  const line2 = JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'hello!' }) + '\n';
  await fs.appendFile(logFile, line2, 'utf8');

  const d2 = await readTranscriptDelta(convId, d1.nextOffset, dir);
  assert.equal(d2.entries.length, 1);
  assert.equal(d2.entries[0].content, 'hello!');

  await fs.rm(dir, { recursive: true, force: true });
});

test('Companion server pairs device, enforces auth, and streams WebSocket snapshots', async () => {
  const dir = await makeTempDir();
  const companion = await createCompanionServer({ antigravityDir: dir, pollIntervalMs: 60000 });
  const { code } = companion.pairing.issuePairingCode();

  await new Promise((resolve) => companion.server.listen(0, '127.0.0.1', resolve));
  const { port } = companion.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Unauthenticated /sessions fails
  const unauthRes = await fetch(`${baseUrl}/sessions`);
  assert.equal(unauthRes.status, 401);

  // 2. Pair with 6-digit code
  const pairRes = await fetch(`${baseUrl}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, deviceName: 'Pixel 9' }),
  });
  assert.equal(pairRes.status, 200);
  const pairBody = await pairRes.json();
  assert.ok(pairBody.token);

  // 3. Authenticated /sessions succeeds
  const sessRes = await fetch(`${baseUrl}/sessions`, {
    headers: { Authorization: `Bearer ${pairBody.token}` },
  });
  assert.equal(sessRes.status, 200);
  const sessBody = await sessRes.json();
  assert.equal(sessBody.ok, true);
  assert.ok(Array.isArray(sessBody.sessions));

  // 4. WebSocket upgrade receives initial sessions_snapshot
  const firstMsg = await new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: `/ws?token=${encodeURIComponent(pairBody.token)}`,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });
    req.on('upgrade', (_res, socket, head) => {
      const chunks = head.length ? [head] : [];
      const tryParse = () => {
        const buf = Buffer.concat(chunks);
        if (buf.length < 2) return;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        if (buf.length < offset + len) return;
        const text = buf.subarray(offset, offset + len).toString('utf8');
        socket.destroy();
        resolve(JSON.parse(text));
      };
      socket.on('data', (c) => {
        chunks.push(c);
        tryParse();
      });
      tryParse();
    });
    req.on('error', reject);
    req.end();
  });

  assert.equal(firstMsg.type, 'sessions_snapshot');

  // 5. /ls-proxy rejects unauthenticated requests and enforces auth
  const proxyUnauth = await fetch(`${baseUrl}/ls-proxy/exa.language_server_pb.LanguageServerService/Ping`, {
    method: 'POST',
  });
  assert.equal(proxyUnauth.status, 401);

  await companion.close();
  await fs.rm(dir, { recursive: true, force: true });
});
