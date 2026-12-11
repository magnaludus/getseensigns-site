-- Orders hidden from the admin dashboard (test orders and the like). Restoring an order deletes its row here.
-- Same statement the Pages Functions run on first use (functions/_lib/db.js); safe to run more than once.
CREATE TABLE IF NOT EXISTS order_archive (order_id TEXT PRIMARY KEY, archived_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
