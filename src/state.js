import fs from 'node:fs';
import path from 'node:path';
import { conversationUrl } from './config.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accept a conversation UUID or a Copilot conversation URL and return the UUID. */
export function parseConversationId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (UUID_RE.test(trimmed)) return trimmed;
  const match = trimmed.match(/\/chat\/conversation\/([0-9a-f-]{36})(?:[/?#]|$)/i);
  if (match && UUID_RE.test(match[1])) return match[1];
  return null;
}

export function loadState(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.stateFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveState(paths, patch) {
  const previous = loadState(paths);
  const next = { ...previous, ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(paths.stateFile), { recursive: true });
  const temp = `${paths.stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, paths.stateFile);
  return next;
}

export function rememberConversation(paths, { id, title, url } = {}) {
  if (!id) return loadState(paths);
  const previous = loadState(paths);
  const sameConversation = previous.lastConversationId === id;
  return saveState(paths, {
    lastConversationId: id,
    lastConversationUrl: url || conversationUrl(id),
    lastTitle: title || (sameConversation ? previous.lastTitle || '' : ''),
  });
}
