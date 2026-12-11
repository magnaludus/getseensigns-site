// Customer art and short videos, and admin walkaround videos, stored in the same private R2 bucket as
// proof images (binding ORDER_PROOFS, bucket gss-proofs). Object keys use a different prefix,
// order-uploads/<128-bit id>, so they never collide with order-proofs/.
//
// Pages Functions share the Workers request body limit (100 MB). A 100 MB video cannot be one request:
// the limit is the whole body, and buffering it would also blow the isolate memory. R2 multipart parts
// other than the last must be at least 5 MB. Each part here is 8 MB, uploaded as its own request, then
// completed through the binding. No S3 access key and no presigned URL. A file of 8 MB or less can also
// be stored in one request (the no-JavaScript form).

import { all, getDb, one, run, changes } from './db.js';
import { adminGuard } from './admin.js';
import { getOrderById } from './orders.js';
import { TOKEN_RE, log, nowIso, safeEqual } from './util.js';

export const ART_EXTENSIONS = ['png', 'jpg', 'webp', 'gif', 'pdf', 'svg', 'ai', 'eps'];
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm'];
export const PROOF_VIDEO_EXTENSIONS = ['mp4', 'webm'];

export const MAX_ART_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
// 8 MB stays under the 100 MB Pages body limit and the 5 MB R2 minimum for every part but the last.
export const PART_SIZE = 8 * 1024 * 1024;
export const LOW_DPI = 150;
export const MAX_FILES_PER_ORDER = 40;
export const UPLOAD_RATE_MAX = 20;
export const UPLOAD_RATE_WINDOW_MS = 60 * 60 * 1000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const SNIFF_BYTES = 1024 * 1024;
const UPLOAD_PREFIX = 'order-uploads/';

export const ID_RE = /^[0-9a-f]{32}$/;

const CUSTOMER_TYPE_ERROR = 'That file type is not allowed. Send a PNG, JPEG, WebP, GIF, PDF, SVG, AI, EPS, MP4, MOV, or WebM file.';
const ADMIN_TYPE_ERROR = 'File must be a PNG, JPEG, WebP, GIF, PDF, SVG, AI, EPS, MP4, MOV, or WebM.';
const CUSTOMER_STORAGE_ERROR = 'We could not store that file. Please try again in a minute.';
const ADMIN_STORAGE_ERROR =
  'File storage is not set up. The ORDER_PROOFS binding (bucket gss-proofs) is required. Customer files use the order-uploads/ prefix in that same bucket.';

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const DOWNLOAD_EXT = new Set(['svg', 'pdf', 'ai', 'eps', 'html', 'htm', 'xml']);

function storageError(author) {
  return author === 'admin' ? ADMIN_STORAGE_ERROR : CUSTOMER_STORAGE_ERROR;
}

function typeError(author) {
  return author === 'admin' ? ADMIN_TYPE_ERROR : CUSTOMER_TYPE_ERROR;
}

export function uploadBucket(env) {
  const bucket = env && env.ORDER_PROOFS;
  if (!bucket || typeof bucket.get !== 'function' || typeof bucket.put !== 'function' || typeof bucket.createMultipartUpload !== 'function' || typeof bucket.resumeMultipartUpload !== 'function') {
    return { error: true };
  }
  return { bucket };
}

export function newFileId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let id = '';
  for (const b of bytes) id += b.toString(16).padStart(2, '0');
  return id;
}

export function uploadObjectKey(id) {
  return UPLOAD_PREFIX + id;
}

export function customerFilePath(fileId, token) {
  return '/order-files/' + fileId + '?token=' + encodeURIComponent(token);
}

export function customerFileUrl(base, fileId, token) {
  return String(base || '').replace(/\/$/, '') + customerFilePath(fileId, token);
}

function asciiAt(bytes, offset, length) {
  let s = '';
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function startsWithAscii(bytes, text) {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

function latinHead(bytes, max) {
  return asciiAt(bytes, 0, Math.min(bytes.length, max));
}

const MP4_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'avc3', 'mp71', 'dash', 'MSNV', 'ndas', 'XAVC', 'mmp4', 'mp4v']);

function ftypBrands(bytes) {
  if (bytes.length < 12) return null;
  if (asciiAt(bytes, 4, 4) !== 'ftyp') return null;
  const box = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
  const end = Math.min(bytes.length, box >= 16 ? box : 32);
  const brands = [];
  for (let i = 8; i + 4 <= end; i += 4) {
    if (i === 12) continue;
    brands.push(asciiAt(bytes, i, 4));
  }
  return brands;
}

function sniffVideo(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    if (latinHead(bytes, 4096).includes('webm')) return { type: 'video/webm', ext: 'webm', family: 'video' };
    return null;
  }
  const brands = ftypBrands(bytes);
  if (!brands) return null;
  if (brands.some((b) => b === 'qt  ')) return { type: 'video/quicktime', ext: 'mov', family: 'video' };
  if (brands.some((b) => MP4_BRANDS.has(b) || b.trim() === 'M4V')) return { type: 'video/mp4', ext: 'mp4', family: 'video' };
  return null;
}

function sniffSvg(bytes) {
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const n = Math.min(bytes.length, SNIFF_BYTES);
  let text = '';
  for (let i = start; i < n; i++) {
    if (bytes[i] === 0) return null;
    text += String.fromCharCode(bytes[i]);
  }
  const trimmed = text.trimStart().toLowerCase();
  if (!trimmed.startsWith('<svg') && !trimmed.startsWith('<?xml')) return null;
  if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html') || trimmed.startsWith('<script')) return null;
  if (!/<svg[\s>]/.test(trimmed)) return null;
  if (/<script|javascript:|\bon[a-z]+\s*=/.test(trimmed)) return null;
  return { type: 'image/svg+xml', ext: 'svg', family: 'vector' };
}

// Magic bytes only. `filename` is a hint solely for PDF-based Illustrator files, whose distinguishing
// bytes often sit past the header. A non-PDF is never accepted as AI because of its name.
export function sniffUpload(bytes, filename) {
  if (!bytes || bytes.length < 4) return null;
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return { type: 'image/png', ext: 'png', family: 'raster' };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg', family: 'raster' };
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) {
    return { type: 'image/gif', ext: 'gif', family: 'raster' };
  }
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return { type: 'image/webp', ext: 'webp', family: 'raster' };
  }
  if (b[0] === 0xc5 && b[1] === 0xd0 && b[2] === 0xd3 && b[3] === 0xc6) return { type: 'application/postscript', ext: 'eps', family: 'vector' };
  if (startsWithAscii(b, '%!PS')) {
    const head = latinHead(b, 2048);
    if (head.includes('EPSF')) return { type: 'application/postscript', ext: 'eps', family: 'vector' };
    return { type: 'application/postscript', ext: 'ai', family: 'vector' };
  }
  if (startsWithAscii(b, '%PDF-')) {
    const head = latinHead(b, Math.min(b.length, 65536));
    const namedAi = typeof filename === 'string' && /\.ai$/i.test(filename.trim());
    if (/Adobe Illustrator|AIPrivateData/i.test(head) || namedAi) return { type: 'application/postscript', ext: 'ai', family: 'vector' };
    return { type: 'application/pdf', ext: 'pdf', family: 'pdf' };
  }
  const video = sniffVideo(b);
  if (video) return video;
  return sniffSvg(b);
}

function positiveSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 200000 || height > 200000) return null;
  return { width, height };
}

function u16be(b, i) {
  return (b[i] << 8) | b[i + 1];
}

function u32be(b, i) {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

export function imageSize(bytes, ext) {
  if (!bytes || bytes.length < 10) return null;
  if (ext === 'png') {
    if (bytes.length < 24 || asciiAt(bytes, 12, 4) !== 'IHDR') return null;
    return positiveSize(u32be(bytes, 16), u32be(bytes, 20));
  }
  if (ext === 'gif') return positiveSize(bytes[6] | (bytes[7] << 8), bytes[8] | (bytes[9] << 8));
  if (ext === 'webp') return webpSize(bytes);
  if (ext === 'jpg') return jpegSize(bytes);
  return null;
}

function webpSize(b) {
  if (b.length < 30 || asciiAt(b, 8, 4) !== 'WEBP') return null;
  const tag = asciiAt(b, 12, 4);
  if (tag === 'VP8X' && b.length >= 30) {
    return positiveSize(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
  }
  if (tag === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return positiveSize((b[26] | (b[27] << 8)) & 0x3fff, (b[28] | (b[29] << 8)) & 0x3fff);
  }
  if (tag === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return positiveSize((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return null;
}

function jpegSize(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1];
    if (marker === 0x00 || marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    if (i + 4 > b.length) return null;
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 >= b.length) return null;
      return positiveSize(u16be(b, i + 7), u16be(b, i + 5));
    }
    i += 2 + len;
  }
  return null;
}

function trimNum(n) {
  const rounded = Math.round(n * 100) / 100;
  return String(rounded);
}

function unitWord(raw) {
  const u = String(raw || '').toLowerCase();
  if (u === 'ft' || u === 'feet' || u === 'foot') return 'ft';
  if (u === 'in' || u === 'inch' || u === 'inches') return 'in';
  return '';
}

// The ordered print size, when the line-item name states one. Feet for small banner and tent sizes
// (3x6, 10x10). Inches when either side is 12 or more (18x24, 33x81) or the name says inches.
// Returns null when the name has no width and height, so dpi is not guessed.
export function orderedPrintSize(items) {
  const re = /(\d+(?:\.\d+)?)\s*(ft|feet|foot|in|inch|inches)?\s*[x×]\s*(\d+(?:\.\d+)?)\s*(ft|feet|foot|in|inch|inches)?/i;
  let best = null;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.sku === 'shipping' || typeof it.name !== 'string') continue;
    const m = re.exec(it.name);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[3]);
    if (!(a > 0 && b > 0 && a < 500 && b < 500)) continue;
    let unit = unitWord(m[2] || m[4]);
    if (!unit) {
      if (a >= 12 || b >= 12) unit = 'in';
      else if (a <= 10 && b <= 10 && /banner|backdrop|tent|canopy|step and repeat|senior night|christmas/i.test(it.name)) unit = 'ft';
      else continue;
    }
    const widthIn = unit === 'ft' ? a * 12 : a;
    const heightIn = unit === 'ft' ? b * 12 : b;
    const area = widthIn * heightIn;
    if (best && area <= best.area) continue;
    const label = unit === 'ft' ? trimNum(a) + ' ft × ' + trimNum(b) + ' ft' : trimNum(a) + ' in × ' + trimNum(b) + ' in';
    best = { widthIn, heightIn, label, area };
  }
  if (!best) return null;
  return { widthIn: best.widthIn, heightIn: best.heightIn, label: best.label };
}

// dpi at the ordered size. The better of the two orientations is used, so a portrait file is not
// flagged just because the line item is written landscape.
export function estimateDpi(pxW, pxH, size) {
  if (!pxW || !pxH || !size || !size.widthIn || !size.heightIn) return null;
  const fit = (pw, ph, iw, ih) => Math.min(pw / iw, ph / ih);
  const dpi = Math.max(fit(pxW, pxH, size.widthIn, size.heightIn), fit(pxW, pxH, size.heightIn, size.widthIn));
  if (!Number.isFinite(dpi) || dpi <= 0) return null;
  return Math.round(dpi);
}

export function dpiText(file) {
  if (!file || !file.width || !file.height) return '';
  let text = file.width + ' × ' + file.height + ' px';
  if (file.dpi != null && file.print_label) {
    text += ', ' + (file.dpi < 1 ? 'under 1' : 'about ' + file.dpi) + ' dpi at ' + file.print_label;
  }
  if (file.low_dpi) text += '. Under 150 dpi at the ordered size, so it may look soft when printed.';
  return text;
}

export function capForRole(role) {
  if (role === 'video' || role === 'proof_video') return MAX_VIDEO_BYTES;
  if (role === 'art') return MAX_ART_BYTES;
  return 0;
}

export function roleAllows(role, sniffed) {
  if (!sniffed) return false;
  if (role === 'proof_video') return sniffed.ext === 'mp4' || sniffed.ext === 'webm';
  if (role === 'video') return sniffed.family === 'video';
  if (role === 'art') return sniffed.family === 'raster' || sniffed.family === 'vector' || sniffed.family === 'pdf';
  return false;
}

export function cleanUploadName(name) {
  return (
    String(name || 'file')
      .replace(/^.*[/\\]/, '')
      .replace(/[\x00-\x1f\x7f"]/g, '')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 120) || 'file'
  );
}

export function sanitizeFilename(name, ext) {
  const base = String(name || '')
    .replace(/^.*[/\\]/, '')
    .replace(/[\x00-\x1f\x7f"]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80);
  const stem = (base.replace(/\.[^.]+$/, '') || 'file').replace(/[^A-Za-z0-9._ -]+/g, '') || 'file';
  const safeExt = /^[a-z0-9]{2,5}$/.test(ext || '') ? ext : 'bin';
  return stem.slice(0, 60) + '.' + safeExt;
}

function sizeError(role, bytes) {
  const cap = capForRole(role);
  if (!cap) return 'Unknown file kind.';
  if (!Number.isFinite(bytes) || bytes < 1) return 'That file is empty.';
  if (bytes > cap) {
    if (role === 'art') return 'Art files must be 50 MB or smaller.';
    return 'Videos must be 100 MB or smaller.';
  }
  return null;
}

function partCount(bytes) {
  return Math.max(1, Math.ceil(bytes / PART_SIZE));
}

function expectedPartLength(declared, partNumber) {
  const total = partCount(declared);
  if (partNumber < 1 || partNumber > total) return 0;
  if (partNumber < total) return PART_SIZE;
  const rem = declared % PART_SIZE;
  return rem === 0 ? PART_SIZE : rem;
}

async function fileCount(db, orderId) {
  const row = await one(db, 'SELECT COUNT(*) AS n FROM order_files WHERE order_id = ?', [orderId]);
  return row ? row.n : 0;
}

async function measure(order, header, sniffed) {
  let width = null;
  let height = null;
  let dpi = null;
  let low = 0;
  let label = '';
  if (sniffed.family === 'raster') {
    const dim = imageSize(header, sniffed.ext);
    if (dim) {
      width = dim.width;
      height = dim.height;
      let items = [];
      try {
        items = JSON.parse(order.line_items_json);
      } catch (_) {
        items = [];
      }
      const print = orderedPrintSize(items);
      if (print) {
        label = print.label;
        dpi = estimateDpi(width, height, print);
        if (dpi != null && dpi < LOW_DPI) low = 1;
      }
    }
  }
  return { width, height, dpi, low, label };
}

function publicFile(row) {
  if (!row) return null;
  return {
    id: row.id,
    order_id: row.order_id,
    message_id: row.message_id || null,
    proof_version: row.proof_version || null,
    author: row.author,
    role: row.role,
    filename: row.filename,
    content_type: row.content_type,
    ext: row.ext,
    family: row.family,
    bytes: row.bytes,
    width: row.width || null,
    height: row.height || null,
    dpi: row.dpi == null ? null : row.dpi,
    low_dpi: !!row.low_dpi,
    print_label: row.print_label || '',
    dpi_text: dpiText(row),
    created_at: row.created_at,
  };
}

async function insertFile(db, row) {
  await run(
    db,
    'INSERT INTO order_files (id, order_id, message_id, proof_version, author, role, r2_key, filename, content_type, ext, family, bytes, width, height, dpi, low_dpi, print_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.order_id, null, null, row.author, row.role, row.r2_key, row.filename, row.content_type, row.ext, row.family, row.bytes, row.width, row.height, row.dpi, row.low, row.label, row.created_at]
  );
  return publicFile(await one(db, 'SELECT * FROM order_files WHERE id = ?', [row.id]));
}

async function removeObject(bucket, key) {
  try {
    await bucket.delete([key]);
  } catch (_) {
    try {
      await bucket.delete(key);
    } catch (__) {
      console.error('order file cleanup failed');
    }
  }
}

export async function listOrderFiles(db, orderId) {
  const rows = await all(db, 'SELECT * FROM order_files WHERE order_id = ? ORDER BY created_at, id', [orderId]);
  return rows.map(publicFile);
}

export async function getOrderFile(db, id) {
  if (!ID_RE.test(id || '')) return null;
  return one(db, 'SELECT * FROM order_files WHERE id = ?', [id]);
}

// Videos an admin attached to the proof or to a message. Unlinked uploads (no proof version and no
// message yet) stay off the customer page.
export function inlineProofVideos(files) {
  return (files || []).filter((f) => {
    if (!f || f.author !== 'admin') return false;
    if (f.ext !== 'mp4' && f.ext !== 'webm') return false;
    if (f.role === 'proof_video') return !!(f.proof_version || f.message_id);
    return f.role === 'video' && !!f.message_id;
  });
}

export function normalizeRole(raw, author) {
  const role = typeof raw === 'string' ? raw.trim() : '';
  if (role === 'proof_video') return author === 'admin' ? 'proof_video' : '';
  if (role === 'video' || role === 'art') return role;
  return '';
}

export async function startUpload(db, env, { order, author, filename, bytes, role, now }) {
  const chosen = role || (/\.(mp4|mov|webm)$/i.test(filename || '') ? 'video' : 'art');
  if (chosen !== 'art' && chosen !== 'video' && chosen !== 'proof_video') return { error: 'Unknown file kind.', status: 400 };
  if (chosen === 'proof_video' && author !== 'admin') return { error: 'Unknown file kind.', status: 400 };
  const declared = Number(bytes);
  const tooBig = sizeError(chosen, declared);
  if (tooBig) return { error: tooBig, status: 400 };
  if (!Number.isInteger(declared)) return { error: 'File size must be a whole number of bytes.', status: 400 };
  if ((await fileCount(db, order.id)) >= MAX_FILES_PER_ORDER) return { error: 'This order already has the maximum number of files.', status: 400 };
  const got = uploadBucket(env);
  if (got.error) return { error: storageError(author), status: 503 };
  if (author === 'customer') {
    const cutoff = new Date(now.getTime() - UPLOAD_RATE_WINDOW_MS).toISOString();
    const recent = await one(db, "SELECT COUNT(*) AS n FROM order_upload_sessions WHERE order_id = ? AND author = 'customer' AND created_at > ?", [order.id, cutoff]);
    if (recent && recent.n >= UPLOAD_RATE_MAX) return { error: 'Please wait a bit before uploading another file.', status: 429 };
  }
  await abortExpired(db, got.bucket, order.id, now);
  const id = newFileId();
  const key = uploadObjectKey(id);
  let uploadId = '';
  try {
    const mpu = await got.bucket.createMultipartUpload(key, { httpMetadata: { contentType: 'application/octet-stream' } });
    uploadId = mpu.uploadId;
  } catch (_) {
    console.error('order upload start failed');
    return { error: storageError(author), status: 503 };
  }
  if (!uploadId) return { error: storageError(author), status: 503 };
  await run(
    db,
    'INSERT INTO order_upload_sessions (id, order_id, author, role, r2_key, r2_upload_id, filename, declared_bytes, part_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, order.id, author, chosen, key, uploadId, cleanUploadName(filename), declared, PART_SIZE, nowIso(now)]
  );
  log('order_upload_started', { order: order.id, author, role: chosen, bytes: declared });
  return { upload_id: id, part_size: PART_SIZE, part_count: partCount(declared), role: chosen };
}

async function abortExpired(db, bucket, orderId, now) {
  const cutoff = new Date(now.getTime() - SESSION_TTL_MS).toISOString();
  const old = await all(db, 'SELECT id, r2_key, r2_upload_id FROM order_upload_sessions WHERE order_id = ? AND created_at < ?', [orderId, cutoff]);
  for (const session of old) {
    try {
      await bucket.resumeMultipartUpload(session.r2_key, session.r2_upload_id).abort();
    } catch (_) {
      /* already gone */
    }
    await run(db, 'DELETE FROM order_upload_parts WHERE upload_id = ?', [session.id]);
    await run(db, 'DELETE FROM order_upload_sessions WHERE id = ?', [session.id]);
  }
}

async function loadSession(db, order, author, uploadId) {
  if (!ID_RE.test(uploadId || '')) return null;
  const session = await one(db, "SELECT * FROM order_upload_sessions WHERE id = ? AND order_id = ? AND author = ? AND r2_upload_id != ''", [uploadId, order.id, author]);
  return session;
}

export async function readLimitedBody(request, max) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return { error: 'That upload part is too large.', status: 413 };
  if (!request.body || typeof request.body.getReader !== 'function') {
    try {
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength > max) return { error: 'That upload part is too large.', status: 413 };
      if (bytes.byteLength < 1) return { error: 'That file is empty.', status: 400 };
      return { bytes };
    } catch (_) {
      return { error: 'Upload could not be read.', status: 400 };
    }
  }
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > max) {
        reader.cancel().catch(() => {});
        return { error: 'That upload part is too large.', status: 413 };
      }
      chunks.push(part.value);
    }
  } catch (_) {
    return { error: 'Upload could not be read.', status: 400 };
  }
  if (size < 1) return { error: 'That file is empty.', status: 400 };
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes };
}

export async function putUploadPart(db, env, { order, author, uploadId, partNumber, request }) {
  const session = await loadSession(db, order, author, uploadId);
  if (!session) return { error: 'This upload is no longer available.', status: 404 };
  const part = Number(partNumber);
  const expected = expectedPartLength(session.declared_bytes, part);
  if (!expected) return { error: 'That part number is not part of this upload.', status: 400 };
  const body = await readLimitedBody(request, PART_SIZE);
  if (body.error) return body;
  if (body.bytes.byteLength !== expected) return { error: 'That upload part is the wrong size.', status: 400 };
  const got = uploadBucket(env);
  if (got.error) return { error: storageError(author), status: 503 };
  let etag = '';
  try {
    const uploaded = await got.bucket.resumeMultipartUpload(session.r2_key, session.r2_upload_id).uploadPart(part, body.bytes);
    etag = uploaded && uploaded.etag ? String(uploaded.etag) : '';
  } catch (_) {
    console.error('order upload part failed');
    return { error: storageError(author), status: 503 };
  }
  if (!etag) return { error: storageError(author), status: 503 };
  await run(db, 'INSERT OR REPLACE INTO order_upload_parts (upload_id, part_number, etag, bytes) VALUES (?, ?, ?, ?)', [session.id, part, etag, body.bytes.byteLength]);
  return { ok: true, part_number: part, etag };
}

async function closeSession(db, id) {
  await run(db, 'DELETE FROM order_upload_parts WHERE upload_id = ?', [id]);
  await run(db, "UPDATE order_upload_sessions SET r2_upload_id = '' WHERE id = ?", [id]);
}

export async function completeUpload(db, env, { order, author, uploadId, now }) {
  const session = await loadSession(db, order, author, uploadId);
  if (!session) return { error: 'This upload is no longer available.', status: 404 };
  const total = partCount(session.declared_bytes);
  const parts = await all(db, 'SELECT part_number, etag, bytes FROM order_upload_parts WHERE upload_id = ? ORDER BY part_number', [session.id]);
  if (parts.length !== total || parts.some((p, i) => p.part_number !== i + 1 || p.bytes !== expectedPartLength(session.declared_bytes, p.part_number))) {
    return { error: 'The upload is incomplete. Please try again.', status: 400 };
  }
  const got = uploadBucket(env);
  if (got.error) return { error: storageError(author), status: 503 };
  const bucket = got.bucket;
  try {
    await bucket.resumeMultipartUpload(session.r2_key, session.r2_upload_id).complete(parts.map((p) => ({ partNumber: p.part_number, etag: p.etag })));
  } catch (_) {
    console.error('order upload complete failed');
    return { error: storageError(author), status: 503 };
  }
  const finished = await finishStoredObject(db, bucket, {
    id: session.id,
    key: session.r2_key,
    order,
    author,
    role: session.role,
    filename: session.filename,
    bytes: session.declared_bytes,
    now,
  });
  await closeSession(db, session.id);
  return finished;
}

async function finishStoredObject(db, bucket, spec) {
  let object;
  try {
    object = await bucket.get(spec.key, { range: { offset: 0, length: Math.min(spec.bytes, SNIFF_BYTES) } });
  } catch (_) {
    await removeObject(bucket, spec.key);
    return { error: storageError(spec.author), status: 503 };
  }
  if (!object) {
    await removeObject(bucket, spec.key);
    return { error: storageError(spec.author), status: 503 };
  }
  const fullSize = typeof object.size === 'number' ? object.size : spec.bytes;
  if (fullSize !== spec.bytes) {
    if (object.body && typeof object.body.cancel === 'function') object.body.cancel().catch(() => {});
    await removeObject(bucket, spec.key);
    return { error: 'The stored file size did not match the upload.', status: 400 };
  }
  let header;
  try {
    header = new Uint8Array(await new Response(object.body).arrayBuffer());
  } catch (_) {
    await removeObject(bucket, spec.key);
    return { error: storageError(spec.author), status: 503 };
  }
  const sniffed = sniffUpload(header, spec.filename);
  if (!roleAllows(spec.role, sniffed)) {
    await removeObject(bucket, spec.key);
    const proofVideo = spec.role === 'proof_video';
    return { error: proofVideo ? 'A proof walkaround must be an MP4 or WebM video.' : typeError(spec.author), status: 400 };
  }
  const measured = await measure(spec.order, header, sniffed);
  const file = await insertFile(db, {
    id: spec.id,
    order_id: spec.order.id,
    author: spec.author,
    role: spec.role,
    r2_key: spec.key,
    filename: sanitizeFilename(spec.filename, sniffed.ext),
    content_type: sniffed.type,
    ext: sniffed.ext,
    family: sniffed.family,
    bytes: spec.bytes,
    width: measured.width,
    height: measured.height,
    dpi: measured.dpi,
    low: measured.low,
    label: measured.label,
    created_at: nowIso(spec.now),
  });
  log('order_file_stored', { order: spec.order.id, author: spec.author, ext: sniffed.ext, bytes: spec.bytes, role: spec.role });
  return { file };
}

// One-shot store for a file that already fits in a single Pages request (8 MB). Larger files use
// startUpload / putUploadPart / completeUpload.
export async function storeWholeFile(db, env, { order, author, filename, bytes, role, now }) {
  const header = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const sniffed = sniffUpload(header, filename);
  const chosen = role || (sniffed && sniffed.family === 'video' ? 'video' : 'art');
  if (chosen === 'proof_video' && author !== 'admin') return { error: 'Unknown file kind.', status: 400 };
  if (!sniffed || !roleAllows(chosen, sniffed)) return { error: chosen === 'proof_video' ? 'A proof walkaround must be an MP4 or WebM video.' : typeError(author), status: 400 };
  const tooBig = sizeError(chosen, header.byteLength);
  if (tooBig) return { error: tooBig, status: 400 };
  if (header.byteLength > PART_SIZE) return { error: 'That file has to be uploaded in parts.', status: 413 };
  if ((await fileCount(db, order.id)) >= MAX_FILES_PER_ORDER) return { error: 'This order already has the maximum number of files.', status: 400 };
  const got = uploadBucket(env);
  if (got.error) return { error: storageError(author), status: 503 };
  const id = newFileId();
  const key = uploadObjectKey(id);
  try {
    await got.bucket.put(key, header, { httpMetadata: { contentType: 'application/octet-stream' } });
  } catch (_) {
    console.error('order file store failed');
    return { error: storageError(author), status: 503 };
  }
  return finishStoredObject(db, got.bucket, {
    id,
    key,
    order,
    author,
    role: chosen,
    filename,
    bytes: header.byteLength,
    now,
  });
}

export async function linkProofVideo(db, order, fileId, version) {
  if (!ID_RE.test(String(fileId || ''))) return { error: 'That proof video was not found.' };
  const file = await one(db, 'SELECT * FROM order_files WHERE id = ? AND order_id = ?', [String(fileId), order.id]);
  if (!file || file.author !== 'admin' || file.role !== 'proof_video') return { error: 'That proof video was not found.' };
  if (file.ext !== 'mp4' && file.ext !== 'webm') return { error: 'A proof walkaround must be an MP4 or WebM video.' };
  await run(db, 'UPDATE order_files SET proof_version = ? WHERE id = ?', [version, file.id]);
  file.proof_version = version;
  return { file: publicFile(file) };
}

export async function filesByIds(db, orderId, ids) {
  const out = [];
  for (const id of ids) {
    if (!ID_RE.test(id)) return { error: 'That file is not available to attach.', status: 400 };
    const file = await one(db, 'SELECT * FROM order_files WHERE id = ? AND order_id = ?', [id, orderId]);
    if (!file) return { error: 'That file is not available to attach.', status: 400 };
    out.push(file);
  }
  return { files: out };
}

export async function claimFiles(db, orderId, author, messageId, ids) {
  for (const id of ids) {
    const res = await run(db, 'UPDATE order_files SET message_id = ? WHERE id = ? AND order_id = ? AND author = ? AND message_id IS NULL', [messageId, id, orderId, author]);
    if (changes(res) !== 1) return false;
  }
  return true;
}

export async function releaseFiles(db, messageId) {
  await run(db, 'UPDATE order_files SET message_id = NULL WHERE message_id = ?', [messageId]);
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || size < 1) return { error: true };
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if ((start !== null && !Number.isInteger(start)) || (end !== null && !Number.isInteger(end))) return { error: true };
  if (start === null && end === null) return { error: true };
  if (start === null) {
    if (end < 1) return { error: true };
    const len = Math.min(end, size);
    start = size - len;
    end = size - 1;
  } else if (start >= size) return { error: true };
  else if (end === null || end >= size) end = size - 1;
  if (start > end) return { error: true };
  return { start, end, length: end - start + 1 };
}

function downloadName(file) {
  const name = sanitizeFilename(file.filename, file.ext);
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return { name, ascii };
}

function serveHeaders(file, extra) {
  const force = DOWNLOAD_EXT.has(file.ext) || /svg|html|xml|postscript|illustrator/i.test(file.content_type || '');
  const names = downloadName(file);
  const headers = Object.assign({}, PRIVATE_HEADERS, extra, {
    'Content-Type': force ? 'application/octet-stream' : file.content_type,
    'Content-Disposition': (force ? 'attachment' : 'inline') + '; filename="' + names.ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(names.name),
    'Accept-Ranges': 'bytes',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  return headers;
}

export function notFoundFile() {
  return new Response('Not found', { status: 404, headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, PRIVATE_HEADERS) });
}

function unavailableFile() {
  return new Response('This file is temporarily unavailable.', { status: 503, headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, PRIVATE_HEADERS) });
}

// GET and HEAD. A file id alone is not enough: the caller needs the order token or the admin bearer token.
export async function serveOrderFile(request, env, rawId) {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: Object.assign({ Allow: 'GET, HEAD' }, PRIVATE_HEADERS) });
  }
  const bearer = /^Bearer\s+\S+/i.test(request.headers.get('Authorization') || '');
  if (bearer) {
    const denied = await adminGuard(request, env);
    if (denied) return denied;
  }
  const id = typeof rawId === 'string' ? rawId : '';
  if (!ID_RE.test(id)) return notFoundFile();
  let db;
  try {
    db = await getDb(env);
  } catch (_) {
    return unavailableFile();
  }
  const file = await getOrderFile(db, id);
  if (!file) return notFoundFile();
  if (!bearer) {
    const url = new URL(request.url);
    const token = url.searchParams.get('token') || request.headers.get('X-Order-Token') || '';
    if (!TOKEN_RE.test(token)) return notFoundFile();
    const order = await getOrderById(db, file.order_id);
    if (!order || !(await safeEqual(token, order.token))) return notFoundFile();
  }
  const bucket = env && env.ORDER_PROOFS;
  if (!bucket || typeof bucket.get !== 'function') return unavailableFile();
  const got = { bucket };
  let described;
  try {
    described = typeof got.bucket.head === 'function' ? await got.bucket.head(file.r2_key) : await got.bucket.get(file.r2_key);
  } catch (_) {
    console.error('order file read failed');
    return unavailableFile();
  }
  if (!described) return notFoundFile();
  if (described.body && typeof described.body.cancel === 'function') described.body.cancel().catch(() => {});
  const size = typeof described.size === 'number' ? described.size : file.bytes;
  const rangeHeader = method === 'GET' ? request.headers.get('Range') : '';
  let range = null;
  if (rangeHeader) {
    range = parseRange(rangeHeader, size);
    if (range.error) {
      return new Response(null, { status: 416, headers: serveHeaders(file, { 'Content-Range': 'bytes */' + size }) });
    }
  }
  if (method === 'HEAD') {
    const headers = serveHeaders(file, { 'Content-Length': String(size) });
    return new Response(null, { status: 200, headers });
  }
  let object;
  try {
    object = await got.bucket.get(file.r2_key, range ? { range: { offset: range.start, length: range.length } } : undefined);
  } catch (_) {
    console.error('order file read failed');
    return unavailableFile();
  }
  if (!object || !object.body) return notFoundFile();
  const headers = serveHeaders(
    file,
    range
      ? { 'Content-Length': String(range.length), 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size }
      : { 'Content-Length': String(size) }
  );
  return new Response(object.body, { status: range ? 206 : 200, headers });
}
