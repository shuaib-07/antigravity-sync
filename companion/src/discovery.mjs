import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const execFileAsync = promisify(execFile);

// Cache parent process lookups by PID since a running process's parent does not change.
const parentProcessCache = new Map();
// Cache project name map by DB path + mtime + cooldown to avoid hammering SQLite locks.
let projectNameCache = { dbPath: '', mtimeMs: 0, fetchedAt: 0, map: { byConv: new Map(), byProj: new Map() } };

/**
 * Default Antigravity data directory (~/.gemini/antigravity).
 */
export function getAntigravityDir() {
  return process.env.ANTIGRAVITY_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

/**
 * Checks whether a process with the given PID is currently alive.
 */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Maps a parent process name to a normalized IDE identifier.
 */
export function classifyIde(processName = '') {
  const lower = String(processName).toLowerCase();
  if (lower.includes('antigravity')) return 'desktop';
  if (lower.includes('code') || lower.includes('cursor') || lower.includes('windsurf')) return 'vscode';
  if (lower.includes('studio') || lower.includes('idea') || lower.includes('jetbrains')) return 'android-studio';
  if (lower.includes('node') || lower.includes('cmd') || lower.includes('powershell') || lower.includes('bash')) return 'cli';
  return 'unknown';
}

/**
 * Maps a parent process executable name to a human-friendly app name.
 */
export function formatAppName(processName = '', ide = 'desktop') {
  const raw = String(processName || '').trim();
  const lower = raw.toLowerCase();
  if (lower.includes('antigravity ide')) return 'Antigravity IDE';
  if (lower.includes('antigravity')) return 'Antigravity';
  if (lower.includes('cursor')) return 'Cursor';
  if (lower.includes('windsurf')) return 'Windsurf';
  if (lower.includes('code')) return 'Visual Studio Code';
  if (lower.includes('studio') || lower.includes('idea')) return 'Android Studio';
  if (raw && raw !== 'unknown') return raw.replace(/\.exe$/i, '');
  if (ide === 'vscode') return 'Visual Studio Code';
  if (ide === 'android-studio') return 'Android Studio';
  return 'Antigravity';
}

/**
 * Best-effort lookup of parent process name for a given PID.
 */
export async function getParentProcessName(pid) {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${Number(pid)}"; if ($p) { (Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ParentProcessId)").Name }`,
        ],
        { timeout: 3000 }
      );
      return stdout.trim();
    }
    const { stdout: ppidOut } = await execFileAsync('ps', ['-o', 'ppid=', '-p', String(pid)], { timeout: 2000 });
    const ppid = ppidOut.trim();
    if (!ppid) return '';
    const { stdout: commOut } = await execFileAsync('ps', ['-o', 'comm=', '-p', ppid], { timeout: 2000 });
    return commOut.trim();
  } catch {
    return '';
  }
}

/**
 * Discovers all live Antigravity Language Server hubs from daemon/hub_*.json.
 */
export async function discoverLiveHubs(antigravityDir = getAntigravityDir()) {
  const daemonDir = path.join(antigravityDir, 'daemon');
  let entries;
  try {
    entries = await fs.readdir(daemonDir);
  } catch {
    return [];
  }

  const hubFiles = entries.filter((name) => /^hub_\d+\.json$/.test(name));
  const hubs = [];
  const alivePids = new Set();

  for (const file of hubFiles) {
    try {
      const raw = await fs.readFile(path.join(daemonDir, file), 'utf8');
      const data = JSON.parse(raw);
      if (!isPidAlive(data.pid)) continue;
      alivePids.add(data.pid);
      let cachedParent = parentProcessCache.get(data.pid);
      if (cachedParent === undefined) {
        cachedParent = await getParentProcessName(data.pid);
        parentProcessCache.set(data.pid, cachedParent);
      }
      const ide = classifyIde(cachedParent);
      hubs.push({
        file,
        pid: data.pid,
        httpPort: data.httpPort,
        httpsPort: data.httpsPort,
        lsVersion: data.lsVersion || 'unknown',
        csrfToken: data.csrfToken,
        ide,
        appName: formatAppName(cachedParent, ide),
        parentProcess: cachedParent || 'unknown',
      });
    } catch {
      // Ignore malformed or vanished hub files
    }
  }
  for (const pid of parentProcessCache.keys()) {
    if (!alivePids.has(pid)) parentProcessCache.delete(pid);
  }
  return hubs;
}

/**
 * Calls a Connect HTTP+JSON method on a local Antigravity Language Server hub.
 */
export async function callConversationService(hub, method, body = {}) {
  const url = `http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': hub.csrfToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`ConversationService/${method} failed with HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Extracts a clean display project name from metadata.projectId.
 */
export function extractProjectName(projectId = '') {
  const raw = String(projectId || '').trim();
  if (!raw) return 'Other Chats';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return 'Other Chats';
  }
  let cleaned = raw.replace(/^file:\/\//i, '').replace(/\/+$/, '');
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
  }
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw;
}

/**
 * Reads conversation_summaries.db to map conversationId / projectId -> workspace folder name.
 * Cached by mtime + 15s cooldown so we do not contend with the Language Server's SQLite locks.
 */
export async function loadProjectNameMap(antigravityDir = getAntigravityDir()) {
  const dbPath = path.join(antigravityDir, 'conversation_summaries.db');
  const now = Date.now();
  if (projectNameCache.dbPath === dbPath && now - projectNameCache.fetchedAt < 60000) {
    return projectNameCache.map;
  }

  let mtimeMs = 0;
  try {
    const st = await fs.stat(dbPath);
    mtimeMs = st.mtimeMs;
    if (projectNameCache.dbPath === dbPath && projectNameCache.mtimeMs === mtimeMs) {
      projectNameCache.fetchedAt = now;
      return projectNameCache.map;
    }
  } catch {
    return { byConv: new Map(), byProj: new Map() };
  }

  const byConv = new Map();
  const byProj = new Map();
  let db;
  const tmpDbPath = path.join(os.tmpdir(), `agy_sync_summaries_${process.pid}.db`);
  try {
    // Copy DB + WAL/SHM to temp so we never hold a SQLite lock on the live Language Server DB
    await fs.copyFile(dbPath, tmpDbPath);
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.copyFile(dbPath + suffix, tmpDbPath + suffix);
      } catch {
      }
    }
    db = new DatabaseSync(tmpDbPath, { readOnly: true });
    const rows = db.prepare('SELECT conversation_id, project_id, workspace_uris FROM conversation_summaries').all();
    for (const row of rows) {
      let wsName = '';
      if (row.workspace_uris) {
        try {
          const arr = JSON.parse(row.workspace_uris);
          if (Array.isArray(arr) && arr.length > 0) {
            wsName = extractProjectName(arr[0]);
          }
        } catch {
        }
      }
      if (wsName && wsName !== 'Other Chats') {
        if (row.conversation_id) byConv.set(row.conversation_id, wsName);
        if (row.project_id) byProj.set(row.project_id, wsName);
      }
    }
    const map = { byConv, byProj };
    projectNameCache = { dbPath, mtimeMs, fetchedAt: now, map };
    return map;
  } catch {
    return projectNameCache.dbPath === dbPath ? projectNameCache.map : { byConv, byProj };
  } finally {
    try {
      db?.close();
    } catch {
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        await fs.unlink(tmpDbPath + suffix);
      } catch {
      }
    }
  }
}

/**
 * Lists conversations across all discovered live hubs, deduplicating by conversation ID.
 */
export async function listAllSessions(antigravityDir = getAntigravityDir()) {
  const candidateHubs = await discoverLiveHubs(antigravityDir);
  const { byConv, byProj } = await loadProjectNameMap(antigravityDir);
  const byId = new Map();
  const liveHubs = [];

  await Promise.all(
    candidateHubs.map(async (hub) => {
      try {
        const data = await callConversationService(hub, 'ListConversations', {
          pageSize: 30,
          includeArchived: false,
        });
        let hubWorkspace = '';
        let latestWsTime = '';
        for (const conv of data.conversations || []) {
          const existing = byId.get(conv.id);
          const updateTime = conv.state?.updateTime || conv.metadata?.createTime || '';
          const projId = conv.metadata?.projectId || '';
          const resolvedProject =
            byConv.get(conv.id) ||
            byProj.get(projId) ||
            extractProjectName(projId);

          if (resolvedProject && resolvedProject !== 'Other Chats' && updateTime >= latestWsTime) {
            latestWsTime = updateTime;
            hubWorkspace = resolvedProject;
          }

          if (!existing || updateTime > existing.updateTime) {
            byId.set(conv.id, {
              id: conv.id,
              title: conv.annotations?.title || conv.state?.summary?.slice(0, 80) || 'Untitled Session',
              summary: conv.state?.summary || '',
              runState: conv.state?.runState || 'RUN_STATE_IDLE',
              updateTime,
              projectId: projId,
              projectName: resolvedProject,
              ide: hub.ide,
              hubPort: hub.httpPort,
              lsVersion: hub.lsVersion,
            });
          }
        }
        liveHubs.push({ ...hub, workspace: hubWorkspace });
      } catch {
        // Hub is dead (e.g. stale hub_*.json with a reused PID) or shut down mid-poll
      }
    })
  );

  liveHubs.sort((a, b) => a.httpPort - b.httpPort);

  return {
    hubs: liveHubs,
    sessions: Array.from(byId.values()).sort((a, b) => (b.updateTime || '').localeCompare(a.updateTime || '')),
  };
}
