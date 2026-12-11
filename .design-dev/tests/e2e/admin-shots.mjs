// Local dashboard with seeded orders, then phone and desktop screenshots.
// Not part of the browser suite (that glob is *.spec.mjs). Run: node tests/e2e/admin-shots.mjs
import { createServer } from 'node:http';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createSign, generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { getDb } from '../../../functions/_lib/db.js';
import { periodStarts } from '../../../functions/_lib/admin-dashboard.js';
import { makeEnv } from '../unit/orders-helpers.mjs';
import * as sessionRoute from '../../../functions/api/admin/session.js';
import * as overviewRoute from '../../../functions/api/admin/overview.js';
import * as ordersRoute from '../../../functions/api/admin/orders.js';
import * as detailRoute from '../../../functions/api/admin/orders/[id].js';
import * as proofRoute from '../../../functions/api/admin/orders/[id]/proof.js';
import * as trackingRoute from '../../../functions/api/admin/orders/[id]/tracking.js';
import * as deliveredRoute from '../../../functions/api/admin/orders/[id]/delivered.js';
import * as reviewRoute from '../../../functions/api/admin/orders/[id]/review-request.js';
import * as messagesRoute from '../../../functions/api/admin/orders/[id]/messages.js';
import * as signupsRoute from '../../../functions/api/admin/email-signups.js';
import * as quotesRoute from '../../../functions/api/admin/quote-requests.js';

const root = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const outDir = process.env.ADMIN_SHOTS_DIR || '/opt/cursor/artifacts/admin-dashboard';
const NOW = new Date('2026-12-11T18:00:00.000Z');
const AUD = 'aud-shot-0123456789';
const HOST = 'shotteam.cloudflareaccess.com';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' });

function b64url(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buf.toString('base64url');
}

function accessJwt(now) {
  const sec = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', kid: 'shot', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: 'https://' + HOST,
    aud: AUD,
    email: 'sales@getseensignsco.com',
    exp: sec + 3600,
    nbf: sec - 30,
    iat: sec,
  }));
  const data = header + '.' + payload;
  const sig = createSign('RSA-SHA256').update(data).sign(privateKey);
  return data + '.' + b64url(sig);
}

const JWT = accessJwt(NOW);
const env = makeEnv({
  CF_ACCESS_TEAM_DOMAIN: 'shotteam',
  CF_ACCESS_AUD: AUD,
  ADMIN_EMAILS: 'sales@getseensignsco.com',
});

globalThis.fetch = async (url) => {
  if (String(url) === 'https://' + HOST + '/cdn-cgi/access/certs') {
    return Response.json({ keys: [{ kid: 'shot', kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] });
  }
  return new Response('not found', { status: 404 });
};

const PROOF = '/assets/img/p-11-christmas-family-banner-sm.webp';
const banner = (qty, name) => JSON.stringify([{ sku: 'banner-13oz-3x6', name, quantity: qty, unit_amount_cents: qty === 1 ? 7900 : 7900, description: qty > 1 ? 'Grommets every 2 feet' : '' }]);

async function seed() {
  const periods = periodStarts(NOW);
  const db = await getDb(env);
  const add = (row) => db.prepare(
    'INSERT INTO orders (id, token, customer_email, customer_name, status, line_items_json, subtotal_cents, amount_total_cents, paid_at, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(row.id, row.token, row.email, row.name, row.status, row.items, row.subtotal, row.total, row.paid || null, row.notes || '', row.created, row.updated || row.created).run();
  await add({ id: 'GS-NEW00001', token: 'tok-new-0001-abcdefghij', email: 'avery@example.com', name: 'Avery Cole', status: 'awaiting_proof', items: banner(1, '8 ft fitted table throw'), subtotal: 17900, total: null, created: '2026-12-10T15:00:00.000Z', notes: 'Logo is in the files they sent.' });
  await add({ id: 'GS-SENT0001', token: 'tok-sent-001-abcdefghij', email: 'jordan@example.com', name: 'Jordan Hale', status: 'proof_sent', items: banner(2, '3x6 vinyl banner'), subtotal: 15800, total: null, created: '2026-12-08T15:00:00.000Z', notes: 'Check the phone number on both banners.' });
  await add({ id: 'GS-REV00001', token: 'tok-rev-0001-abcdefghij', email: 'sam@example.com', name: 'Sam Rivera', status: 'revision_requested', items: banner(1, 'Feather flag'), subtotal: 14900, total: null, created: '2026-12-07T15:00:00.000Z' });
  await add({ id: 'GS-APPR0001', token: 'tok-appr-001-abcdefghij', email: 'riley@example.com', name: 'Riley Chen', status: 'approved', items: banner(1, 'Yard signs, 5 pack'), subtotal: 8900, total: null, created: '2026-12-06T15:00:00.000Z' });
  await add({ id: 'GS-PAYD0001', token: 'tok-pay-0001-abcdefghij', email: 'morgan@example.com', name: 'Morgan Blake', status: 'paid', items: banner(1, 'Retractable banner'), subtotal: 24900, total: 26700, paid: periods.weekStart, created: '2026-12-09T15:00:00.000Z' });
  await add({ id: 'GS-PAYD0002', token: 'tok-pay-0002-abcdefghij', email: 'casey@example.com', name: 'Casey Nguyen', status: 'paid', items: banner(1, '10x10 canopy, standard'), subtotal: 59900, total: 64000, paid: periods.monthStart, created: '2026-12-02T15:00:00.000Z' });
  await add({ id: 'GS-TRACK001', token: 'tok-track-01-abcdefghij', email: 'quinn@example.com', name: 'Quinn Harper', status: 'shipped', items: banner(1, 'Car magnet pair'), subtotal: 9900, total: 10600, paid: '2026-11-20T15:00:00.000Z', created: '2026-11-18T15:00:00.000Z' });
  await add({ id: 'GS-DROP0001', token: 'tok-drop-001-abcdefghij', email: 'drew@example.com', name: 'Drew Patel', status: 'shipped', items: banner(1, 'Hard hat decals'), subtotal: 7900, total: 8400, paid: '2026-11-02T15:00:00.000Z', created: '2026-10-28T15:00:00.000Z' });
  const proof = (version, note, at) => db.prepare(
    'INSERT INTO proofs (order_id, version, files_json, proof_hash, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind('GS-SENT0001', version, JSON.stringify([{ url: PROOF, content_type: 'image/webp', sha256: 'abc', bytes: 48000 }]), 'abc', note, at).run();
  await proof(1, 'First look. Phone number is the small line.', '2026-12-08T18:00:00.000Z');
  await proof(2, 'Phone number enlarged.', '2026-12-09T16:00:00.000Z');
  await db.prepare("INSERT INTO order_messages (order_id, author, body, created_at) VALUES ('GS-SENT0001', 'admin', ?, ?)").bind('First proof is up. Tell me if the phone number needs to be larger.', '2026-12-08T18:05:00.000Z').run();
  await db.prepare("INSERT INTO order_messages (order_id, author, body, created_at) VALUES ('GS-SENT0001', 'customer', ?, ?)").bind('Can the phone number be bigger? The address can stay.', '2026-12-09T14:00:00.000Z').run();
  await db.prepare("INSERT INTO order_files (id, order_id, author, role, r2_key, filename, content_type, ext, family, bytes, width, height, dpi, low_dpi, print_label, created_at) VALUES ('filelogo01', 'GS-SENT0001', 'customer', 'art', 'order-uploads/filelogo01', 'logo.png', 'image/png', 'png', 'image', 24000, 800, 400, 96, 1, '3x6 banner', ?)").bind('2026-12-08T15:10:00.000Z').run();
  await db.prepare("INSERT INTO design_proof_requests (ref, created_at, updated_at, status, mode, customer_name, customer_email, request_json, files_json) VALUES ('GS-SENT0001', ?, ?, 'received', 'upload', 'Jordan Hale', 'jordan@example.com', ?, '[]')").bind('2026-12-08T15:00:00.000Z', '2026-12-08T15:00:00.000Z', JSON.stringify({ name: 'Jordan Hale', email: 'jordan@example.com', phone: '(334) 555-0100', eventDate: '2026-12-20', notes: 'Grommets on the long sides.' })).run();
  await db.prepare("INSERT INTO shipments (order_id, carrier, tracking_number, tracking_url, created_at) VALUES ('GS-PAYD0002', 'UPS', '1Z999AA10123456784', 'https://www.ups.com/track?tracknum=1Z999AA10123456784', '2026-12-04T15:00:00.000Z')").run();
  await db.prepare("INSERT INTO shipments (order_id, carrier, tracking_number, created_at) VALUES ('GS-TRACK001', 'USPS', '9400111899223197428490', '2026-11-22T15:00:00.000Z')").run();
  await db.prepare("INSERT INTO shipments (order_id, carrier, tracking_number, created_at) VALUES ('GS-DROP0001', 'UPS', '1Z999AA10123456785', '2026-11-05T15:00:00.000Z')").run();
  await db.prepare("INSERT INTO emails (order_id, kind, to_email, status, created_at) VALUES ('GS-DROP0001', 'delivered', 'drew@example.com', 'logged', '2026-11-08T18:00:00.000Z')").run();
  const signup = (email, at, source, code) => db.prepare(
    'INSERT INTO email_signups (email, created_at, updated_at, status, source, brevo_status, welcome_status, promo_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(email, at, at, 'subscribed', source, 'synced', 'sent', code).run();
  await signup('avery@example.com', '2026-12-11T14:00:00.000Z', 'footer', '');
  await signup('sam.rivera@example.com', '2026-12-09T14:00:00.000Z', 'footer', 'SAVE10');
  await signup('newsletter@example.com', '2026-12-01T14:00:00.000Z', 'footer, home', '');
  const quote = (ref, name, email, product, shop, details) => db.prepare(
    'INSERT INTO quote_requests (ref, created_at, customer_name, customer_email, product, quantity, size, needed_by, details, shop_email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(ref, '2026-12-10T16:00:00.000Z', name, email, product, '2', '8 ft', '2026-12-22', details, shop).run();
  await quote('QR-FLAG0001', 'Sam Rivera', 'sam@example.com', 'Feather flag', 'failed', 'Two flags for a Saturday market booth.');
  await quote('QR-BANR0001', 'Jordan Hale', 'jordan@example.com', 'Vinyl banner', 'sent', 'One 3x6 and one 4x8, same artwork.');
  await quote('QR-YARD0001', 'Riley Chen', 'riley@example.com', 'Yard signs', 'pending', 'A 10 pack for an open house.');
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function toWebRequest(req, body) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
    else if (value != null) headers.set(key, value);
  }
  const cookie = headers.get('cookie') || '';
  if (!cookie.includes('gss_shot=token')) headers.set('Cf-Access-Jwt-Assertion', JWT);
  return new Request('http://' + req.headers.host + req.url, {
    method: req.method,
    headers,
    body: body.length && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
  });
}

async function dispatch(request) {
  const url = new URL(request.url);
  const ctx = { request, env, now: NOW };
  if (url.pathname === '/api/admin/session') return sessionRoute.onRequestGet(ctx);
  if (url.pathname === '/api/admin/overview') return overviewRoute.onRequestGet(ctx);
  if (url.pathname === '/api/admin/orders' && request.method === 'GET') return ordersRoute.onRequestGet(ctx);
  if (url.pathname === '/api/admin/orders' && request.method === 'POST') return ordersRoute.onRequestPost(ctx);
  if (url.pathname === '/api/admin/email-signups') return signupsRoute.onRequestGet(ctx);
  if (url.pathname === '/api/admin/quote-requests') return quotesRoute.onRequestGet(ctx);
  const match = url.pathname.match(/^\/api\/admin\/orders\/([^/]+)(?:\/([^/]+))?$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const action = match[2] || '';
    const one = Object.assign({}, ctx, { params: { id } });
    if (!action && request.method === 'GET') return detailRoute.onRequestGet(one);
    if (action === 'proof' && request.method === 'POST') return proofRoute.onRequestPost(one);
    if (action === 'tracking' && request.method === 'POST') return trackingRoute.onRequestPost(one);
    if (action === 'delivered' && request.method === 'POST') return deliveredRoute.onRequestPost(one);
    if (action === 'review-request' && request.method === 'POST') return reviewRoute.onRequestPost(one);
    if (action === 'messages' && request.method === 'POST') return messagesRoute.onRequestPost(one);
  }
  return null;
}

async function staticFile(pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  const target = path.resolve(root, rel);
  const relToRoot = path.relative(root, target);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) return null;
  let file = target;
  try {
    const info = await stat(file);
    if (info.isDirectory()) file = path.join(file, 'index.html');
    const data = await readFile(file);
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    return new Response(data, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } });
  } catch (_) {
    return null;
  }
}

async function send(res, response) {
  const buf = Buffer.from(await response.arrayBuffer());
  const headers = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  res.writeHead(response.status, headers);
  res.end(buf);
}

async function start() {
  await seed();
  const server = createServer(async (req, res) => {
    try {
      const body = await readBody(req);
      const request = toWebRequest(req, body);
      const api = await dispatch(request);
      if (api) return send(res, api);
      const file = await staticFile(new URL(request.url).pathname);
      if (file) return send(res, file);
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    } catch (err) {
      console.error(err);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('error');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { base: 'http://127.0.0.1:' + port, stop: () => new Promise((resolve) => server.close(resolve)) };
}

const PAGES = [
  ['overview', '/admin/#/overview', 'Overview'],
  ['orders', '/admin/#/orders', 'Orders'],
  ['order-detail', '/admin/#/orders/GS-SENT0001', 'GS-SENT0001'],
  ['signups', '/admin/#/signups', 'Email signups'],
  ['quotes', '/admin/#/quotes', 'Quote requests'],
];

async function shoot(browser, base, width, height, name, urlPath, heading, gate) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: width < 500 ? 2 : 1,
    isMobile: width < 500,
    hasTouch: width < 500,
  });
  if (gate) await context.addCookies([{ name: 'gss_shot', value: 'token', url: base }]);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(err.message));
  await page.goto(base + urlPath, { waitUntil: 'networkidle' });
  try {
    await page.waitForFunction((text) => {
      const h = document.querySelector('h1');
      return h && h.textContent.includes(text);
    }, heading, { timeout: 10000 });
  } catch (err) {
    console.error('PAGE', name, await page.locator('body').innerText());
    console.error('PROBLEMS', problems);
    throw err;
  }
  if (!gate) {
    await page.waitForSelector('text=Signed in as sales@getseensignsco.com');
    if (name.startsWith('order-detail')) await page.waitForSelector('img.adm-preview');
  }
  await page.waitForTimeout(400);
  const file = path.join(outDir, name + '.png');
  await page.screenshot({ path: file, fullPage: true });
  await context.close();
  if (problems.length) throw new Error(name + ' page errors:\n' + problems.join('\n'));
  return file;
}

const { base, stop } = await start();
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
const saved = [];
try {
  for (const [name, urlPath, heading] of PAGES) {
    saved.push(await shoot(browser, base, 1440, 900, name + '-desktop', urlPath, heading, false));
    saved.push(await shoot(browser, base, 390, 844, name + '-phone', urlPath, heading, false));
  }
  saved.push(await shoot(browser, base, 1440, 900, 'token-gate-desktop', '/admin/', 'Admin', true));
  saved.push(await shoot(browser, base, 390, 844, 'token-gate-phone', '/admin/', 'Admin', true));
} finally {
  await browser.close();
  await stop();
}
console.log(saved.join('\n'));
