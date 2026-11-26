import fs from 'node:fs/promises';
import path from 'node:path';
import { getAntigravityDir } from './discovery.mjs';

/**
 * Resolves the transcript.jsonl path for a conversation ID.
 */
export function getTranscriptPath(conversationId, antigravityDir = getAntigravityDir()) {
  return path.join(antigravityDir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

/**
 * Strips internal Antigravity XML metadata wrappers from user messages.
 */
export function cleanUserContent(raw = '') {
  let text = String(raw || '');
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, '');
  }
  return text.trim();
}

/**
 * Normalizes a raw transcript.jsonl line into a compact mobile-friendly event.
 */
export function normalizeTranscriptEntry(entry) {
  const rawContent = typeof entry.content === 'string' ? entry.content : '';
  const type = entry.type || 'GENERIC';
  const source = entry.source || 'MODEL';
  const isSystemNotice =
    type === 'USER_INPUT' &&
    rawContent.includes('<SYSTEM_MESSAGE>') &&
    !rawContent.includes('<USER_REQUEST>');

  const content = type === 'USER_INPUT' ? cleanUserContent(rawContent) : rawContent;

  return {
    stepIndex: entry.step_index ?? 0,
    source,
    type,
    status: entry.status || 'DONE',
    createdAt: entry.created_at || null,
    model: entry.model || null,
    internal: isSystemNotice,
    content,
    thinking: typeof entry.thinking === 'string' ? entry.thinking.trim() : '',
    toolCalls: Array.isArray(entry.tool_calls)
      ? entry.tool_calls.map((tc) => ({ name: tc.name }))
      : [],
  };
}

/**
 * Reads transcript.jsonl starting from a byte offset, returning parsed entries and the next offset.
 */
export async function readTranscriptDelta(conversationId, fromOffset = 0, antigravityDir = getAntigravityDir()) {
  const filePath = getTranscriptPath(conversationId, antigravityDir);
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
    const stat = await handle.stat();
    if (stat.size <= fromOffset) {
      return { entries: [], nextOffset: stat.size };
    }
    const len = stat.size - fromOffset;
    const buf = Buffer.allocUnsafe(len);
    await handle.read(buf, 0, len, fromOffset);
    const raw = buf.toString('utf8');
    const lastNewline = raw.lastIndexOf('\n');
    const completeChunk = lastNewline >= 0 ? raw.slice(0, lastNewline + 1) : raw;
    const consumedBytes = Buffer.byteLength(completeChunk, 'utf8');

    const entries = [];
    for (const line of completeChunk.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        entries.push(normalizeTranscriptEntry(JSON.parse(trimmed)));
      } catch {
        // Skip malformed line
      }
    }
    return { entries, nextOffset: fromOffset + consumedBytes };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { entries: [], nextOffset: fromOffset };
    }
    throw err;
  } finally {
    if (handle) await handle.close();
  }
}
