// Admin: GET /api/admin/money is sales, costs and profit by month in the time zone the browser sends (?tz=, Eastern by default), from paid website orders.
//   ?months=1..36 (default 12). ?format=csv downloads the same table for taxes. Archived orders are left out.
// Per month: paid orders, sales (what customers paid), sales tax collected, sales before tax, supplier cost (from the
// order's supplier details), the Stripe fee estimate (2.9% + $0.30 per order), and profit = sales before tax - supplier
// cost - Stripe fees. orders_missing_cost counts paid orders with no supplier cost entered, so profit is too high.

import { guarded } from '../../_lib/admin.js';
import { getDb, all } from '../../_lib/db.js';
import { DASHBOARD_ZONE, notArchived, zonedParts, zoneFrom } from '../../_lib/admin-dashboard.js';
import { json } from '../../_lib/util.js';

export const STRIPE_PERCENT = 0.029;
export const STRIPE_FIXED_CENTS = 30;

function monthKey(iso, zone) {
  const parts = zonedParts(new Date(iso), zone);
  return parts.year + '-' + String(parts.month).padStart(2, '0');
}

export function moneyByMonth(rows, now, months, timeZone) {
  const zone = timeZone || DASHBOARD_ZONE;
  const out = new Map();
  const here = zonedParts(now, zone);
  let y = here.year;
  let m = here.month;
  for (let i = 0; i < months; i++) {
    const key = y + '-' + String(m).padStart(2, '0');
    out.set(key, { month: key, orders: 0, sales_cents: 0, tax_cents: 0, net_sales_cents: 0, supplier_cost_cents: 0, stripe_fee_cents: 0, profit_cents: 0, orders_missing_cost: 0 });
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  for (const r of rows) {
    const row = out.get(monthKey(r.paid_at, zone));
    if (!row) continue;
    const sales = Number(r.sales_cents) || 0;
    const tax = Number(r.tax_cents) || 0;
    const fee = Math.round(sales * STRIPE_PERCENT) + STRIPE_FIXED_CENTS;
    row.orders += 1;
    row.sales_cents += sales;
    row.tax_cents += tax;
    row.net_sales_cents += sales - tax;
    row.stripe_fee_cents += fee;
    if (r.cost_cents == null) row.orders_missing_cost += 1;
    else row.supplier_cost_cents += Number(r.cost_cents) || 0;
  }
  for (const row of out.values()) row.profit_cents = row.net_sales_cents - row.supplier_cost_cents - row.stripe_fee_cents;
  return Array.from(out.values());
}

const COLS = ['month', 'orders', 'sales_cents', 'tax_cents', 'net_sales_cents', 'supplier_cost_cents', 'stripe_fee_cents', 'profit_cents', 'orders_missing_cost'];

export async function moneyHandler(request, env, now) {
  const url = new URL(request.url);
  const months = url.searchParams.get('months') ? Number(url.searchParams.get('months')) : 12;
  if (!Number.isInteger(months) || months < 1 || months > 36) return json({ ok: false, error: 'months must be 1 to 36' }, 400);
  const db = await getDb(env);
  const rows = await all(
    db,
    "SELECT o.paid_at, COALESCE(o.amount_total_cents, o.subtotal_cents) AS sales_cents, COALESCE(o.amount_tax_cents, 0) AS tax_cents, s.cost_cents FROM orders o LEFT JOIN order_supplier s ON s.order_id = o.id WHERE o.paid_at IS NOT NULL AND o.paid_at != '' AND " + notArchived('o'),
    []
  );
  const zone = zoneFrom(request);
  const table = moneyByMonth(rows, now, months, zone);
  if ((url.searchParams.get('format') || '').toLowerCase() === 'csv') {
    const dollars = (c) => (c / 100).toFixed(2);
    const lines = ['Month,Paid orders,Sales,Sales tax collected,Sales before tax,Supplier cost,Stripe fees (estimate),Profit,Orders missing a cost'];
    for (const r of table) lines.push([r.month, r.orders, dollars(r.sales_cents), dollars(r.tax_cents), dollars(r.net_sales_cents), dollars(r.supplier_cost_cents), dollars(r.stripe_fee_cents), dollars(r.profit_cents), r.orders_missing_cost].join(','));
    return new Response('﻿' + lines.join('\r\n') + '\r\n', {
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="gss-money.csv"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  const total = {};
  for (const key of COLS.slice(1)) total[key] = table.reduce((sum, r) => sum + r[key], 0);
  return json({ ok: true, timezone: zone, months: table, total, stripe_fee: { percent: STRIPE_PERCENT, fixed_cents: STRIPE_FIXED_CENTS } });
}

export const onRequestGet = guarded(moneyHandler);
