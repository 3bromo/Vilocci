# VELOCE — Tracking Implementation

Implementation of the **Veloce Tracking Implementation Guide** (Jadwa Marketing Agency, v1.0, 29 November 2026): Meta Pixel, Google Analytics 4, SPA page-view tracking, the five conversion events, Search Console verification files, and the SEO limitation review.

Website: https://myveloce.world · Currency: **EGP** (all events)

## Identifiers

| Tool | Value |
|------|-------|
| Meta Pixel ID | `29590318533987083` |
| GA4 Measurement ID | `G-8QYGZSTPMS` |
| GA4 config | `send_page_view: false` (page views sent manually — hash-routed SPA) |
| Search Console | Domain property: `myveloce.world` |

No Google Tag Manager is installed. One installation method per tool (direct Pixel + direct GA4), so nothing is double-counted. No tracking was previously installed; nothing was duplicated.

## Files

**Modified**
- `index.html` — Meta Pixel base code + GA4 base code in `<head>`; `js/tracking.js` script tag after `app.js`.
- `js/app.js` — the five conversion event call sites (see below).
- `vite.config.js` — `robots.txt` and `sitemap.xml` are now copied to `public/` and `dist/` on every build.
- `package.json` — added `test:tracking` script and appended `node test/tracking.js` to the `test` chain.

**New**
- `js/tracking.js` — the tracking helper (`window.vtrack`).
- `robots.txt` — site root.
- `sitemap.xml` — site root.
- `test/tracking.js` — jsdom test driving the real storefront + real server, capturing `fbq()`/`gtag()` and asserting every acceptance check.
- `docs/TRACKING-IMPLEMENTATION.md` — this document.

The `public/` and `dist/` deployable copies were synced with the source files (they are committed build artifacts). `npm run build` reproduces them.

## Events implemented

| # | Event | Meta | GA4 | Fires from (`js/app.js`) |
|---|-------|------|-----|--------------------------|
| 1 | Product viewed | `ViewContent` | `view_item` | Router product branch — fires when a product page is **entered** with a new slug (not on in-place shape/colour/language re-renders) |
| 2 | Added to cart | `AddToCart` | `add_to_cart` | `addToCart()`, immediately after `saveCart()` succeeds |
| 3 | Checkout opened | `InitiateCheckout` | `begin_checkout` | Router checkout branch, guarded by `vtrack.once('ic')` (once per checkout visit) |
| 4 | Order placed | `Purchase` | `purchase` | `submitCheckout` → `submitOrder(...).then()` when `ok` is true |
| 5 | Custom request sent | `Lead` | `generate_lead` | `submitCustomize`, when the server accepts the request |

### Purchase rules (per the guide)
- Fires **only** from the order success callback — i.e. only after the server confirms a successful order. Never from the render of `#/success`, so a refresh or language switch cannot count the order again.
- Fires **exactly once** per successful order, for both **Cash on Delivery** and **InstaPay**.
- `eventID` = the order ID (server-returned `orderId`), so it can be de-duplicated against server-side events later.
- `value` = the final order total in EGP **exactly as charged** (after bundle/discount-code savings, with delivery fee and Nano Ceramic Coating fee).
- `items` = the actual product IDs; `num_items` = total quantity.
- **No customer personal data** (name, phone, email, address) is placed in any event parameter.

### SPA page views
- Meta Pixel base code sends the first `PageView` itself.
- GA4 is configured with `send_page_view: false`; `js/tracking.js` sends `page_view` on first load and on every `hashchange`, so there is exactly one `page_view` per route change and no duplicate on first load.

### Error handling / safety
- Every tracker call in `js/tracking.js` is wrapped in `try/catch`; a blocked or failed tracker never breaks the store.
- The call sites in `js/app.js` are guarded with `if (window.vtrack)`, so if `tracking.js` is blocked entirely (ad blocker), `vtrack` is simply absent and the store keeps working with no conversion events. The store was verified to work with the tracker blocked (see testing).

## Step 4 — Google Search Console

The Search Console property already exists as a **Domain property** for `myveloce.world`. It stays **unverified** until the DNS record below is added and verified.

### DNS verification record

The domain/DNS administrator (domain registrar, or Vercel → Domains → DNS Records if the nameservers point to Vercel) must add:

| Field | Value |
|-------|-------|
| Type | `TXT` |
| Name / Host | `@` (the root, `myveloce.world`) |
| Value | `google-site-verification=ZGR3ZLQfieu-nCHFpDHB92pkmJpF817vXrEx3eYr7Kk` |
| TTL | Default |

**Do not modify any existing TXT records (SPF, DKIM, other verifications).** Add this one next to them. DNS propagation can take from a few minutes up to 24 hours. Once the record is live, Jadwa presses **Verify** in Search Console.

> ⚠️ The record has **not** been added or verified yet — this is an outstanding action for the DNS administrator. Verification cannot be claimed complete until the record is actually in place and Search Console confirms it.

### Sitemap and robots.txt

Both files are published at the site root (previously 404):

- `https://myveloce.world/robots.txt`
- `https://myveloce.world/sitemap.xml`

`sitemap.xml` currently lists the home page only; one `<url>` per indexable page should be added once real paths exist (see the SEO limitation).

## Step 5 — SEO limitation review

**Finding:** the site is a hash-routed single-page application. Routes are `#/product/slug`, `#/category/...`, `#/brand/...`, etc., and the page content is rendered by JavaScript.

**Implication:** Google ignores the part of a URL after the `#`. As the site stands, **Google can index the home page only**. Product and category pages (`#/product/...`, `#/category/...`) cannot appear in search results, and they cannot be listed in the sitemap.

**This does not block tracking** — all tracking events fire correctly regardless. It is a separate piece of work.

**Recommendation:** for real organic traffic, the site needs **path-based URLs** (e.g. `/product/slug`) with **server-rendered or pre-rendered** pages (e.g. a SSR/prerender layer, or a migration away from hash routing). This is out of scope for the tracking task and should be scoped as a separate SEO implementation. No routing changes were made here, to avoid breaking changes.

## Step 6 — Testing

`test/tracking.js` (`npm run test:tracking`) drives the real storefront in jsdom against the real server on a scratch datastore, capturing every `fbq()` and `gtag()` call and asserting the guide's acceptance checks. **Result: 49 passed, 0 failed.**

Verified:
- Initial `PageView` (Meta) + `page_view` (GA4) — exactly one each, not duplicated on first load; `send_page_view: false` confirmed.
- `PageView` / `page_view` on route change — exactly one each.
- `ViewContent` / `view_view` with correct product id, name, value and `currency: EGP`.
- **No duplicate `ViewContent`** on in-place PDP re-renders (shape/colour pick).
- `AddToCart` / `add_to_cart` with correct value (`price × qty`), quantity and `EGP`.
- `InitiateCheckout` / `begin_checkout` — fires once per checkout visit, not duplicated on re-entry.
- `Purchase` / `purchase` — fires exactly once, `eventID` = order id, `transaction_id` = order id, `value` equals the order total shown to the customer, correct product ids and `EGP`; **not** re-fired by rendering or revisiting `#/success`.
- **Purchase deduplication** — submit button is disabled while an order is in flight (no double-submit); exactly one order posted and one Purchase fired per submission; a page **reload** of `#/success` fires **no** Purchase; a fresh load of `#/checkout` fires **no** Purchase.
- `Lead` / `generate_lead` — fires once, `eventID` = server request id.
- **No customer personal data** in any Meta or GA4 event.
- **Store works with the tracker blocked** (`tracking.js` not loaded): `vtrack` is undefined, add-to-cart still succeeds, no conversion events fire (only the inline Pixel base `PageView`).
- `/robots.txt` and `/sitemap.xml` served at the root with the correct content.

Existing storefront test suite (smoke, storefront_cart, checkout_and_search, customize, customize_nav, colors, quickadd_mobile, nano_coating, instapay_proof_api, search, product_slug_sync) also passes — no regressions.

> Note: `test/discount.js` fails in this environment with `not_found` for its seeded codes (SAVE20, EXPIRED, PAUSED). This was confirmed to be **pre-existing** (it fails identically on the base commit, before any tracking changes) and is unrelated to tracking — it concerns the discount-code seeding in that test's setup, not the tracking work.

External verification (Meta Pixel Helper, Meta Events Manager Test Events, GA4 DebugView) must still be performed by the team on the deployed site, as this environment cannot reach those platforms.

## Deployment readiness

The code changes are complete, tested, and the production build (`npm run build`) passes. **The remaining actions before/around deployment are DNS/Search Console only** (add the TXT record, then verify), plus the standard external test-event confirmation on the live site. No code blockers remain.

### Review / preview status (production-readiness review)

- **Review branch:** the full implementation is committed and pushed to `arena/7dece22a-vilocci` on GitHub (branch of `main` at `e1bfe76c…`). Reviewable at: https://github.com/3bromo/Vilocci/tree/arena/7dece22a-vilocci
- **Vercel preview deployment: NOT created.** The connected Vercel app's API token is invalid / lacks the required scope (`validate_credential` → "Invalid credentials"; all project/deployment calls → "Access denied"). **The user must reconnect/refresh the Vercel token in Arena before a preview deployment can be created.** No production deployment was made (per the user's explicit instruction).
- **Production deployment: NOT performed.** Waiting on user approval.

### Manual configuration still required

1. **Vercel token** — reconnect Vercel in Arena so a preview (and later production) deployment can be created.
2. **DNS TXT record** — add `TXT` `@` = `google-site-verification=ZGR3ZLQfieu-nCHFpDHB92pkmJpF817vXrEx3eYr7Kk` (do not touch SPF/DKIM), then verify in Search Console.
3. **External platform verification** — on the live site, confirm the events actually arrive via Meta Pixel Helper / Events Manager Test Events and GA4 DebugView.
4. **(SEO, separate task)** — path-based URLs with prerendering so product/category pages become indexable; sitemap `<url>` entries per real page.
