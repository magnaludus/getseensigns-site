-- Messages on an order, and the files attached to a message or to the order.
-- File bytes are not stored here. They go in the existing R2 bucket gss-proofs (binding ORDER_PROOFS)
-- under the prefix order-uploads/, separate from order-proofs/.
-- The Pages Functions also run these statements on first use (functions/_lib/db.js). Safe to run more than once.
CREATE TABLE IF NOT EXISTS order_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), body TEXT NOT NULL DEFAULT '', attachments_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS order_messages_order ON order_messages (order_id, created_at);
CREATE TABLE IF NOT EXISTS order_files (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, message_id INTEGER, proof_version INTEGER, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), role TEXT NOT NULL CHECK (role IN ('art', 'video', 'proof_video')), r2_key TEXT NOT NULL, filename TEXT NOT NULL, content_type TEXT NOT NULL, ext TEXT NOT NULL, family TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, dpi INTEGER, low_dpi INTEGER NOT NULL DEFAULT 0, print_label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS order_files_order ON order_files (order_id, created_at);
CREATE TABLE IF NOT EXISTS order_upload_sessions (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, author TEXT NOT NULL CHECK (author IN ('customer', 'admin')), role TEXT NOT NULL CHECK (role IN ('art', 'video', 'proof_video')), r2_key TEXT NOT NULL, r2_upload_id TEXT NOT NULL, filename TEXT NOT NULL, declared_bytes INTEGER NOT NULL, part_size INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS order_upload_sessions_order ON order_upload_sessions (order_id, created_at);
CREATE TABLE IF NOT EXISTS order_upload_parts (upload_id TEXT NOT NULL, part_number INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (upload_id, part_number));
