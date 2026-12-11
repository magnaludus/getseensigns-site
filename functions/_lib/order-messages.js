// One thread per order. The customer writes from the proof or order page (the token in that link is
// the credential). The shop writes from /admin/. Each post stores the text and the ids of files already
// uploaded for that order. Customer posts are capped and rate-limited; every body is stored as text and
// escaped when it is shown or emailed.

import { all, one, run, changes } from './db.js';
import { nowIso, multiLine } from './util.js';
import { ID_RE, claimFiles, filesByIds, releaseFiles } from './order-files.js';

export const MAX_MESSAGE_CHARS = 2000;
export const MESSAGE_RATE_MAX = 8;
export const MESSAGE_RATE_WINDOW_MS = 60 * 60 * 1000;
export const MAX_FILES_PER_MESSAGE = 6;

export async function listOrderMessages(db, orderId) {
  return all(db, 'SELECT id, order_id, author, body, attachments_json, created_at FROM order_messages WHERE order_id = ? ORDER BY id', [orderId]);
}

export function parseAttachmentIds(raw) {
  if (raw == null || raw === '') return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const ids = [];
  for (const item of list) {
    const id = String(item || '').trim();
    if (!id) continue;
    ids.push(id);
  }
  return ids;
}

function normalizeBody(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (text.length > 20000) return { error: 'Please keep the message under 2000 characters.', status: 400 };
  const normalized = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').trim();
  if (normalized.length > MAX_MESSAGE_CHARS) return { error: 'Please keep the message under 2000 characters.', status: 400 };
  return { text: multiLine(normalized, MAX_MESSAGE_CHARS) };
}

export async function postOrderMessage(db, { order, author, body, fileIds, now }) {
  if (author !== 'customer' && author !== 'admin') return { error: 'Unknown author.', status: 400 };
  const clean = normalizeBody(body);
  if (clean.error) return clean;
  const ids = parseAttachmentIds(fileIds);
  if (ids.length > MAX_FILES_PER_MESSAGE) return { error: 'You can attach up to 6 files.', status: 400 };
  if (new Set(ids).size !== ids.length) return { error: 'That file is not available to attach.', status: 400 };
  if (!clean.text && !ids.length) return { error: 'Write a message or attach a file.', status: 400 };
  for (const id of ids) if (!ID_RE.test(id)) return { error: 'That file is not available to attach.', status: 400 };
  const owned = await filesByIds(db, order.id, ids);
  if (owned.error) return owned;
  for (const file of owned.files) {
    if (file.author !== author || file.message_id) return { error: 'That file is not available to attach.', status: 400 };
  }
  const stamp = nowIso(now);
  const attached = JSON.stringify(ids);
  let messageId;
  if (author === 'customer') {
    const cutoff = new Date((now instanceof Date ? now : new Date(now)).getTime() - MESSAGE_RATE_WINDOW_MS).toISOString();
    const inserted = await run(
      db,
      "INSERT INTO order_messages (order_id, author, body, attachments_json, created_at) SELECT ?, 'customer', ?, ?, ? WHERE (SELECT COUNT(*) FROM order_messages WHERE order_id = ? AND author = 'customer' AND created_at > ?) < ?",
      [order.id, clean.text, attached, stamp, order.id, cutoff, MESSAGE_RATE_MAX]
    );
    if (changes(inserted) !== 1) return { error: 'Please wait a bit before sending another message.', status: 429 };
    messageId = inserted.meta.last_row_id;
  } else {
    const inserted = await run(db, "INSERT INTO order_messages (order_id, author, body, attachments_json, created_at) VALUES (?, 'admin', ?, ?, ?)", [order.id, clean.text, attached, stamp]);
    messageId = inserted.meta.last_row_id;
  }
  const claimed = await claimFiles(db, order.id, author, messageId, ids);
  if (!claimed) {
    await releaseFiles(db, messageId);
    await run(db, 'DELETE FROM order_messages WHERE id = ?', [messageId]);
    return { error: 'That file is not available to attach.', status: 409 };
  }
  const message = await one(db, 'SELECT id, order_id, author, body, attachments_json, created_at FROM order_messages WHERE id = ?', [messageId]);
  return { message, files: owned.files.map((f) => Object.assign({}, f, { message_id: messageId })) };
}

export function messageFiles(messages, files) {
  const byId = new Map((files || []).map((f) => [f.id, f]));
  return (messages || []).map((m) => {
    let ids = [];
    try {
      ids = JSON.parse(m.attachments_json || '[]');
    } catch (_) {
      ids = [];
    }
    return Object.assign({}, m, { attachments: (Array.isArray(ids) ? ids : []).map((id) => byId.get(id)).filter(Boolean) });
  });
}
