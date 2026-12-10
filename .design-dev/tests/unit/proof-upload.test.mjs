// Admin proof uploads: magic bytes, R2 key, public read, the proof page and the proof email.
// No network. The bucket is an in-memory fake. Pasted https links still work with no bucket at all.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as adminOrders from '../../../functions/api/admin/orders.js';
import * as adminProof from '../../../functions/api/admin/orders/[id]/proof.js';
import * as adminUpload from '../../../functions/api/admin/orders/[id]/proof-file.js';
import * as proofFile from '../../../functions/proof-files/[id]/[name].js';
import * as proofDir from '../../../functions/proof-files/[id].js';
import * as proofIndex from '../../../functions/proof-files/index.js';
import * as proofRoute from '../../../functions/proof/[token].js';
import { sniffProof, proofSizeError, ownProofPath, storeProofUploads, PROOF_TYPE_MESSAGE, MAX_PROOF_BYTES } from '../../../functions/_lib/proof-files.js';
import { sha256Hex } from '../../../functions/_lib/util.js';
import { NOW, BASE, PNG, PROOF_URL, PROOF_URL_2, makeEnv, installFetch, adminReq } from './orders-helpers.mjs';

const ITEMS = [{ sku: 'banner-13oz-3x6', quantity: 1 }];
let env;
let net;

beforeEach(() => {
  env = makeEnv();
  net = installFetch();
});
afterEach(() => net.restore());

function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, options) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
      objects.set(key, { bytes, options });
    },
    async get(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        body: new Response(obj.bytes).body,
        httpMetadata: (obj.options && obj.options.httpMetadata) || {},
        size: obj.bytes.byteLength,
        httpEtag: '"etag"',
      };
    },
    async head(key) {
      const full = await this.get(key);
      if (!full) return null;
      full.body.cancel();
      return { httpMetadata: full.httpMetadata, size: full.size, httpEtag: full.httpEtag };
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
  };
}

const one = (sql, ...p) => env.DB.sqlite.prepare(sql).get(...p);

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
  return body;
}

function uploadReq(path, file, fields, token) {
  const fd = new FormData();
  if (file) fd.append('file', file);
  for (const [k, v] of Object.entries(fields || {})) fd.append(k, v);
  const headers = {};
  if (token !== null) headers.Authorization = 'Bearer ' + (token || env.ADMIN_TOKEN);
  return new Request(BASE + path, { method: 'POST', headers, body: fd });
}

const pngFile = (name) => new File([PNG], name || 'My Proof.PNG', { type: 'image/png' });

function bytesOf(kind) {
  if (kind === 'png') return PNG;
  if (kind === 'jpeg') return Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);
  if (kind === 'gif') return Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00);
  if (kind === 'gif87') return Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00);
  if (kind === 'pdf') return Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34);
  const webp = new Uint8Array(12);
  webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  return webp;
}

function pathOf(url) {
  const m = /\/proof-files\/([0-9a-f]{32})\/([^/?#]+)$/.exec(url);
  assert.ok(m, url);
  return { id: m[1], name: decodeURIComponent(m[2]) };
}

test('magic bytes accept png, jpeg, gif, webp and pdf, and reject everything else', () => {
  assert.equal(sniffProof(bytesOf('png')).type, 'image/png');
  assert.equal(sniffProof(bytesOf('jpeg')).ext, 'jpg');
  assert.equal(sniffProof(bytesOf('gif')).type, 'image/gif');
  assert.equal(sniffProof(bytesOf('gif87')).type, 'image/gif');
  assert.equal(sniffProof(bytesOf('webp')).type, 'image/webp');
  assert.equal(sniffProof(bytesOf('pdf')).type, 'application/pdf');
  const wave = new Uint8Array(12);
  wave.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
  assert.equal(sniffProof(wave), null);
  assert.equal(sniffProof(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffProof(Uint8Array.of(0xff, 0xd8)), null);
  assert.equal(proofSizeError(0), 'proof file is empty');
  assert.equal(proofSizeError(MAX_PROOF_BYTES), null);
  assert.match(proofSizeError(MAX_PROOF_BYTES + 1), /20 MB/);
});

test('a declared image type whose bytes are not that image is refused', async () => {
  net.images['https://proofs.example.com/fake.png'] = { type: 'image/png', bytes: new TextEncoder().encode('<html></html>') };
  const res = await adminOrders.onRequestPost({
    request: adminReq('POST', '/api/admin/orders', {
      customer_email: 'a@example.com',
      line_items: ITEMS,
      proof_image_url: 'https://proofs.example.com/fake.png',
    }),
    env,
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.match(body.error, /png, jpeg/);
  assert.match(body.error, /do not match/);
  assert.equal(one('SELECT COUNT(*) AS n FROM orders').n, 0);
});

test('a pasted pdf link shows a PDF button on the proof page and a link in the email', async () => {
  const pdf = bytesOf('pdf');
  net.images['https://proofs.example.com/proof.pdf'] = { type: 'application/pdf', bytes: pdf };
  const res = await adminOrders.onRequestPost({
    request: adminReq('POST', '/api/admin/orders', {
      customer_email: 'a@example.com',
      customer_name: 'Pat',
      line_items: ITEMS,
      proof_image_url: 'https://proofs.example.com/proof.pdf',
    }),
    env,
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  const token = body.proof_url.split('/').pop();
  const page = await (await proofRoute.onRequestGet({ request: new Request(body.proof_url), env, params: { token } })).text();
  assert.match(page, /Open your proof \(PDF\)/);
  assert.ok(!page.includes('<img src="https://proofs.example.com/proof.pdf"'));
  const mail = net.brevo.at(-1).body;
  assert.match(mail.htmlContent, /Open your proof \(PDF\)/);
  assert.ok(mail.htmlContent.includes('https://proofs.example.com/proof.pdf'));
  assert.ok(!mail.htmlContent.includes('<img src="https://proofs.example.com/proof.pdf"'));
  assert.ok(mail.textContent.includes('https://proofs.example.com/proof.pdf'));
});

test('pasting a link still sends a proof when the R2 binding is missing', async () => {
  const { order_id: id } = await createOrder();
  assert.equal(env.ORDER_PROOFS, undefined);
  const res = await adminProof.onRequestPost({
    request: adminReq('POST', '/x', { proof_image_url: PROOF_URL_2, proof_note: 'second' }),
    env,
    params: { id },
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(JSON.parse(one('SELECT files_json FROM proofs ORDER BY version DESC LIMIT 1').files_json)[0].url, PROOF_URL_2);
});

test('multipart with only a pasted link does not need the bucket', async () => {
  const { order_id: id } = await createOrder();
  const res = await adminProof.onRequestPost({
    request: uploadReq('/api/admin/orders/' + id + '/proof', null, { proof_image_url: PROOF_URL, proof_note: 'from the form' }),
    env,
    params: { id },
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const row = one('SELECT note, files_json FROM proofs ORDER BY version DESC LIMIT 1');
  assert.equal(row.note, 'from the form');
  assert.equal(JSON.parse(row.files_json)[0].url, PROOF_URL);
});

test('uploading a file stores an unguessable key, serves it, and the proof page and email show it', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const created = await createOrder();
  const id = created.order_id;
  const before = net.brevo.length;
  const res = await adminProof.onRequestPost({
    request: uploadReq('/api/admin/orders/' + id + '/proof', pngFile(), { proof_note: 'Check the phone' }),
    env,
    params: { id },
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const url = body.proof_image_urls[0];
  assert.match(url, new RegExp('^' + BASE + '/proof-files/[0-9a-f]{32}/' + id + '\\.png$'));
  assert.ok(!url.includes('My%20Proof') && !url.includes('My Proof'), 'the original file name is not in the URL');
  const { id: fileId, name } = pathOf(url);
  assert.equal(env.ORDER_PROOFS.objects.size, 1);
  const key = [...env.ORDER_PROOFS.objects.keys()][0];
  assert.equal(key, 'order-proofs/' + fileId + '/' + name);
  assert.equal(env.ORDER_PROOFS.objects.get(key).options.httpMetadata.contentType, 'image/png');

  const stored = JSON.parse(one('SELECT note, files_json, proof_hash FROM proofs ORDER BY version DESC LIMIT 1').files_json);
  const proofRow = one('SELECT note, proof_hash FROM proofs ORDER BY version DESC LIMIT 1');
  assert.equal(proofRow.note, 'Check the phone');
  assert.equal(proofRow.proof_hash, await sha256Hex(PNG));
  assert.deepEqual(Object.keys(stored[0]).sort(), ['bytes', 'content_type', 'sha256', 'url']);
  assert.equal(typeof stored[0].bytes, 'number');
  assert.equal(stored[0].bytes, PNG.byteLength);
  assert.equal(stored[0].content_type, 'image/png');

  const pub = await proofFile.onRequest({ request: new Request(url), env, params: { id: fileId, name } });
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('Content-Type'), 'image/png');
  assert.equal(pub.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(pub.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(pub.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(pub.headers.get('Content-Disposition'), 'inline; filename="' + name + '"');
  assert.deepEqual(new Uint8Array(await pub.arrayBuffer()), PNG);

  const head = await proofFile.onRequest({ request: new Request(url, { method: 'HEAD' }), env, params: { id: fileId, name } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'image/png');
  assert.equal(await head.text(), '');

  const again = await proofFile.onRequest({
    request: new Request(url, { headers: { 'If-None-Match': pub.headers.get('ETag') } }),
    env,
    params: { id: fileId, name },
  });
  assert.equal(again.status, 304);

  const token = created.proof_url.split('/').pop();
  const page = await (await proofRoute.onRequestGet({ request: new Request(created.proof_url), env, params: { token } })).text();
  assert.ok(page.includes('<img src="' + url + '"'), 'the proof page shows the hosted image');
  const mail = net.brevo.slice(before).find((m) => /proof is ready/.test(m.body.subject));
  assert.ok(mail.body.htmlContent.includes('<img src="' + url + '"'));
  assert.ok(mail.body.htmlContent.includes(created.proof_url));
  assert.ok(mail.body.textContent.includes(url));
  assert.doesNotMatch(page + mail.body.htmlContent + mail.body.textContent, /Veracity|ORDER_PROOFS|gss-proofs/);
});

test('the upload endpoint returns a URL that the JSON proof call can use without fetching it', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const { order_id: id } = await createOrder();
  const up = await adminUpload.onRequestPost({
    request: uploadReq('/api/admin/orders/' + id + '/proof-file', pngFile('second.png')),
    env,
    params: { id },
    now: NOW,
  });
  const uploaded = await up.json();
  assert.equal(up.status, 201, JSON.stringify(uploaded));
  assert.match(uploaded.proof_image_url, /\/proof-files\/[0-9a-f]{32}\//);
  const sent = await adminProof.onRequestPost({
    request: adminReq('POST', '/x', { proof_image_url: uploaded.proof_image_url }),
    env,
    params: { id },
    now: NOW,
  });
  const body = await sent.json();
  assert.equal(sent.status, 200, JSON.stringify(body));
  assert.equal(JSON.parse(one('SELECT files_json FROM proofs ORDER BY version DESC LIMIT 1').files_json)[0].sha256, await sha256Hex(PNG));
});

test('a missing binding refuses the upload and still explains what to add', async () => {
  const { order_id: id } = await createOrder();
  const res = await adminUpload.onRequestPost({
    request: uploadReq('/api/admin/orders/' + id + '/proof-file', pngFile()),
    env,
    params: { id },
    now: NOW,
  });
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.match(body.error, /ORDER_PROOFS/);
  assert.match(body.error, /gss-proofs/);
  assert.match(body.error, /PROOFS bucket is separate/);
  const pub = await proofFile.onRequest({
    request: new Request(BASE + '/proof-files/' + 'ab'.repeat(16) + '/' + id + '.png'),
    env,
    params: { id: 'ab'.repeat(16), name: id + '.png' },
  });
  assert.equal(pub.status, 503);
  const pubText = await pub.text();
  assert.match(pubText, /temporarily unavailable/);
  assert.doesNotMatch(pubText, /ORDER_PROOFS|gss-proofs/);
});

test('uploads are refused without the admin token, for an unknown order, for a bad file, and when too many', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const { order_id: id } = await createOrder();
  const noToken = await adminUpload.onRequestPost({
    request: uploadReq('/x', pngFile(), {}, null),
    env,
    params: { id },
    now: NOW,
  });
  assert.equal(noToken.status, 401);
  const missing = await adminUpload.onRequestPost({
    request: uploadReq('/x', pngFile()),
    env,
    params: { id: 'GS-AAAAAAAA' },
    now: NOW,
  });
  assert.equal(missing.status, 404);
  const fake = await adminProof.onRequestPost({
    request: uploadReq('/x', new File([new TextEncoder().encode('not an image')], 'x.png', { type: 'image/png' })),
    env,
    params: { id },
    now: NOW,
  });
  const fakeBody = await fake.json();
  assert.equal(fake.status, 400);
  assert.equal(fakeBody.error, PROOF_TYPE_MESSAGE);
  const fd = new FormData();
  for (let i = 0; i < 7; i++) fd.append('file', pngFile('n' + i + '.png'));
  const many = await adminProof.onRequestPost({
    request: new Request(BASE + '/x', { method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN }, body: fd }),
    env,
    params: { id },
    now: NOW,
  });
  assert.equal(many.status, 400);
  assert.match((await many.json()).error, /at most 6/);
  assert.equal(env.ORDER_PROOFS.objects.size, 0);
});

test('a failed send deletes the object it just stored', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const { order_id: id } = await createOrder();
  env.DB.sqlite.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(id);
  const res = await adminProof.onRequestPost({
    request: uploadReq('/x', pngFile()),
    env,
    params: { id },
    now: NOW,
  });
  assert.equal(res.status, 409);
  assert.equal(env.ORDER_PROOFS.objects.size, 0);
});

test('jpeg, webp, gif and pdf uploads are served as that type', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const { order_id: id } = await createOrder();
  const kinds = [
    ['jpeg', 'image/jpeg', '.jpg'],
    ['webp', 'image/webp', '.webp'],
    ['gif', 'image/gif', '.gif'],
    ['pdf', 'application/pdf', '.pdf'],
  ];
  for (const [kind, type, ext] of kinds) {
    const up = await adminUpload.onRequestPost({
      request: uploadReq('/x', new File([bytesOf(kind)], 'proof.' + kind, { type: 'application/octet-stream' })),
      env,
      params: { id },
      now: NOW,
    });
    const body = await up.json();
    assert.equal(up.status, 201, kind + ' ' + JSON.stringify(body));
    assert.ok(body.proof_image_url.endsWith(id + ext), kind);
    assert.equal(body.content_type, type);
    const parts = pathOf(body.proof_image_url);
    const pub = await proofFile.onRequest({ request: new Request(body.proof_image_url), env, params: parts });
    assert.equal(pub.status, 200, kind);
    assert.equal(pub.headers.get('Content-Type'), type, kind);
  }
});

test('two uploads of the same order get different ids', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const { order_id: id } = await createOrder();
  const a = await (await adminUpload.onRequestPost({ request: uploadReq('/x', pngFile()), env, params: { id }, now: NOW })).json();
  const b = await (await adminUpload.onRequestPost({ request: uploadReq('/x', pngFile()), env, params: { id }, now: NOW })).json();
  assert.notEqual(a.proof_image_url, b.proof_image_url);
  assert.equal(pathOf(a.proof_image_url).name, pathOf(b.proof_image_url).name);
});

test('there is no listing, and a bad or missing path is a 404', async () => {
  env.ORDER_PROOFS = fakeBucket();
  const index = await proofIndex.onRequest({ request: new Request(BASE + '/proof-files') });
  const dir = await proofDir.onRequest({ request: new Request(BASE + '/proof-files/abc'), params: { id: 'abc' } });
  assert.equal(index.status, 404);
  assert.equal(dir.status, 404);
  assert.equal(await index.text(), 'Not found');
  assert.equal(await dir.text(), 'Not found');
  const id = 'ab'.repeat(16);
  const post = await proofFile.onRequest({
    request: new Request(BASE + '/proof-files/' + id + '/GS-AAAAAAAA.png', { method: 'POST' }),
    env,
    params: { id, name: 'GS-AAAAAAAA.png' },
  });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD');
  const missing = await proofFile.onRequest({
    request: new Request(BASE + '/proof-files/' + id + '/GS-AAAAAAAA.png'),
    env,
    params: { id, name: 'GS-AAAAAAAA.png' },
  });
  assert.equal(missing.status, 404);
  const sneak = await proofFile.onRequest({
    request: new Request(BASE + '/proof-files/' + id + '/..%2Fsecret.png'),
    env,
    params: { id, name: '../secret.png' },
  });
  assert.equal(sneak.status, 404);
  assert.equal(ownProofPath('https://proofs.example.com/proof-files/' + id + '/GS-AAAAAAAA.png', env), null);
  assert.deepEqual(ownProofPath(BASE + '/proof-files/' + id + '/GS-AAAAAAAA.png', env), { id, name: 'GS-AAAAAAAA.png' });
});

test('an oversized declared body is refused before the form is parsed, and an oversized file is not read', async () => {
  let parsed = false;
  const huge = {
    headers: { get: (n) => (n.toLowerCase() === 'content-length' ? String(MAX_PROOF_BYTES + 1024 * 1024) : null) },
    async formData() {
      parsed = true;
      return null;
    },
  };
  const early = await storeProofUploads(huge, { ORDER_PROOFS: fakeBucket() }, { id: 'GS-AAAAAAAA' });
  assert.equal(parsed, false);
  assert.match(early.error, /20 MB/);
  let read = false;
  const bigFile = {
    size: MAX_PROOF_BYTES + 1,
    async arrayBuffer() {
      read = true;
      return new ArrayBuffer(0);
    },
  };
  const late = await storeProofUploads(
    {
      headers: { get: () => null },
      async formData() {
        return { getAll: (name) => (name === 'file' ? [bigFile] : []), get: () => '' };
      },
    },
    { ORDER_PROOFS: fakeBucket() },
    { id: 'GS-AAAAAAAA' }
  );
  assert.equal(read, false);
  assert.match(late.error, /20 MB/);
});

test('the admin page has a file picker, a drop target, a preview, and still posts a pasted link as JSON', () => {
  const html = readFileSync(new URL('../../../admin/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../../admin/admin.js', import.meta.url), 'utf8');
  assert.match(html, /id="p-file"/);
  assert.match(html, /id="p-drop"/);
  assert.match(html, /id="p-preview"/);
  assert.match(html, /id="p-url"/);
  assert.match(html, /Send the proof/);
  assert.doesNotMatch(html, /<input[^>]*id="p-url"[^>]*required/);
  assert.match(js, /new FormData\(\)/);
  assert.match(js, /new DataTransfer\(\)/);
  assert.match(js, /proof_image_url: url/);
  assert.match(js, /\$\('p-order'\)\.value = o\.id/);
  const lib = readFileSync(new URL('../../../functions/_lib/proof-files.js', import.meta.url), 'utf8');
  assert.doesNotMatch(lib, /\.list\s*\(/);
  assert.doesNotMatch(lib + html + js, /Veracity/);
});
