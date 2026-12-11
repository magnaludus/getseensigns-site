// D1 schema for orders, proofs, approval evidence, payments, disputes and tracking.
// The tables are created on first use (CREATE TABLE IF NOT EXISTS), so binding a D1 database named DB is the
// only setup step. The same statements live in migrations/0001_orders.sql for people who prefer wrangler.
//
// Every statement is one line: D1's exec() runs line by line, and triggers must not be split.

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, customer_email TEXT NOT NULL, customer_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, line_items_json TEXT NOT NULL, subtotal_cents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'usd', notes TEXT NOT NULL DEFAULT '', revisions_used INTEGER NOT NULL DEFAULT 0, approval_id TEXT, checkout_attempts INTEGER NOT NULL DEFAULT 0, checkout_session_id TEXT, checkout_url TEXT, checkout_expires_at INTEGER, payment_intent_id TEXT, paid_at TEXT, amount_total_cents INTEGER, amount_tax_cents INTEGER, shipping_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS orders_payment_intent ON orders (payment_intent_id)`,
  `CREATE INDEX IF NOT EXISTS orders_session ON orders (checkout_session_id)`,
  `CREATE TABLE IF NOT EXISTS proofs (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, version INTEGER NOT NULL, files_json TEXT NOT NULL, proof_hash TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE (order_id, version))`,
  `CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, proof_id INTEGER NOT NULL, comment TEXT NOT NULL, ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS terms_versions (hash TEXT PRIMARY KEY, version_label TEXT NOT NULL, text TEXT NOT NULL, first_seen_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE, token TEXT NOT NULL, proof_id INTEGER NOT NULL, proof_version INTEGER NOT NULL, proof_files_json TEXT NOT NULL, proof_hash TEXT NOT NULL, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, approved_at TEXT NOT NULL, ip TEXT NOT NULL, user_agent TEXT NOT NULL, terms_url TEXT NOT NULL, terms_version TEXT NOT NULL, terms_hash TEXT NOT NULL, consent_text TEXT NOT NULL, line_items_json TEXT NOT NULL, subtotal_cents INTEGER NOT NULL, record_hash TEXT NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS approvals_no_update BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT, 'approval evidence is immutable'); END`,
  `CREATE TRIGGER IF NOT EXISTS approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approval evidence is immutable'); END`,
  `CREATE TABLE IF NOT EXISTS shipments (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, carrier TEXT NOT NULL, tracking_number TEXT NOT NULL, tracking_url TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS emails (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS disputes (id TEXT PRIMARY KEY, order_id TEXT, approval_id TEXT, charge_id TEXT, payment_intent_id TEXT, amount_cents INTEGER, currency TEXT, reason TEXT, status TEXT, evidence_due_by TEXT, event_id TEXT, raw_json TEXT NOT NULL, logged_at TEXT NOT NULL)`,
];

// Design proof requests from the online designer (POST /api/design-proof). Large files are not kept in rows:
// request and design JSON sit in design_proof_requests (design is capped at 200 KB by the endpoint), and only
// files that did not fit in the email are saved, in base64 chunks of 256 KB, 10 MB at most per request.
export const DESIGN_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS design_proof_requests (ref TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, request_json TEXT NOT NULL, design_json TEXT, files_json TEXT NOT NULL, shop_email TEXT NOT NULL DEFAULT 'pending', customer_email_status TEXT NOT NULL DEFAULT 'pending', email_error TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS design_proof_requests_created ON design_proof_requests (created_at)`,
  `CREATE TABLE IF NOT EXISTS design_proof_files (ref TEXT NOT NULL, name TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (ref, name, seq))`,
];

// Quote requests from the home page form (POST /api/quote-request). No IP, cookie or user agent is kept.
export const QUOTE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS quote_requests (ref TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, product TEXT NOT NULL, quantity TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '', needed_by TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', shop_email TEXT NOT NULL DEFAULT 'pending', customer_email_status TEXT NOT NULL DEFAULT 'pending', email_error TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS quote_requests_created ON quote_requests (created_at)`,
];

// Email list signups from the site footer (POST /api/email-signup). One row per email address (stored lowercased).
// brevo_status: 'synced', 'failed' or 'not_configured' (BREVO_SIGNUP_LIST_ID unset). welcome_status: the welcome email.
// promo_code: the code that went out in the welcome email, '' when SIGNUP_PROMO_CODE was not set yet.
export const SIGNUP_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS email_signups (email TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'subscribed', source TEXT NOT NULL DEFAULT '', brevo_status TEXT NOT NULL DEFAULT 'pending', welcome_status TEXT NOT NULL DEFAULT 'pending', promo_code TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS email_signups_created ON email_signups (created_at)`,
];

// Reorder requests from /reorder/ (POST /api/reorder-request), reference RO-XXXXXXXX.
export const REORDER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS reorder_requests (ref TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', org_name TEXT NOT NULL, customer_name TEXT NOT NULL DEFAULT '', customer_email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', previous_order TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', shop_email TEXT NOT NULL DEFAULT 'pending', customer_email_status TEXT NOT NULL DEFAULT 'pending', email_error TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS reorder_requests_created ON reorder_requests (created_at)`,
];

// "Approve your proof" links (/approve/<token>/, functions/_lib/proof-approvals.js), reference PA-XXXXXXXX.
// status: sent, changes_requested or approved. ip and user_agent are from the customer's last post (the approval,
// once approved). shop_email: '' until an email to the shop is tried, then 'sent' or 'failed'.
export const APPROVAL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS proof_approvals (ref TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent', customer_name TEXT NOT NULL, customer_email TEXT NOT NULL DEFAULT '', order_description TEXT NOT NULL, proof_url TEXT NOT NULL, ship_name TEXT NOT NULL DEFAULT '', ship_company TEXT NOT NULL DEFAULT '', ship_street1 TEXT NOT NULL DEFAULT '', ship_street2 TEXT NOT NULL DEFAULT '', ship_city TEXT NOT NULL DEFAULT '', ship_state TEXT NOT NULL DEFAULT '', ship_zip TEXT NOT NULL DEFAULT '', ship_phone TEXT NOT NULL DEFAULT '', ship_email TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', approve_text TEXT NOT NULL DEFAULT '', approved_at TEXT, changes_requested_at TEXT, ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', shop_email TEXT NOT NULL DEFAULT '', email_error TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS proof_approvals_created ON proof_approvals (created_at)`,
];

// Per-order messages and the files attached to them (or to the order). Files themselves live in the
// ORDER_PROOFS R2 bucket under order-uploads/, not in these rows. Created on first use; the same
// statements are in migrations/0007_order_messages.sql.
export const MESSAGE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS order_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), body TEXT NOT NULL DEFAULT '', attachments_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_messages_order ON order_messages (order_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS order_files (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, message_id INTEGER, proof_version INTEGER, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), role TEXT NOT NULL CHECK (role IN ('art', 'video', 'proof_video')), r2_key TEXT NOT NULL, filename TEXT NOT NULL, content_type TEXT NOT NULL, ext TEXT NOT NULL, family TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, dpi INTEGER, low_dpi INTEGER NOT NULL DEFAULT 0, print_label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_files_order ON order_files (order_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS order_upload_sessions (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), role TEXT NOT NULL CHECK (role IN ('art', 'video', 'proof_video')), r2_key TEXT NOT NULL, r2_upload_id TEXT NOT NULL, filename TEXT NOT NULL, declared_bytes INTEGER NOT NULL, part_size INTEGER NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_upload_sessions_order ON order_upload_sessions (order_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS order_upload_parts (upload_id TEXT NOT NULL, part_number INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (upload_id, part_number))`,
];

// Orders hidden from the dashboard (test orders and the like). One row per archived order; restoring deletes the row.
// Archived orders stay in the database with every proof, payment and approval record. Kept apart from `orders` so no
// ALTER TABLE is needed. The same statement is in migrations/0008_order_archive.sql.
export const ARCHIVE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS order_archive (order_id TEXT PRIMARY KEY, archived_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '')`,
];

// Shop workflow records, all created on first use (no ALTER TABLE). Same statements in migrations/0009_admin_work.sql.
//   record_meta     status, quoted price and archive flag for quote requests, reorder requests and email signups
//                   (kind = 'quote', 'reorder' or 'signup'; ref = the QR-/RO- reference or the signup email)
//   admin_notes     private notes on any record (kind 'order', 'quote', 'reorder'); never shown to customers
//   admin_log       who did what in /admin/ (archive, delete, status, notes, supplier details, emails sent from there)
//   order_supplier  which supplier makes an order, what it cost us, their order number and the date it should ship
export const WORK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS record_meta (kind TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', quoted_cents INTEGER, archived_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (kind, ref))`,
  `CREATE TABLE IF NOT EXISTS admin_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS admin_notes_ref ON admin_notes (kind, ref, created_at)`,
  `CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log (at)`,
  `CREATE TABLE IF NOT EXISTS order_supplier (order_id TEXT PRIMARY KEY, supplier TEXT NOT NULL DEFAULT '', supplier_order TEXT NOT NULL DEFAULT '', cost_cents INTEGER, ship_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`,
];

let ready = new WeakSet();

export function resetSchemaCache() {
  ready = new WeakSet();
}

export async function getDb(env) {
  const db = env && env.DB;
  if (!db) throw new Error('D1 binding DB is missing');
  if (!ready.has(db)) {
    const all = SCHEMA.concat(DESIGN_SCHEMA, QUOTE_SCHEMA, SIGNUP_SCHEMA, REORDER_SCHEMA, APPROVAL_SCHEMA, MESSAGE_SCHEMA, ARCHIVE_SCHEMA, WORK_SCHEMA);
    // One round trip for every CREATE ... IF NOT EXISTS (37 statements). Sending them one by one cost a second or
    // more on each cold start. If the batch is refused (D1 rejecting one trigger, say), fall back to one at a time.
    let done = false;
    if (typeof db.batch === 'function') {
      try {
        await db.batch(all.map((sql) => db.prepare(sql)));
        done = true;
      } catch (err) {
        console.error('schema batch failed, running one by one: ' + err.message);
      }
    }
    if (!done) {
      for (const sql of all) {
        try {
          await db.prepare(sql).run();
        } catch (err) {
          if (/TRIGGER/.test(sql)) console.error('trigger not created: ' + err.message);
          else throw err;
        }
      }
    }
    ready.add(db);
  }
  return db;
}

export async function one(db, sql, params) {
  return (await db.prepare(sql).bind(...(params || [])).first()) || null;
}

export async function all(db, sql, params) {
  const res = await db.prepare(sql).bind(...(params || [])).all();
  return res.results || [];
}

export async function run(db, sql, params) {
  return db.prepare(sql).bind(...(params || [])).run();
}

export const changes = (res) => (res && res.meta && typeof res.meta.changes === 'number' ? res.meta.changes : 0);
