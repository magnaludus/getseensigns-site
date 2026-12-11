// Admin: GET /api/admin/email-signups lists the latest 500 footer signups.
// ?no_code=1 lists only the people whose welcome email went out without a 10% code (SIGNUP_PROMO_CODE was not
// set yet), so they can be sent the code once it exists.
// ?format=csv downloads the same rows as a spreadsheet. The default is still JSON.
// Auth: Authorization: Bearer <ADMIN_TOKEN>, or a Cloudflare Access JWT when that is configured.

import { guarded } from '../../_lib/admin.js';
import { getDb, all } from '../../_lib/db.js';
import { json } from '../../_lib/util.js';
import { metaArchived, metaNotArchived } from '../../_lib/admin-work.js';

const CSV_COLUMNS = ['email', 'created_at', 'updated_at', 'status', 'source', 'brevo_status', 'welcome_status', 'promo_code', 'error'];

function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function signupsCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const row of rows) lines.push(CSV_COLUMNS.map((key) => csvCell(row[key])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export async function listHandler(request, env) {
  const db = await getDb(env);
  const url = new URL(request.url);
  const noCode = url.searchParams.get('no_code') === '1';
  // Archived signups (spam, tests) are left out of the list and the CSV unless ?archived=1, which lists only them.
  const conds = [url.searchParams.get('archived') === '1' ? metaArchived('signup', 'email_signups.email') : metaNotArchived('signup', 'email_signups.email')];
  if (noCode) conds.push("promo_code = '' AND status = 'subscribed'");
  const where = ' WHERE ' + conds.join(' AND ');
  const rows = await all(
    db,
    'SELECT email, created_at, updated_at, status, source, brevo_status, welcome_status, promo_code, error FROM email_signups' + where + ' ORDER BY created_at DESC LIMIT 500',
    []
  );
  if ((url.searchParams.get('format') || '').toLowerCase() === 'csv') {
    return new Response(signupsCsv(rows), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="email-signups.csv"',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }
  return json({ ok: true, signups: rows });
}

export const onRequestGet = guarded(listHandler);
