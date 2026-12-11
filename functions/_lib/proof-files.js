// Order proof images uploaded from /admin/. Stored in the R2 binding ORDER_PROOFS (bucket gss-proofs)
// and served only at /proof-files/<32 hex>/<order id>.<ext>. The designer's PROOFS bucket is a different
// binding and is not used here. Keys are unguessable; nothing in this module lists the bucket.

import { baseUrl, isHttpsUrl, log } from './util.js';

export const PROOF_BUCKET_BINDING = 'ORDER_PROOFS';
export const PROOF_BUCKET_NAME = 'gss-proofs';
export const MAX_PROOF_BYTES = 20 * 1024 * 1024;
export const MAX_PROOF_FILES = 6;
// Multipart framing sits on top of the file. Reject a declared body well above 20 MB before parsing it.
const MAX_UPLOAD_BODY = MAX_PROOF_BYTES + 64 * 1024;

export const PROOF_TYPE_MESSAGE = 'proof must be a png, jpeg, webp, gif or pdf';
export const STORAGE_ERROR =
  'Proof image storage is not set up. Create a private R2 bucket named gss-proofs (leave public access and r2.dev off) and bind it on the Pages project as ORDER_PROOFS. The designer PROOFS bucket is separate and is not used for these files.';

export const PROOF_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf']);

const EXT_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
const ID_RE = /^[0-9a-f]{32}$/;
const NAME_RE = /^GS-[0-9A-HJKMNP-TV-Z]{8}\.(png|jpg|webp|gif|pdf)$/;
const PATH_RE = /^\/proof-files\/([0-9a-f]{32})\/(GS-[0-9A-HJKMNP-TV-Z]{8}\.(?:png|jpg|webp|gif|pdf))$/;

const PUBLIC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

export function proofSizeError(size) {
  if (!Number.isFinite(size) || size < 1) return 'proof file is empty';
  if (size > MAX_PROOF_BYTES) return 'proof image is larger than 20 MB';
  return null;
}

export function normalizeProofType(raw) {
  const type = String(raw || '').split(';')[0].trim().toLowerCase();
  if (type === 'image/jpg' || type === 'image/pjpeg') return 'image/jpeg';
  if (type === 'image/x-png') return 'image/png';
  if (type === 'application/x-pdf') return 'application/pdf';
  return type;
}

// Magic bytes only. The client-supplied name and Content-Type are not trusted.
export function sniffProof(bytes) {
  if (!bytes || bytes.byteLength < 3) return null;
  const b = bytes;
  if (b.byteLength >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return { type: 'image/png', ext: 'png' };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (b.byteLength >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) {
    return { type: 'image/gif', ext: 'gif' };
  }
  if (b.byteLength >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return { type: 'image/webp', ext: 'webp' };
  }
  if (b.byteLength >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) {
    return { type: 'application/pdf', ext: 'pdf' };
  }
  return null;
}

export function proofBucket(env) {
  const bucket = env && env.ORDER_PROOFS;
  if (!bucket || typeof bucket.get !== 'function' || typeof bucket.put !== 'function') return { error: STORAGE_ERROR };
  return { bucket };
}

export function proofObjectKey(id, name) {
  return 'order-proofs/' + id + '/' + name;
}

export function proofFileUrl(base, id, name) {
  return String(base || '').replace(/\/$/, '') + '/proof-files/' + id + '/' + name;
}

function newFileId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let id = '';
  for (const b of bytes) id += b.toString(16).padStart(2, '0');
  return id;
}

function isUpload(value) {
  return !!value && typeof value === 'object' && typeof value.arrayBuffer === 'function' && typeof value.size === 'number';
}

export async function deleteProofKeys(env, keys) {
  if (!keys || !keys.length) return;
  const got = proofBucket(env);
  if (got.error || typeof got.bucket.delete !== 'function') return;
  try {
    await got.bucket.delete(keys);
  } catch (_) {
    console.error('proof file cleanup failed');
  }
}

// Stores one or more uploaded files for an order that already exists. `order.id` is the GS- number.
// Returns { files: [{ url, data, content_type }], keys } or { error, status }. `data` is the bytes,
// kept only in memory so the proof hash can be fixed without downloading the file back.
export async function storeProofUploads(request, env, order, opts) {
  const maxFiles = (opts && opts.maxFiles) || MAX_PROOF_FILES;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BODY) return { error: 'proof image is larger than 20 MB', status: 400 };
  let form;
  try {
    form = await request.formData();
  } catch (_) {
    return { error: 'Upload could not be read. Send the proof file as multipart form data.', status: 400 };
  }
  const uploads = form.getAll('file').filter(isUpload);
  // No file yet: the caller may still have a pasted URL. Do not require the bucket for that.
  if (!uploads.length) return { empty: true, note: noteOf(form), url: urlOf(form), videoId: videoIdOf(form) };
  if (uploads.length > maxFiles) return { error: maxFiles === 1 ? 'Send one proof file.' : 'at most ' + maxFiles + ' proof images', status: 400 };
  const got = proofBucket(env);
  if (got.error) return { error: got.error, status: 503 };

  const stored = [];
  const keys = [];
  let base = '';
  for (const file of uploads) {
    const sizeError = proofSizeError(file.size);
    if (sizeError) {
      await deleteProofKeys(env, keys);
      return { error: sizeError, status: 400 };
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (_) {
      await deleteProofKeys(env, keys);
      return { error: 'Upload could not be read. Send the proof file as multipart form data.', status: 400 };
    }
    const again = proofSizeError(bytes.byteLength);
    if (again) {
      await deleteProofKeys(env, keys);
      return { error: again, status: 400 };
    }
    const sniffed = sniffProof(bytes);
    if (!sniffed || !PROOF_MEDIA_TYPES.has(sniffed.type) || EXT_TYPES[sniffed.ext] !== sniffed.type) {
      await deleteProofKeys(env, keys);
      return { error: PROOF_TYPE_MESSAGE, status: 400 };
    }
    if (!base) base = baseUrl(request, env);
    const id = newFileId();
    const name = order.id + '.' + sniffed.ext;
    const key = proofObjectKey(id, name);
    try {
      await got.bucket.put(key, bytes, {
        httpMetadata: { contentType: sniffed.type, cacheControl: 'public, max-age=31536000, immutable' },
      });
    } catch (_) {
      await deleteProofKeys(env, keys);
      console.error('proof file store failed');
      return { error: 'Could not store the proof image. Check the ORDER_PROOFS R2 binding and try again.', status: 503 };
    }
    keys.push(key);
    stored.push({ url: proofFileUrl(base, id, name), data: bytes, content_type: sniffed.type });
    log('proof_file_stored', { order: order.id, type: sniffed.type, bytes: bytes.byteLength });
  }
  return { files: stored, keys, note: noteOf(form), videoId: videoIdOf(form) };
}

function noteOf(form) {
  const note = form.get('proof_note');
  return typeof note === 'string' ? note : '';
}

function urlOf(form) {
  const url = form.get('proof_image_url');
  return typeof url === 'string' ? url.trim() : '';
}

// Multipart: files are stored and returned for hashing. No files: the pasted proof_image_url is used as-is.
// JSON: unchanged { proof_image_url | proof_image_urls, proof_note }.
export async function proofFromRequest(request, env, order) {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.includes('multipart/form-data')) return { json: true };
  const stored = await storeProofUploads(request, env, order, { maxFiles: MAX_PROOF_FILES });
  const videoId = stored.videoId || '';
  if (stored.empty) {
    if (!stored.url) return { error: 'Choose a proof file or paste an https link.', status: 400 };
    return { body: { proof_image_url: stored.url, proof_note: stored.note, proof_video_id: videoId }, keys: [] };
  }
  if (stored.error) return stored;
  return { body: { proof_files: stored.files, proof_note: stored.note, proof_video_id: videoId }, keys: stored.keys };
}

function videoIdOf(form) {
  const value = form.get('proof_video_id');
  return typeof value === 'string' ? value.trim() : '';
}

function hostIsOwn(hostname, env) {
  if (hostname === 'getseensignsco.com' || hostname === 'www.getseensignsco.com' || hostname === 'localhost' || hostname === '127.0.0.1') return true;
  if (hostname.endsWith('.pages.dev')) return true;
  if (env && typeof env.SITE_URL === 'string') {
    try {
      return new URL(env.SITE_URL).hostname === hostname;
    } catch (_) {
      return false;
    }
  }
  return false;
}

// A proof URL this site serves. Null when the link is some other https host, so the caller downloads it.
export function ownProofPath(url, env) {
  if (typeof url !== 'string' || !isHttpsUrl(url)) return null;
  let u;
  try {
    u = new URL(url);
  } catch (_) {
    return null;
  }
  if (!hostIsOwn(u.hostname, env)) return null;
  const m = PATH_RE.exec(u.pathname);
  if (!m || !ID_RE.test(m[1]) || !NAME_RE.test(m[2])) return null;
  return { id: m[1], name: m[2] };
}

// Reads bytes for a proof file we stored, so hashing does not fetch our own URL. Returns null when `url`
// is not one of ours (the caller downloads it). Returns { error } when it is ours but cannot be read.
export async function readOwnProofBytes(env, url) {
  const parsed = ownProofPath(url, env);
  if (!parsed) return null;
  const got = proofBucket(env);
  if (got.error) return { error: got.error };
  let object;
  try {
    object = await got.bucket.get(proofObjectKey(parsed.id, parsed.name));
  } catch (_) {
    console.error('proof file read failed');
    return { error: 'This file is temporarily unavailable.' };
  }
  if (!object) return { error: 'proof image returned HTTP 404: ' + url };
  if (typeof object.size === 'number' && object.size > MAX_PROOF_BYTES) {
    if (object.body && typeof object.body.cancel === 'function') object.body.cancel().catch(() => {});
    return { error: 'proof image is larger than 20 MB' };
  }
  let bytes;
  try {
    bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  } catch (_) {
    return { error: 'could not download ' + url };
  }
  const sizeError = proofSizeError(bytes.byteLength);
  if (sizeError) return { error: sizeError };
  return { bytes };
}

export function notFoundProof() {
  return new Response('Not found', { status: 404, headers: Object.assign({ 'Cache-Control': 'no-store' }, PUBLIC_HEADERS) });
}

function unavailableProof() {
  return new Response('This file is temporarily unavailable.', { status: 503, headers: Object.assign({ 'Cache-Control': 'no-store' }, PUBLIC_HEADERS) });
}

// GET and HEAD only. The id is 128 random bits; a miss is a 404 with no listing and no bucket name.
export async function serveProofFile(request, env, rawId, rawName) {
  const method = request.method;
  const id = typeof rawId === 'string' ? rawId : '';
  const name = typeof rawName === 'string' ? rawName : '';
  if (!ID_RE.test(id) || !NAME_RE.test(name)) return notFoundProof();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method not allowed', {
      status: 405,
      headers: Object.assign({ Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }, PUBLIC_HEADERS),
    });
  }
  const got = proofBucket(env);
  if (got.error) return unavailableProof();
  const key = proofObjectKey(id, name);
  let object;
  try {
    object = method === 'HEAD' && typeof got.bucket.head === 'function' ? await got.bucket.head(key) : await got.bucket.get(key);
  } catch (_) {
    console.error('proof file read failed');
    return unavailableProof();
  }
  if (!object || (method === 'GET' && !object.body)) return notFoundProof();
  if (method === 'HEAD' && object.body && typeof object.body.cancel === 'function') object.body.cancel().catch(() => {});
  const ext = name.slice(name.lastIndexOf('.') + 1);
  const type = EXT_TYPES[ext];
  if (!type) return notFoundProof();
  const headers = Object.assign(
    {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Disposition': 'inline; filename="' + name + '"',
    },
    PUBLIC_HEADERS
  );
  if (typeof object.size === 'number') headers['Content-Length'] = String(object.size);
  const etag = object.httpEtag || object.etag;
  if (etag) headers.ETag = etag;
  if (etag && request.headers.get('If-None-Match') === etag) {
    if (object.body && typeof object.body.cancel === 'function') object.body.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  return new Response(method === 'HEAD' ? null : object.body, { status: 200, headers });
}
