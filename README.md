# getseensigns-site
Get Seen Signs website - custom signs, banners &amp; branded products (getseensignsco.com)

Site build notes are in [`src/README.md`](src/README.md). The store checkout is described below.

## Store checkout (Phase 1)

Customers still ask for a quote or order through the existing forms. After that, the order runs on Cloudflare
Pages Functions (`functions/`) with one D1 database for records, Stripe for payment and Brevo for email.

```
admin creates order + proof ──► proof email ──► /proof/<token> ──► approve (evidence saved)
                                                      │                    │
                                       revision request (3 free)           ▼
                                                                 Stripe Checkout (tax + shipping + terms)
                                                                          │ webhook
          tracking email ◄── admin adds tracking ◄── paid email ◄─────────┘
                                   /order/<token> shows status at every step
```

| URL | What it is |
|---|---|
| `/proof/<token>` | Proof approval page: proof image(s), order summary and price, name field, required Terms checkbox, Approve button, and a revision form (3 free). |
| `/order/<token>` | Order status page: progress, pay button for approved orders, tracking once shipped. |
| `/shop/` | Every product with its "from" price and a "Start my order" link. In the main nav (desktop and phone header). |
| `/<product>/#order` | The "Start my order" panel on every product page: options, quantity, price, then design online, upload artwork, or "rather have us design it". |
| `POST /api/order-request` | Where the order panel posts. Creates the order in D1 as `awaiting_proof`, stores the files, emails sales@ and the customer. |
| `POST /api/quote-request` | Where the home page "Get a quote" form posts (`src/site-src-index.tpl.html`, `assets/site.js`). Validates name, email and product (optional quantity, size, needed-by date, details), keeps the `_gotcha` honeypot, a 3 second minimum and 8 requests an hour per IP, saves the request in D1 (`quote_requests`, `migrations/0003_quote_requests.sql`, created automatically on first use), emails sales@ through Brevo with Reply-To the customer, and emails the customer a confirmation with a `QR-XXXXXXXX` reference. Same on/off rule as the designer proof form (`DB` + `BREVO_API_KEY`, `DESIGN_PROOF_ENABLED=false` switches it off with a 503). The same form is on `/quote` and `/contact`. **No page ever opens the visitor's email app** (`.design-dev/tests/unit/no-mailto.test.mjs` fails on any `mailto:`). On a failure the page keeps what was typed (also in the browser's localStorage for 7 days, cleared on success), retries twice by itself with a pause (not for a switched-off 503 or a 429), then offers Try again and the call and text links. Each filled-in form carries a random `attempt` id and the reference is derived from it, so a retry of a request that already went through gets the same reference back and is not saved, emailed or counted against the hourly limit twice. The shop email is tried twice; if it still fails the request stays saved (`shop_email = 'failed'`) and the visitor is told to call or text with the reference. List them with `GET /api/admin/quote-requests` (`?needs_attention=1` for only the ones the shop was not emailed about). |
| `POST /api/email-signup` | The "Free proof + 10% off your first order" signup in every page footer. Saves the address once in D1 (`email_signups`, `migrations/0004_email_signups.sql`, created automatically on first use), adds it to a Brevo contact list when `BREVO_SIGNUP_LIST_ID` is set (else `brevo_status = 'not_configured'`), and emails a welcome. The welcome carries the 10% code only when `SIGNUP_PROMO_CODE` is set; until then it says the code is on its way and the row keeps `promo_code = ''`. Same honeypot, 3 second minimum and on/off rule as the quote form. |
| `POST /api/reorder-request` | The `/reorder/` page: organization, name, email, phone, previous order and notes (organization, email and a previous order or notes are required). Saved in D1 (`reorder_requests`, `migrations/0005_reorder_requests.sql`, created automatically on first use), emailed to sales@ with Reply-To the customer, and confirmed to the customer with an `RO-XXXXXXXX` reference. Same retry, attempt id and honeypot rules as the quote form. |
| `/event-booth-bundles/` | Vendor and event booth bundles (tent, table cover, feather flag, banner kits). Each kit links the real product pages and shows the bought-separately total; "Quote this bundle" opens the quote form. No bundle discount is invented. |
| `/feeds/google-products.xml` | Google Merchant Center product feed (RSS 2.0, `g:` namespace), one item per SKU in `functions/_lib/catalog.js`, built with the pages. Submit `https://getseensignsco.com/feeds/google-products.xml` as a scheduled fetch in Merchant Center; each item also carries free shipping to each of the 48 contiguous states with the same handling and transit days as its product page's schema, which overrides Merchant Center's account shipping for that item. Feed photos are the page photos minus the infographics and pack price cards; photos with the promo bar along the bottom go out as cropped copies in `/assets/img/feed/` (made by the build). Returns stay set in Merchant Center. |
| `/admin/` | Private dashboard for the shop. Overview (counts, paid revenue, what needs a reply or a proof), orders list, one order (items, proof, messages, tracking, delivered, review request), email signups (with a CSV download), and quote requests. When `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and `ADMIN_EMAILS` are set, Cloudflare Access signs the owner in: the page shows that email and a logout link and does not ask for a token. The bearer `ADMIN_TOKEN` still works on every admin API, for scripts and for bots that pass Access with a service token. If the Access variables are unset, the page asks for the token, same as before. |
| `POST /api/admin/orders` | Create an order and proof, email the proof link. Returns the proof link. |
| `GET /api/admin/email-signups` | Latest 500 footer signups; `?no_code=1` lists only those whose welcome went out without a 10% code. `?format=csv` downloads those same rows. |
| `GET /api/admin/reorder-requests` | Latest reorder requests; `?needs_attention=1` lists only those whose shop email did not go out. |
| `GET /api/admin/quote-requests` | Latest 100 quote requests from the site form; `?needs_attention=1` lists only those whose shop email did not go out. |
| `GET /api/admin/session` | Who is signed in. `{auth:"access", email}` or `{auth:"token", email:null}`. |
| `GET /api/admin/overview` | Counts by status, paid revenue this week / this month / all time (America/Chicago), orders that need a proof, a reply, payment, or tracking, recent email signups, and how many quote requests are waiting. |
| `GET /api/admin/orders`, `GET /api/admin/orders/<id>` | List orders (`q`, `status`, `from`, `to`, `sort`, `dir`, `limit`); full detail with the evidence record and a dispute evidence packet. `status=delivered` is a shipped order with a delivery time recorded; `status=shipped` is shipped and not delivered yet. |
| `POST /api/admin/orders/<id>/proof` | Add a new proof version (for an order that needs a proof, or after a revision) and email it. JSON `{proof_image_url, proof_note?}` still works. Multipart field `file` (PNG, JPEG, WebP, GIF or PDF, 20 MB, up to 6) stores the file and sends the proof in one call. |
| `POST /api/admin/orders/<id>/proof-file` | Store one proof file and return its public URL (`proof_image_url`). Same bearer token. Multipart field `file`. |
| `POST /api/admin/orders/<id>/tracking` | Add carrier + tracking number (paid orders), mark shipped, email the customer. |
| `POST /api/admin/orders/<id>/review-request` | Send one order's thank-you and review email right now (the manual override; normally use the 24-hour flow below). Shipped orders only. Refuses a second send unless the body is `{"force": true}`. Orders placed on Etsy are not in this system; Etsy asks those buyers for a review itself. |
| `POST /api/admin/orders/<id>/delivered` | Record that the package was delivered (shipped orders only). Sends nothing. Optional body `{"delivered_at": "2026-11-05T16:30:00Z"}` to use the carrier's delivery time; the first time recorded is kept. The review email becomes due 24 hours later. |
| `GET /api/admin/review-requests` | Lists delivered orders whose review email is due (delivered at least 24 hours ago, nothing sent yet). Sends nothing. |
| `GET /api/admin/proof-reminders` | Lists orders whose proof has sat unapproved for 72+ hours (status `proof_sent`, no reminder yet). Sends nothing. |
| `POST /api/admin/proof-reminders` | Sends the one gentle proof reminder to every due order (up to 50 per call). Safe to run daily with the review requests: never twice, a revised proof restarts the clock, failed sends retried. |
| `POST /api/admin/review-requests` | Sends the thank-you and review email to every due order (up to 50 per call). Safe to run daily: an order that got its email is never due again, and a failed send is retried next time. |
| `POST /api/stripe-webhook` | Stripe webhook (signature verified). |
| `/approve/<token>/` | "Approve your proof" page for custom orders invoiced by hand: the proof (image inline, or a PDF button), the order summary, a required ship-to form and the "I approve this proof as shown" box, with Approve proof and Request changes buttons. See "Proof approval links" below. |
| `POST /api/admin/proof-approvals`, `GET /api/admin/proof-approvals` | Create an approval link (returns it, emails nobody); list the latest 100 (`?status=sent`, `changes_requested` or `approved`). |
| `GET /api/admin/proof-approvals/<ref or token>` | One approval record: status, ship-to, notes, approval time, IP, user agent, shop email status and the link. |

The token in `/proof/<token>` and `/order/<token>` is 256 random bits per order. The pages are `noindex`,
never cached. Admin endpoints answer 401 without a bearer token (and 503 if `ADMIN_TOKEN` is unset or shorter than 16 characters). When `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are both set, a request is also allowed when its `Cf-Access-Jwt-Assertion` header is a valid Access JWT for an email in `ADMIN_EMAILS`. If those two variables are unset, the JWT is ignored and only the bearer token is checked.

### Self-serve orders: proof first, then pay

A customer can start an order from any product page (or from the Shop page): they pick the options and quantity from the prices already on the page, choose how the artwork happens (open the designer with those options, upload a logo, or "rather have us design it"), and give their name, email, phone, date and notes. Nothing is charged.

1. `POST /api/order-request` (or a designer proof request, `POST /api/design-proof`, when the design maps to a priced option) saves the request and the files (see `src/README.md`, "Turn on the Pages Function"), creates the order in D1 with status `awaiting_proof` (the order number is the `GS-XXXXXXXX` reference the customer was given), emails `sales@getseensignsco.com` through Brevo, and emails the customer a confirmation: reference, the free proof within 12 hours (7 days a week, 3 revisions), and that nothing is charged or printed until they approve the proof and pay from their proof link. Their `/order/<token>` page says "We are making your proof".
2. In `/admin/` the order shows as **needs proof**. Click it, choose the proof file (or paste a link) and send. The customer gets the proof email with the image, approves on `/proof/<token>` and pays through Stripe Checkout, exactly as for orders created by hand. `GET /api/admin/orders/<id>` also returns what the customer sent (phone, date, notes, files).
3. **Prices.** The browser sends only a SKU and a quantity. The server looks every SKU up in `functions/_lib/catalog.js` (the saved Stripe prices) and ignores any amount, name or total in the request. Only the SKUs in `assets/order/catalog.json` can be ordered; the shipping line cannot. Every other SKU in `catalog.js` is on the site. Canopy tents start at the $599 Standard tier, which is the frame, printed top and valance (`tent-standard`), then $849 with a back wall and $1,459 for the full kit. The premium tent line (Premium $1,099 each, Elite $1,849 each, minimum 6) is quote only: it is the `quote_line` block of the canopy product in `seo_products.py`, has no SKU in `catalog.js` and no Stripe price, and its button opens `/quote` with the product, quantity and notes prefilled (`assets/site.js` reads `?product=`, `?quantity=`, `?size=` and `?details=`). The aluminum safety signs page also sells a 12x18 5-pack in .080 heavy duty at $209 (`safety-12x18-5-080`).
4. **Where the choices come from.** `src/order_catalog.py` maps each product page's options to a SKU. The build reads each price from `seo_products.py` and **stops** if a SKU's amount in `catalog.js` differs, an offer string is missing, a priced offer on a page has no SKU, or a designer price row has no SKU. It writes `assets/order/catalog.json`, which the panel and the endpoint both read. To add or change a priced option: change Etsy, then `seo_products.py`, then `order_catalog.py` and `catalog.js`, then rebuild.
5. **Upload only.** Challenge coins, Custom Patches and the Trade Show Booth Kit have no designer, so they offer upload or "rather have us design it". The designer's table throw has a third style, the fitted closed-back cover (6 ft $159, 8 ft $179); it reuses the 3-sided front panel size and 3D shape and its print spec rows are marked `UX_DEFAULT` until the printer's fitted template is added.
6. **Custom Patches (`/custom-patches/`).** The page sells through the order panel only: it has no Etsy listing (no `etsy=` id in `seo_products.py`), so it has no "Order on Etsy" button or Etsy links, and its structured-data Offers point at its own page. Prices: 50 PVC patches (3 in) $329 (`patch-pvc-3in-50`), 50 embroidered $239 (`patch-emb-50`), 100 embroidered $309 (`patch-emb-100`), free shipping in the lower 48. Production is about 11 to 15 business days after proof approval (handling 11-15 plus 2-5 transit in the structured data), not the standard 3-8 days. All three SKUs use saved live Stripe Prices in `functions/_lib/catalog.js`. A SKU with an empty `priceId` is billed as `price_data` and must be listed in `PLACEHOLDER_PRICE_IDS` (exported next to `CATALOG`; a unit test checks that it matches the empty `priceId`s). `magnet-18x24` is the current entry: its old saved Price is still $74, so checkout charges the catalog amount of $89 until a new Price id is pasted in. The patch images (`assets/img/p-19-custom-patches.*`, `g-19-custom-patches-2.*`) are plain brand-color graphics made by `src/tools/make_patch_placeholders.py`; replace them with real photos under the same names.
7. **Metal Business Cards (`/metal-business-cards/`, Stripe product `prod_VWQgTGfyDiNrDy`).** Same setup as Custom Patches: no Etsy listing, upload or "rather have us design it" only, Offers point at the page. 0.5 mm, 1 color plus laser etch on both sides; production 2 to 3 weeks after proof approval (handling 10-15 plus 2-5 transit in the structured data), never the standard 3-8 days. Seven saved prices in `catalog.js`: `card-ss-50` $249, `card-ss-100` $299, `card-ss-250` $499 (stainless steel), `card-blk-50` $359, `card-blk-100` $449 (black), `card-gold-100` $329, `card-rosegold-100` $329. The images (`p-20-metal-business-cards.*`, `g-20-metal-business-cards-2.*`) are plain graphics made by `src/tools/make_card_placeholders.py`; replace them with real photos.

**Env vars and D1.** No new variables: it uses `DB`, `BREVO_API_KEY` and `ADMIN_TOKEN`, and turns on with the same rule as the designer proof form (`DESIGN_PROOF_ENABLED=false` switches it off). No new SQL: the order tables from `migrations/0001_orders.sql` and the request tables from `migrations/0002_design_proof_requests.sql` are all it needs; `awaiting_proof` is just a new status value.

### Proof approval links (custom orders invoiced by hand)

So no custom order is invoiced without a complete ship-to, the customer approves the proof and gives the shipping
address on one page, `/approve/<token>/`. This is separate from the Stripe order flow above (`/proof/<token>`),
which collects the address in Stripe Checkout.

1. Create the link (nothing is emailed; send it to the customer yourself):

   ```bash
   curl -X POST https://getseensignsco.com/api/admin/proof-approvals \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
     -d '{"customer_name":"Customer Name","customer_email":"customer@example.com",
          "order_description":"1 x 10x10 canopy tent, full kit\n1 x 6 ft table throw",
          "proof_url":"https://example.com/proof.pdf"}'
   # -> {"ok":true,"ref":"PA-XXXXXXXX","status":"sent","approve_url":"https://getseensignsco.com/approve/<token>/"}
   ```

   `proof_url` is an https link to the proof image or a PDF (a `.pdf` link shows as an "Open your proof (PDF)" button).
2. The customer fills in delivery name, company (optional), street 1, street 2 (optional), city, state, ZIP, phone and
   email. The server checks every field: a US state (50 states and DC), a 5 or 9 digit ZIP, a 10 digit phone (area code
   cannot start with 0 or 1) and a valid email. **Approve proof** also needs the "I approve this proof as shown" box.
3. **Request changes** saves the notes box without approving (status `changes_requested`) and emails sales@. The
   customer can still approve the same proof later. For an updated proof, create a new link.
4. **Approve proof** saves the ship-to, the approval time (UTC), IP and user agent (status `approved`, final: later posts
   change nothing), emails sales@getseensignsco.com through Brevo with the ship-to and approval time, and shows the
   customer a thank-you page saying the invoice is coming.
5. Check a record with `GET /api/admin/proof-approvals/PA-XXXXXXXX`. `shop_email` is `sent` or `failed`; on `failed` the
   record is still saved.

Table `proof_approvals` (`migrations/0006_proof_approvals.sql`, also created automatically on first use). Same
`DB`, `BREVO_API_KEY` and `ADMIN_TOKEN` as the rest; no new variables. The token is 256 random bits and the page is
`noindex`, never cached, and refuses posts from other sites.

### Response headers (`_headers`)

`_headers` at the repo root is hand-written (the Python build never touches it) and Cloudflare Pages applies it to static files: `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` plus `Content-Security-Policy: frame-ancestors 'none'` (frame-ancestors only, no full CSP, so the 3D designer and the Stripe redirect cannot break), a minimal `Permissions-Policy`, `Strict-Transport-Security: max-age=300` (5 minutes, no includeSubDomains, no preload; raise it later once the site has run on HTTPS for a while), and `Cache-Control: no-store` on `/proof/*`, `/order/*` and `/admin*`. Two more rules add `X-Robots-Tag: noindex` on `https://:project.pages.dev/*` and `https://:version.:project.pages.dev/*`, so the pages.dev copies stay out of search results without a Function (there is deliberately no root `functions/_middleware.js`: it would run on every request and count against the Functions quota). The proof and order pages come from Functions, which set their own frame, CSP and no-store headers (`functions/_lib/util.js`), because `_headers` does not apply to Function responses.

### One-time setup in Cloudflare

1. **D1 database.** Workers & Pages → D1 → *Create database* named `getseensigns-orders`. Then Pages project → Settings → *Bindings* → *Add* → *D1 database*, variable name **`DB`**, for Production (and Preview if you use it). The tables are created automatically on first use; the same SQL is in `migrations/0001_orders.sql` if you prefer `wrangler d1 execute`.
2. **Environment variables** (Pages → Settings → Environment variables → add as *Secret*):

   | Name | Value |
   |---|---|
   | `STRIPE_SECRET_KEY` | Secret key (`sk_live_...` for Production, `sk_test_...` for Preview) from the **Get Seen Signs** Stripe account |
   | `STRIPE_WEBHOOK_SECRET` | The `whsec_...` signing secret of the webhook endpoint below (live and test endpoints have different ones) |
   | `BREVO_API_KEY` | Brevo API key (SMTP & API → API keys) |
   | `ADMIN_TOKEN` | A long random string you choose (at least 16 characters; 32+ recommended). Anyone with it can create orders and add tracking. Still required for scripts and service-token bots. The dashboard does not ask for it when Access sign-in is configured. |
   | `CF_ACCESS_TEAM_DOMAIN` | Optional. The Cloudflare Access team name: the label in `https://<team>.cloudflareaccess.com`, or that full host. Leave unset (and leave `CF_ACCESS_AUD` unset) to keep token-only sign-in. |
   | `CF_ACCESS_AUD` | Optional. The Access application's AUD tag. Both this and `CF_ACCESS_TEAM_DOMAIN` must be set or neither is used. The JWT is verified against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`. |
   | `ADMIN_EMAILS` | Optional. Comma-separated emails allowed to open the dashboard with Access, for example `sales@getseensignsco.com`. Matched to the JWT `email` claim, ignoring case. Does nothing until the two Access variables are set. |

   Optional: `REVIEW_URL` (a public `https://` review page, for example a Google review link) adds a "Leave a review" button to the review-request email; without it the email asks the customer to reply instead. `REVIEW_DELAY_HOURS` (default 24, up to 720) sets how long after delivery the review email becomes due. `REMINDER_DELAY_HOURS` (default 72, up to 720) sets how long a proof can wait before the one reminder. `SITE_URL` (`https://getseensignsco.com`) overrides the host used in links. `BREVO_SIGNUP_LIST_ID` (a Brevo list id number) turns on the signup list sync. `SIGNUP_PROMO_CODE` (the Stripe promotion code customers type, once it is approved and created) puts the 10% code in the signup welcome email. Redeploy after changing variables.

   **Access in front of `/admin/`.** In Cloudflare Zero Trust, put Access on `/admin` and `/api/admin` (humans: only `sales@getseensignsco.com`; bots: an Access service token, and they still send `Authorization: Bearer <ADMIN_TOKEN>`). Then set `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and `ADMIN_EMAILS` as secrets and redeploy. The dashboard reads the `Cf-Access-Jwt-Assertion` header Cloudflare adds, checks it against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, and shows the email plus a link to `/cdn-cgi/access/logout`. Leave the three variables unset and nothing about Access changes: the page asks for the token. Do not put the AUD tag, the token, or the emails list in this repo.
3. **Stripe** (Get Seen Signs account):
   - Developers → Webhooks → *Add endpoint*: **`https://getseensignsco.com/api/stripe-webhook`**
   - Events: **`checkout.session.completed`**, **`checkout.session.async_payment_succeeded`**, **`charge.dispute.created`**. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
   - Settings → Public details → *Terms of service* = `https://getseensignsco.com/terms` (and Privacy `https://getseensignsco.com/privacy`). Checkout is created with the "agree to terms" box required, and Stripe refuses to create it until a Terms URL is saved.
   - Stripe Tax stays on (Alabama registration). Checkout is created with `automatic_tax` on, US-only shipping address, and automatic capture.
4. **Brevo.** Verify the sender `sales@getseensignsco.com` (or the whole domain with DKIM/DMARC) under Senders, Domains & Dedicated IPs. Mail is sent as **Get Seen Signs <sales@getseensignsco.com>**.
5. **Proof image bucket (for uploads from `/admin/`).** Pasting an https link still works without this. Uploading a file needs it.

   1. R2 → Create bucket. Name: **`gss-proofs`**. Leave it private: do not enable public access or the r2.dev URL. No lifecycle rule (old proof URLs have to keep working for the approval record).
   2. Workers & Pages → **getseensigns** → Settings → Bindings → Add → R2 bucket. Variable name: **`ORDER_PROOFS`**. Bucket: **`gss-proofs`**. Add it for Production, and for Preview too if a preview deployment should upload. This is not the designer's `PROOFS` bucket. Do not point `ORDER_PROOFS` at that bucket, and do not rename that binding.
   3. Do not add a real `wrangler.toml` to this repo. A file with that name would become the source of truth for the Pages project and could replace the dashboard bindings, including `PROOFS` and `DB`. `wrangler.example.toml` shows `ORDER_PROOFS` only for a local `wrangler pages dev`.
   4. Bindings take effect on the next deployment. Create the bucket and the binding **before** merging if the first deploy should accept uploads. A merge to `main` deploys by itself: `.github/workflows/deploy-cloudflare-pages.yml` runs on every push to `main` (a commit that only touches `.design-dev/` or `.github/` does not) and can still be started by hand with **Run workflow**. If the binding is added after that deploy, run the workflow by hand once so the new deployment picks it up. Until then, upload answers 503 with the binding name, and paste-a-link still works. The deploy token does not need new R2 permissions; the Function uses the binding.

Nothing is stored in this repo except code: keys live only in Cloudflare. `wrangler.example.toml` shows the binding for local runs; it is not named `wrangler.toml` on purpose, because a real one would take over the Pages project's dashboard settings (including the designer's `PROOFS` bucket).

### What is saved for each order

`orders`, `proofs` (each version, with the SHA-256 of every proof image taken when the proof is created), `revisions`, `approvals` (below), `shipments`, `emails` (every send, with failures), `disputes`, and `terms_versions`.

**Approval evidence** (`approvals`, one row per order, cannot be updated or deleted): order id, token, evidence id (`EV-...`), proof version, proof file URLs and hashes, name typed by the customer, customer email, approval time (UTC), IP (`CF-Connecting-IP`), browser user agent, the Terms URL, the Terms "last updated" label and the SHA-256 of the exact Terms text shown, the exact agreement sentence ticked ("I approve this proof and agree to the Terms of Service", with "Terms of Service" linking to /terms, shown above the button that continues to payment), the line items and subtotal, and a hash of the whole record. The Terms text behind each hash is kept in `terms_versions`. If the Terms change while a customer has the page open, the approval is refused and they are asked to read again.

The evidence id, approval time, order id, proof hash and Terms hash are also put in the Stripe Checkout Session `metadata` and in `payment_intent_data.metadata`, so they appear on the payment and charge in Stripe.

**Disputes.** On `charge.dispute.created` the dispute is saved, logged with its evidence record, and emailed to `sales@getseensignsco.com`. `GET /api/admin/orders/<id>` returns an `evidence_packet` of plain text to paste into Stripe's dispute form.

### Catalog and pricing

Line items are `{ "sku": "banner-13oz-3x6", "quantity": 2 }` for items in the Stripe catalog (`functions/_lib/catalog.js`, taken from the account's catalog map), or `{ "name": "Custom wrap", "quantity": 1, "unit_amount_cents": 14900 }` for a custom price. A line with `"sku": "shipping"` is a shipping charge. Catalog SKUs use the saved live Stripe Price IDs. Those IDs do not exist in test mode, so with an `sk_test_` key the same amounts are sent as `price_data`. Custom lines always use `price_data`. Prices exclude tax; Stripe Tax adds it at checkout.

### Create an order from the command line (instead of `/admin/`)

```bash
curl -X POST https://getseensignsco.com/api/admin/orders \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"customer_email":"customer@example.com","customer_name":"Customer Name",
       "line_items":[{"sku":"banner-13oz-3x6","quantity":1}],
       "proof_image_url":"https://example.com/proof.png"}'
# -> {"ok":true,"order_id":"GS-...","proof_url":"https://getseensignsco.com/proof/<token>", "email":{"sent":true}}

curl -X POST https://getseensignsco.com/api/admin/orders/GS-XXXXXXXX/tracking \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"carrier":"UPS","tracking_number":"1Z999AA10123456784"}'
```

A pasted proof image must be a public `https` link to a png, jpeg, webp, gif or pdf (20 MB max). It is downloaded once when the proof is created to fix its hash. An uploaded file is checked by its magic bytes (not the browser's type), stored in the `gss-proofs` bucket, and served from this site at `/proof-files/<unguessable id>/<order number>.<ext>` with the matching content type and a long public cache. That path does not list anything. The proof page and the proof email use that URL.

### Messages, customer files, and video proofs

The proof page and the order page share one message thread. The customer is signed in by the same token already in that link. The shop replies from `/admin/` (section 4) with the bearer token. Messages are rows in D1 (`order_messages`: order id, author `customer` or `admin`, body, attachments list, created at). Customer posts are limited to 2000 characters and 8 an hour per order. Every message is stored as text and escaped in the page and in the email.

- Admin post: Brevo emails the customer from sales@getseensignsco.com with a link back to `/proof/<token>`.
- Customer post: Brevo emails sales@getseensignsco.com, Reply-To the customer.

Files (logo, art, reference, short video) are attached to a message or kept on the order. Allowed types are checked by magic bytes: PNG, JPEG, WebP, GIF, PDF, SVG, AI, EPS (50 MB) and MP4, MOV, WebM (100 MB). SVG, PDF, AI, and EPS are downloaded, never shown inline. Raster art shows its pixel size and, when the line item states a size (a 3x6 banner, an 18x24 sign), an estimated dpi. Under 150 dpi is flagged.

Bytes go in the same private bucket `gss-proofs` (binding `ORDER_PROOFS`) under `order-uploads/<128-bit id>`, separate from `order-proofs/`. A file id by itself is not enough to download it: the request needs the order token or the admin bearer token, and the response sends `X-Content-Type-Options: nosniff`. Nothing is listed.

Pages Functions reject a request body over 100 MB, and buffering a 100 MB video would also exhaust the isolate. Uploads are sent in 8 MB parts (R2 requires at least 5 MB for every part but the last) through the binding. No new R2 API token. One file of 8 MB or less can also be attached from the form with JavaScript off.

An admin can attach an MP4 or WebM walkaround to a proof (`proof_video_id` on the proof call, after uploading it) or to a message. The proof page plays it with `<video controls playsinline>`. The email links to it. There is no Cloudflare Stream.

```bash
# Customer, from the proof link. JSON start, then one raw PUT per part, then complete.
curl -X POST https://getseensignsco.com/api/orders/$TOKEN/uploads \
  -H 'Content-Type: application/json' \
  -d '{"filename":"logo.png","bytes":12000,"role":"art"}'

# Admin message. file_ids come back from the upload complete call.
curl -X POST https://getseensignsco.com/api/admin/orders/GS-XXXXXXXX/messages \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"body":"Here is a walkaround of the proof.","file_ids":["<file id>"]}'
```

Table `order_messages` and the file tables are in `migrations/0007_order_messages.sql` and are also created on first use. No new binding and no new environment variable: this uses `DB`, `ORDER_PROOFS`, `BREVO_API_KEY`, and `ADMIN_TOKEN`. Apply the migration with `wrangler d1 execute` if you do not want to wait for the first request. A merge to `main` deploys by itself (the workflow runs on every push to `main` that changes the site). The binding has to exist before that deploy if the first request should accept uploads; paste-a-link proofs keep working without it.

```bash
# One call: upload the file and email the proof.
curl -X POST https://getseensignsco.com/api/admin/orders/GS-XXXXXXXX/proof \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -F "file=@proof.png" -F "proof_note=Please check the phone number"

# Or store the file, then send with the URL it returns (the JSON call above).
curl -X POST https://getseensignsco.com/api/admin/orders/GS-XXXXXXXX/proof-file \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -F "file=@proof.png"
```

### Run a test order

Use a separate Preview deployment so no live key is involved: set the Preview-environment variables to `sk_test_...` keys and a test-mode webhook endpoint (`https://<branch>.getseensigns.pages.dev/api/stripe-webhook`, same three events, its own `whsec_`), and bind a Preview D1 database as `DB`. Create an order for your own email on `/admin/`, open the proof link, tick the box and approve, pay with card `4242 4242 4242 4242` (any future date, any CVC, any ZIP), and confirm you get the "payment received" email and the order page shows *Paid*. Then add tracking and check the "shipped" email. Emails are real; use your own address.

### Tests

Unit tests run in seconds with no network and no keys (Node 22+; D1 is `node:sqlite`, Stripe and Brevo are faked):

```
cd .design-dev
npm ci
node --test tests/unit/*.test.mjs
```

The browser suite drives Chromium against a local copy of the built site: the designer, the proof dialog, the order panel, the quote form, the phone touch flow, accessibility, XSS and the 3D sides. About three minutes locally:

```
cd .design-dev
npm ci
npx playwright install --with-deps chromium
npm run test:e2e
```

It does not run on every push. On GitHub, open Actions, choose "Browser suite (manual)" and press "Run workflow"; the optional `spec` box runs one file, for example `proof.spec.mjs`. A run uses about five minutes of Actions time, so run it before merging changes to the designer, the order panel or the site forms rather than on every commit.

### Not in Phase 1

Sales-tax collection outside Alabama (Stripe Tax is only registered there), refunds and cancellations (do those in Stripe), automatic submission of dispute evidence, and per-line shipping rates (shipping is free to the lower 48 or a manual `shipping` line).
