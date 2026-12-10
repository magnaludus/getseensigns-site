// Order messages, customer file uploads, and admin walkaround videos.
// No network. D1 is node:sqlite. The R2 binding is an in-memory fake. Brevo is the shared fetch fake.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as proofRoute from '../../../functions/proof/[token].js';
import * as orderRoute from '../../../functions/order/[token].js';
import * as adminOrders from '../../../functions/api/admin/orders.js';
import * as adminMessage from '../../../functions/api/admin/orders/[id]/messages.js';
import * as adminStart from '../../../functions/api/admin/orders/[id]/uploads.js';
import * as adminPart from '../../../functions/api/admin/orders/[id]/uploads/[uploadId]/[part].js';
import * as adminComplete from '../../../functions/api/admin/orders/[id]/uploads/[uploadId]/complete.js';
import * as adminProof from '../../../functions/api/admin/orders/[id]/proof.js';
import * as custStart from '../../../functions/api/orders/[token]/uploads.js';
import * as custPart from '../../../functions/api/orders/[token]/uploads/[uploadId]/[part].js';
import * as custComplete from '../../../functions/api/orders/[token]/uploads/[uploadId]/complete.js';
import * as fileRoute from '../../../functions/order-files/[id].js';
import * as fileIndex from '../../../functions/order-files/index.js';
import { sniffUpload, imageSize, orderedPrintSize, estimateDpi, dpiText, PART_SIZE, MAX_ART_BYTES, LOW_DPI } from '../../../functions/_lib/order-files.js';
import { MAX_MESSAGE_CHARS, MESSAGE_RATE_MAX } from '../../../functions/_lib/order-messages.js';
import { NOW, BASE, PNG, PROOF_URL, makeEnv, installFetch, adminReq, formReq } from './orders-helpers.mjs';

const ITEMS = [{ sku: 'banner-13oz-3x6', quantity: 1 }];
let env;
let net;

beforeEach(() => {
  env = makeEnv();
  env.ORDER_PROOFS = fakeBucket();
  net = installFetch();
});
afterEach(() => net.restore());

function fakeBucket() {
  const objects = new Map();
  const uploads = new Map();
  let n = 0;
  const bucket = {
    objects,
    async put(key, body, options) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
      objects.set(key, { bytes, options });
    },
    async get(key, opts) {
      const obj = objects.get(key);
      if (!obj) return null;
      let start = 0;
      let end = obj.bytes.byteLength;
      if (opts && opts.range) {
        start = opts.range.offset || 0;
        end = Math.min(obj.bytes.byteLength, start + opts.range.length);
      }
      const slice = obj.bytes.subarray(start, end);
      return { body: new Response(slice).body, size: obj.bytes.byteLength, httpEtag: '"e"' };
    },
    async head(key) {
      const full = await this.get(key);
      if (!full) return null;
      if (full.body && full.body.cancel) full.body.cancel();
      return { size: full.size, httpEtag: full.httpEtag };
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    async createMultipartUpload(key, options) {
      const uploadId = 'up-' + (++n);
      uploads.set(key + '\0' + uploadId, { parts: new Map(), options });
      return session(key, uploadId);
    },
    resumeMultipartUpload(key, uploadId) {
      return session(key, uploadId);
    },
  };
  function session(key, uploadId) {
    const id = key + '\0' + uploadId;
    return {
      key,
      uploadId,
      async uploadPart(partNumber, value) {
        const rec = uploads.get(id);
        if (!rec) throw new Error('missing upload');
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer());
        rec.parts.set(partNumber, bytes);
        return { partNumber, etag: 'etag-' + partNumber };
      },
      async complete(parts) {
        const rec = uploads.get(id);
        if (!rec) throw new Error('missing upload');
        const ordered = parts.slice().sort((a, b) => a.partNumber - b.partNumber);
        let size = 0;
        for (const p of ordered) size += rec.parts.get(p.partNumber).byteLength;
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const p of ordered) {
          const chunk = rec.parts.get(p.partNumber);
          bytes.set(chunk, at);
          at += chunk.byteLength;
        }
        objects.set(key, { bytes, options: rec.options });
        uploads.delete(id);
        return { key, size };
      },
      async abort() {
        uploads.delete(id);
      },
    };
  }
  return bucket;
}

const one = (sql, ...p) => env.DB.sqlite.prepare(sql).get(...p);

function pngSized(width, height) {
  const b = new Uint8Array(26);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  b[16] = (width >>> 24) & 255;
  b[17] = (width >>> 16) & 255;
  b[18] = (width >>> 8) & 255;
  b[19] = width & 255;
  b[20] = (height >>> 24) & 255;
  b[21] = (height >>> 16) & 255;
  b[22] = (height >>> 8) & 255;
  b[23] = height & 255;
  return b;
}

function ftyp(brand) {
  const b = new Uint8Array(16);
  b.set([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70]);
  for (let i = 0; i < 4; i++) b[8 + i] = brand.charCodeAt(i);
  return b;
}

const webm = () => Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x77, 0x65, 0x62, 0x6d]);
const svg = (inner) => new TextEncoder().encode(inner || '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

async function createOrder() {
  const res = await adminOrders.onRequestPost({
    request: adminReq('POST', '/api/admin/orders', {
      customer_email: 'Pat@Example.com',
      customer_name: 'Pat Customer',
      line_items: ITEMS,
      proof_image_url: PROOF_URL,
    }),
    env,
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  const row = one('SELECT token FROM orders WHERE id = ?', body.order_id);
  return { id: body.order_id, token: row.token, proof_url: body.proof_url };
}

async function uploadBytes({ who, id, token, bytes, filename, role }) {
  const admin = who === 'admin';
  const startPath = admin ? '/api/admin/orders/' + id + '/uploads' : '/api/orders/' + token + '/uploads';
  const params = admin ? { id } : { token };
  const startMod = admin ? adminStart : custStart;
  const partMod = admin ? adminPart : custPart;
  const doneMod = admin ? adminComplete : custComplete;
  const headers = { 'Content-Type': 'application/json' };
  if (admin) headers.Authorization = 'Bearer ' + env.ADMIN_TOKEN;
  const startedRes = await startMod.onRequestPost({
    request: new Request(BASE + startPath, { method: 'POST', headers, body: JSON.stringify({ filename, bytes: bytes.byteLength, role }) }),
    env,
    params,
    now: NOW,
  });
  const started = await startedRes.json();
  assert.equal(startedRes.status, 200, JSON.stringify(started));
  assert.equal(started.part_size, PART_SIZE);
  const uploadId = started.upload_id;
  for (let i = 0; i < started.part_count; i++) {
    const slice = bytes.subarray(i * PART_SIZE, Math.min(bytes.byteLength, (i + 1) * PART_SIZE));
    const partParams = Object.assign({}, params, { uploadId, part: String(i + 1) });
    const partHeaders = {};
    if (admin) partHeaders.Authorization = 'Bearer ' + env.ADMIN_TOKEN;
    const partRes = await partMod.onRequestPut({
      request: new Request(BASE + startPath + '/' + uploadId + '/' + (i + 1), { method: 'PUT', headers: partHeaders, body: slice }),
      env,
      params: partParams,
      now: NOW,
    });
    const partBody = await partRes.json();
    assert.equal(partRes.status, 200, JSON.stringify(partBody));
  }
  const doneHeaders = {};
  if (admin) doneHeaders.Authorization = 'Bearer ' + env.ADMIN_TOKEN;
  const doneRes = await doneMod.onRequestPost({
    request: new Request(BASE + startPath + '/' + uploadId + '/complete', { method: 'POST', headers: doneHeaders }),
    env,
    params: Object.assign({}, params, { uploadId }),
    now: NOW,
  });
  const done = await doneRes.json();
  assert.equal(doneRes.status, 200, JSON.stringify(done));
  assert.ok(done.file.id);
  assert.equal(env.ORDER_PROOFS.objects.has('order-uploads/' + done.file.id), true);
  assert.equal([...env.ORDER_PROOFS.objects.keys()].some((key) => key.startsWith('order-proofs/')), false);
  return done.file;
}

test('magic bytes accept art and video, and reject html', () => {
  assert.equal(sniffUpload(PNG).ext, 'png');
  assert.equal(sniffUpload(pngSized(5400, 10800)).type, 'image/png');
  assert.equal(sniffUpload(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)).ext, 'jpg');
  assert.equal(sniffUpload(Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d)).ext, 'pdf');
  assert.equal(sniffUpload(svg()).ext, 'svg');
  assert.equal(sniffUpload(svg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniffUpload(new TextEncoder().encode('<!DOCTYPE html><html></html>')), null);
  assert.equal(sniffUpload(new TextEncoder().encode('%!PS-Adobe-3.0 EPSF-3.0\n')).ext, 'eps');
  assert.equal(sniffUpload(new TextEncoder().encode('%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator\n')).ext, 'ai');
  assert.equal(sniffUpload(new TextEncoder().encode('%PDF-1.6\n'), 'Logo.ai').ext, 'ai');
  assert.equal(sniffUpload(new TextEncoder().encode('%PDF-1.6\n'), 'logo.png').ext, 'pdf');
  assert.equal(sniffUpload(ftyp('isom')).ext, 'mp4');
  assert.equal(sniffUpload(ftyp('qt  ')).ext, 'mov');
  assert.equal(sniffUpload(webm()).ext, 'webm');
  assert.equal(sniffUpload(new TextEncoder().encode('hello world')), null);
  assert.deepEqual(imageSize(pngSized(5400, 10800), 'png'), { width: 5400, height: 10800 });
  assert.deepEqual(imageSize(PNG, 'png'), { width: 1, height: 1 });
});

test('dpi uses the ordered size and flags under 150, including a rotated file', () => {
  const banner = orderedPrintSize([{ sku: 'banner-13oz-3x6', name: 'Vinyl Banner (13 oz 3x6)' }]);
  assert.deepEqual(banner, { widthIn: 36, heightIn: 72, label: '3 ft × 6 ft' });
  assert.equal(orderedPrintSize([{ name: 'Retractable Banner Stand (33x81)' }]).label, '33 in × 81 in');
  assert.equal(orderedPrintSize([{ name: 'Real Estate Sign (18x24 coroplast)' }]).widthIn, 18);
  assert.equal(orderedPrintSize([{ name: 'Canopy Tent 10x10 (Standard)' }]).label, '10 ft × 10 ft');
  assert.equal(orderedPrintSize([{ sku: 'shipping', name: 'Shipping' }, { name: 'Bulk Yard Signs (1-sided 5-pack)' }]), null);
  const sharp = { width: 5400, height: 10800, dpi: estimateDpi(5400, 10800, banner), low_dpi: 0, print_label: banner.label };
  assert.equal(sharp.dpi, 150);
  assert.equal(dpiText(sharp).includes('Under 150'), false);
  const soft = { width: 100, height: 200, dpi: estimateDpi(100, 200, banner), low_dpi: 1, print_label: banner.label };
  assert.ok(soft.dpi < LOW_DPI);
  assert.match(dpiText(soft), /100 × 200 px/);
  assert.match(dpiText(soft), /3 ft × 6 ft/);
  assert.match(dpiText(soft), /Under 150 dpi/);
  assert.equal(estimateDpi(10800, 5400, banner), 150);
  assert.equal(MAX_ART_BYTES, 50 * 1024 * 1024);
});

test('a customer message is escaped, emailed to the shop, and rate-limited', async () => {
  const { id, token } = await createOrder();
  const nasty = '<script>alert(1)</script> & "quotes"';
  const res = await proofRoute.onRequestPost({
    request: formReq('/proof/' + token, { action: 'message', body: nasty }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('Location'), /\/proof\/.+\?message=sent#messages$/);
  const page = await (await proofRoute.onRequestGet({ request: new Request(BASE + '/proof/' + token + '?message=sent'), env, params: { token } })).text();
  assert.match(page, /Message sent/);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/);
  assert.match(page, /id="message-form"/);
  assert.match(page, /src="\/assets\/order\/thread.js"/);
  const mail = net.brevo.at(-1).body;
  assert.equal(mail.to[0].email, 'sales@getseensignsco.com');
  assert.equal(mail.replyTo.email, 'pat@example.com');
  assert.match(mail.htmlContent, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(mail.htmlContent, /<script>alert/);
  assert.equal(one('SELECT author, body FROM order_messages WHERE order_id = ?', id).author, 'customer');
  for (let i = 0; i < MESSAGE_RATE_MAX - 1; i++) {
    const again = await proofRoute.onRequestPost({
      request: formReq('/proof/' + token, { action: 'message', body: 'Note ' + i }),
      env,
      params: { token },
      now: NOW,
    });
    assert.equal(again.status, 303, 'message ' + i);
  }
  const limited = await proofRoute.onRequestPost({
    request: formReq('/proof/' + token, { action: 'message', body: 'too many' }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(limited.status, 429);
  const limitedPage = await limited.text();
  assert.match(limitedPage, /Please wait a bit/);
  assert.equal(one('SELECT COUNT(*) AS n FROM order_messages WHERE order_id = ?', id).n, MESSAGE_RATE_MAX);
  const huge = await orderRoute.onRequestPost({
    request: formReq('/order/' + token, { action: 'message', body: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(huge.status, 400);
  assert.match(await huge.text(), /2000 characters/);
});

test('customer art is private, shows dimensions and low dpi, and svg is a forced download', async () => {
  const { id, token } = await createOrder();
  const other = await createOrder();
  const art = await uploadBytes({ who: 'customer', id, token, bytes: pngSized(100, 200), filename: 'Logo.PNG', role: 'art' });
  assert.equal(art.ext, 'png');
  assert.equal(art.width, 100);
  assert.equal(art.height, 200);
  assert.equal(art.low_dpi, true);
  assert.match(art.dpi_text, /Under 150 dpi/);
  assert.match(art.dpi_text, /3 ft × 6 ft/);
  const posted = await orderRoute.onRequestPost({
    request: formReq('/order/' + token, { action: 'message', body: 'Logo attached', file_id: art.id }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(posted.status, 303);
  const page = await (await orderRoute.onRequestGet({ request: new Request(BASE + '/order/' + token), env, params: { token } })).text();
  assert.match(page, /100 × 200 px/);
  assert.match(page, /Under 150 dpi/);
  assert.match(page, new RegExp('/order-files/' + art.id + '\\?token='));
  const bare = await fileRoute.onRequest({ request: new Request(BASE + '/order-files/' + art.id), env, params: { id: art.id } });
  assert.equal(bare.status, 404);
  const wrong = await fileRoute.onRequest({ request: new Request(BASE + '/order-files/' + art.id + '?token=' + other.token), env, params: { id: art.id } });
  assert.equal(wrong.status, 404);
  const ok = await fileRoute.onRequest({ request: new Request(BASE + '/order-files/' + art.id + '?token=' + token), env, params: { id: art.id } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Content-Type'), 'image/png');
  assert.equal(ok.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(ok.headers.get('Content-Disposition'), /^inline;/);
  assert.match(ok.headers.get('Cache-Control'), /private/);
  const adminGet = await fileRoute.onRequest({
    request: new Request(BASE + '/order-files/' + art.id, { headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN } }),
    env,
    params: { id: art.id },
  });
  assert.equal(adminGet.status, 200);
  const drawing = await uploadBytes({ who: 'customer', id, token, bytes: svg(), filename: 'mark.svg', role: 'art' });
  const svgRes = await fileRoute.onRequest({ request: new Request(BASE + '/order-files/' + drawing.id + '?token=' + token), env, params: { id: drawing.id } });
  assert.equal(svgRes.headers.get('Content-Type'), 'application/octet-stream');
  assert.match(svgRes.headers.get('Content-Disposition'), /^attachment;/);
  assert.equal(svgRes.headers.get('X-Content-Type-Options'), 'nosniff');
  const svgPage = await (await proofRoute.onRequestGet({ request: new Request(BASE + '/proof/' + token), env, params: { token } })).text();
  assert.doesNotMatch(svgPage, new RegExp('<img[^>]+' + drawing.id));
  assert.equal((await fileIndex.onRequest()).status, 404);
  const htmlBytes = new TextEncoder().encode('<html><body>nope</body></html>');
  const refused = await custStart.onRequestPost({
    request: new Request(BASE + '/api/orders/' + token + '/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'page.html', bytes: htmlBytes.byteLength, role: 'art' }),
    }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(refused.status, 200);
  const started = await refused.json();
  const part = await custPart.onRequestPut({
    request: new Request(BASE + '/x', { method: 'PUT', body: htmlBytes }),
    env,
    params: { token, uploadId: started.upload_id, part: '1' },
    now: NOW,
  });
  assert.equal(part.status, 200);
  const done = await custComplete.onRequestPost({
    request: new Request(BASE + '/x', { method: 'POST' }),
    env,
    params: { token, uploadId: started.upload_id },
    now: NOW,
  });
  const doneBody = await done.json();
  assert.equal(done.status, 400);
  assert.match(doneBody.error, /not allowed/);
  assert.equal(env.ORDER_PROOFS.objects.has('order-uploads/' + started.upload_id), false);
});

test('an admin walkaround plays on the proof page and is linked in the email, and approve still works', async () => {
  const { id, token } = await createOrder();
  const video = await uploadBytes({ who: 'admin', id, token, bytes: ftyp('isom'), filename: 'walk.mp4', role: 'proof_video' });
  assert.equal(video.ext, 'mp4');
  const movStart = await adminStart.onRequestPost({
    request: adminReq('POST', '/x', { filename: 'clip.mov', bytes: 16, role: 'proof_video' }),
    env,
    params: { id },
    now: NOW,
  });
  const movStarted = await movStart.json();
  assert.equal(movStart.status, 200, JSON.stringify(movStarted));
  const movPart = await adminPart.onRequestPut({
    request: new Request(BASE + '/x', { method: 'PUT', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN }, body: ftyp('qt  ') }),
    env,
    params: { id, uploadId: movStarted.upload_id, part: '1' },
    now: NOW,
  });
  assert.equal(movPart.status, 200);
  const movDone = await adminComplete.onRequestPost({
    request: new Request(BASE + '/x', { method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN } }),
    env,
    params: { id, uploadId: movStarted.upload_id },
    now: NOW,
  });
  const movBody = await movDone.json();
  assert.equal(movDone.status, 400);
  assert.match(movBody.error, /MP4 or WebM/);
  const proof = await adminProof.onRequestPost({
    request: adminReq('POST', '/x', { proof_image_url: PROOF_URL, proof_video_id: video.id }),
    env,
    params: { id },
    now: NOW,
  });
  const proofBody = await proof.json();
  assert.equal(proof.status, 200, JSON.stringify(proofBody));
  assert.match(proofBody.proof_video_url, /\/order-files\/[0-9a-f]{32}\?token=/);
  const customerMail = net.brevo.filter((m) => m.body.to[0].email === 'pat@example.com').at(-1).body;
  assert.match(customerMail.htmlContent, /Watch the video/);
  assert.match(customerMail.textContent, /Watch the video: https:\/\/getseensignsco\.com\/order-files\//);
  assert.doesNotMatch(customerMail.htmlContent, /<video/);
  const page = await (await proofRoute.onRequestGet({ request: new Request(BASE + '/proof/' + token), env, params: { token } })).text();
  assert.match(page, /<video controls playsinline/);
  assert.match(page, /src="\/order-files\/[0-9a-f]{32}\?token=/);
  assert.match(page, /Approve and continue to payment/);
  const ranged = await fileRoute.onRequest({
    request: new Request(BASE + proofBody.proof_video_url, { headers: { Range: 'bytes=0-3' } }),
    env,
    params: { id: video.id },
  });
  assert.equal(ranged.status, 206);
  assert.match(ranged.headers.get('Content-Range'), /^bytes 0-3\//);
  assert.equal(ranged.headers.get('Content-Type'), 'video/mp4');
  assert.equal(ranged.headers.get('X-Content-Type-Options'), 'nosniff');
  const msg = await adminMessage.onRequestPost({
    request: adminReq('POST', '/x', { body: 'Look at the <b>phone</b> number', file_ids: [] }),
    env,
    params: { id },
    now: NOW,
  });
  const msgBody = await msg.json();
  assert.equal(msg.status, 200, JSON.stringify(msgBody));
  assert.equal(msgBody.email.sent, true);
  const note = net.brevo.at(-1).body;
  assert.equal(note.to[0].email, 'pat@example.com');
  assert.match(note.htmlContent, /&lt;b&gt;phone&lt;\/b&gt;/);
  assert.match(note.htmlContent, new RegExp('/proof/' + token));
  const after = await (await proofRoute.onRequestGet({ request: new Request(BASE + '/proof/' + token), env, params: { token } })).text();
  assert.match(after, /Get Seen Signs/);
  assert.match(after, /&lt;b&gt;phone&lt;\/b&gt;/);
  assert.doesNotMatch(after, /<b>phone<\/b>/);
  const hash = /name="terms_hash" value="([0-9a-f]+)"/.exec(after);
  const version = /name="proof_version" value="(\d+)"/.exec(after);
  assert.ok(hash && version);
  const approved = await proofRoute.onRequestPost({
    request: formReq('/proof/' + token, { action: 'approve', proof_version: version[1], customer_name: 'Pat Customer', agree: 'yes', terms_hash: hash[1] }),
    env,
    params: { token },
    now: NOW,
  });
  assert.equal(approved.status, 303);
  assert.match(approved.headers.get('Location'), /^https:\/\/checkout\.stripe\.com\//);
});

test('a short part is refused and a missing bucket does not take the file', async () => {
  const { id, token } = await createOrder();
  const startedRes = await custStart.onRequestPost({
    request: new Request(BASE + '/api/orders/' + token + '/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'logo.png', bytes: 100, role: 'art' }),
    }),
    env,
    params: { token },
    now: NOW,
  });
  const started = await startedRes.json();
  const part = await custPart.onRequestPut({
    request: new Request(BASE + '/x', { method: 'PUT', body: PNG }),
    env,
    params: { token, uploadId: started.upload_id, part: '1' },
    now: NOW,
  });
  assert.equal(part.status, 400);
  assert.match((await part.json()).error, /wrong size/);
  const noBucket = Object.assign({}, env);
  delete noBucket.ORDER_PROOFS;
  const denied = await custStart.onRequestPost({
    request: new Request(BASE + '/api/orders/' + token + '/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'logo.png', bytes: 100, role: 'art' }),
    }),
    env: noBucket,
    params: { token },
    now: NOW,
  });
  const deniedBody = await denied.json();
  assert.equal(denied.status, 503);
  assert.doesNotMatch(deniedBody.error, /gss-proofs|ORDER_PROOFS/);
  assert.equal(one('SELECT id FROM orders WHERE id = ?', id).id, id);
});
