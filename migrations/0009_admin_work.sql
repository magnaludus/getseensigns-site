-- Shop workflow records for /admin/: record status and archive, private notes, the admin log, supplier details.
-- Same statements the Pages Functions run on first use (functions/_lib/db.js); safe to run more than once.
CREATE TABLE IF NOT EXISTS record_meta (kind TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', quoted_cents INTEGER, archived_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (kind, ref));
CREATE TABLE IF NOT EXISTS admin_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS admin_notes_ref ON admin_notes (kind, ref, created_at);
CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log (at);
CREATE TABLE IF NOT EXISTS order_supplier (order_id TEXT PRIMARY KEY, supplier TEXT NOT NULL DEFAULT '', supplier_order TEXT NOT NULL DEFAULT '', cost_cents INTEGER, ship_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
