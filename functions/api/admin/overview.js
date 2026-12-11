// Admin: GET /api/admin/overview
// Counts by status, paid revenue for this week, this month, and all time (America/New_York, Eastern),
// orders that need a proof, a reply, payment, or tracking, and the latest email signups.
// Quote requests are counted too (they live in D1). Sends nothing and changes nothing.
// Auth: Authorization: Bearer <ADMIN_TOKEN>, or a Cloudflare Access JWT when that is configured.

import { guarded } from '../../_lib/admin.js';
import { dashboardOverview, zoneFrom } from '../../_lib/admin-dashboard.js';
import { getDb } from '../../_lib/db.js';
import { json } from '../../_lib/util.js';

export async function overviewHandler(request, env, now) {
  const db = await getDb(env);
  return json(await dashboardOverview(db, now, zoneFrom(request)));
}

export const onRequestGet = guarded(overviewHandler);
