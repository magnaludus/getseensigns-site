// Admin: GET /api/admin/log lists the latest 200 admin actions (who, what, when): archives, deletes, status changes,
// notes and supplier details. Reading the dashboard is not logged.

import { guarded } from '../../_lib/admin.js';
import { getDb } from '../../_lib/db.js';
import { recentLog } from '../../_lib/admin-work.js';
import { json } from '../../_lib/util.js';

export async function logHandler(request, env) {
  return json({ ok: true, entries: await recentLog(await getDb(env), 200) });
}

export const onRequestGet = guarded(logHandler);
