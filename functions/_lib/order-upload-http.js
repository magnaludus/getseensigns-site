// JSON upload API shared by the customer token routes and the admin routes. Parts are raw bytes, not
// multipart form fields, so an 8 MB part is the whole request body.

import { readJsonBody } from './admin.js';
import { getDb } from './db.js';
import { getOrderByToken } from './orders.js';
import { completeUpload, putUploadPart, startUpload } from './order-files.js';
import { TOKEN_RE, json, sameOrigin } from './util.js';

export async function customerAuthed(request, env, token) {
  if (!sameOrigin(request)) return { error: json({ ok: false, error: 'Request blocked.' }, 403) };
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { error: json({ ok: false, error: 'not found' }, 404) };
  const db = await getDb(env);
  const order = await getOrderByToken(db, token);
  if (!order) return { error: json({ ok: false, error: 'not found' }, 404) };
  return { db, order };
}

export async function uploadStart(request, env, db, order, author, now) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const body = parsed.body;
  const started = await startUpload(db, env, {
    order,
    author,
    filename: typeof body.filename === 'string' ? body.filename : '',
    bytes: body.bytes,
    role: typeof body.role === 'string' ? body.role.trim() : '',
    now,
  });
  if (started.error) return json({ ok: false, error: started.error }, started.status || 400);
  return json({ ok: true, upload_id: started.upload_id, part_size: started.part_size, part_count: started.part_count });
}

export async function uploadPart(request, env, db, order, author, uploadId, part) {
  const result = await putUploadPart(db, env, { order, author, uploadId, partNumber: part, request });
  if (result.error) return json({ ok: false, error: result.error }, result.status || 400);
  return json({ ok: true, part_number: result.part_number });
}

export async function uploadComplete(env, db, order, author, uploadId, now) {
  const result = await completeUpload(db, env, { order, author, uploadId, now });
  if (result.error) return json({ ok: false, error: result.error }, result.status || 400);
  return json({ ok: true, file: result.file });
}
