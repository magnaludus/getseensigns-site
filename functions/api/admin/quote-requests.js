// Admin: GET /api/admin/quote-requests lists the latest 100 quote requests from the site form.
// Look at shop_email: 'failed' or 'pending' means the request is saved but the email to the shop did not go out,
// so call or reply to that customer. Add ?needs_attention=1 to list only those.
// Auth: Authorization: Bearer <ADMIN_TOKEN>.

import { guarded } from '../../_lib/admin.js';
import { getDb, all } from '../../_lib/db.js';
import { json } from '../../_lib/util.js';
import { FOLLOW_STATUSES, metaArchived, metaColumns, metaNotArchived } from '../../_lib/admin-work.js';

// Follow-up: each row also has follow_status (new, quoted, won, lost), quoted_cents and archived_at from record_meta.
// ?status=new|quoted|won|lost filters on it. Archived rows are left out unless ?archived=1, which lists only them.
export async function listHandler(request, env) {
  const db = await getDb(env);
  const params = new URL(request.url).searchParams;
  const conds = [params.get('archived') === '1' ? metaArchived('quote', 'quote_requests.ref') : metaNotArchived('quote', 'quote_requests.ref')];
  if (params.get('needs_attention') === '1') conds.push("shop_email != 'sent'");
  const status = params.get('status') || '';
  if (status) {
    if (!FOLLOW_STATUSES.includes(status)) return json({ ok: false, error: 'status must be new, quoted, won or lost' }, 400);
    conds.push("COALESCE((SELECT m.status FROM record_meta m WHERE m.kind = 'quote' AND m.ref = quote_requests.ref), 'new') = ?");
  }
  const rows = await all(
    db,
    'SELECT ref, created_at, status, customer_name, customer_email, product, quantity, size, needed_by, details, shop_email, customer_email_status, email_error, ' + metaColumns('quote', 'quote_requests.ref') + ' FROM quote_requests WHERE ' + conds.join(' AND ') + ' ORDER BY created_at DESC LIMIT 100',
    status ? [status] : []
  );
  return json({ ok: true, requests: rows });
}

export const onRequestGet = guarded(listHandler);
