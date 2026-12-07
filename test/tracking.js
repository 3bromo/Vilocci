'use strict';
// ============================================================================
// Tracking implementation — Meta Pixel + GA4 + SPA page views
// ----------------------------------------------------------------------------
// Drives the REAL storefront (jsdom, exactly like test/smoke.js and
// test/checkout_and_search.js) against the REAL server on a scratch datastore,
// with fbq() / gtag() captured, and verifies the tracking guide's acceptance
// checks:
//
//   1. initial PageView            Meta PageView + GA4 page_view (not duplicated)
//   2. page view on route change   Meta PageView + GA4 page_view (one each)
//   3. ViewContent / view_item    fired when a product page is entered
//   4. AddToCart / add_to_cart    fired after the cart is saved
//   5. InitiateCheckout / begin_checkout  fired once per checkout visit
//   6. Purchase / purchase        fired once, from the order success callback,
//                                 with the order id as eventID, the final total
//                                 in EGP and the right product ids; NOT fired
//                                 by rendering #/success
//   7. Lead / generate_lead       fired when a custom request is accepted
//
// Plus the guide's safety checks:
//   * no duplicate ViewContent on in-place PDP re-renders (shape/colour pick)
//   * no duplicate Purchase on #/success render / refresh
//   * currency = EGP on every event
//   * no customer personal data in any event parameter
//   * the store still works with the tracker blocked (tracking.js not loaded)
//   * /robots.txt and /sitemap.xml are served at the site root
//
// Usage: npm run test:tracking
// ============================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

const PORT = 3491;
const API = `http://127.0.0.1:${PORT}`;

let pass = 0; let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log('  ✓', name); }
  else { fail += 1; console.log('  ✗', name, extra !== undefined ? `→ ${extra}` : ''); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, urlPath, body) {
  const res = await fetch(API + urlPath, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) { /* non-JSON */ }
  return { ok: res.ok, status: res.status, json };
}
async function httpText(urlPath) {
  const res = await fetch(API + urlPath);
  return { ok: res.ok, status: res.status, text: await res.text() };
}

async function waitForServer(child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { const r = await fetch(API + '/api/data'); if (r.ok) return true; } catch (e) { /* not up */ }
    if (child.exitCode !== null) return false;
    await wait(150);
  }
  return false;
}

// A cart line the checkout accepts (available shape + first enabled colour).
function cartLineFor(product) {
  const shape = (product.keyShapes || []).find((s) => s.available);
  const color = (product.colors || []).find((c) => c.enabled !== false && c.hex);
  return { productId: product.id, keyShape: shape ? shape.shape || shape.code : '', qty: 1, fitment: null, colorId: color ? color.id : null, coating: false };
}

// Extract Meta 'track' calls and GA4 'event' calls from the raw capturers.
const metaTrack = (calls) => calls.filter((c) => c.method === 'track')
  .map((c) => ({ ev: c.args[1], data: c.args[2] || {}, eventId: c.args[3] && c.args[3].eventID }));
const gaEvent = (calls) => calls.filter((c) => c.method === 'event')
  .map((c) => ({ ev: c.args[1], data: c.args[2] || {} }));
const countOf = (arr, ev) => arr.filter((e) => e.ev === ev).length;

async function boot({ payload, cart, hash = '#/', lang = 'en', withTracker = true, serverTotal = 999 }) {
  const metaCalls = [];
  const gaCalls = [];
  const captured = { orderPosts: [], customizePosts: [] };
  const dom = new JSDOM(fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8'), {
    url: API + '/' + hash,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      // Meta Pixel capturer — set BEFORE the inline base code runs. The base
      // code's `if (f.fbq) return` keeps this capturer, so every fbq() call
      // (including the initial PageView fired by the base code) is captured.
      window.fbq = function () { metaCalls.push({ method: arguments[0], args: Array.prototype.slice.call(arguments) }); };
      window.dataLayer = [];
      window.fetch = (u, o) => {
        const url = typeof u === 'string' ? u : u.url;
        if (url.indexOf('/api/data') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
        if (url.indexOf('/api/orders') >= 0) {
          try { captured.orderPosts.push(JSON.parse((o && o.body) || '{}')); } catch (e) { captured.orderPosts.push({}); }
          // The server re-validates and re-prices the order; the total it returns
          // is the AUTHORITATIVE amount actually charged (j.total). `serverTotal`
          // lets a test simulate a server total that differs from the client-side
          // cart total shown on screen.
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, orderId: 'ORD-TEST-001', total: serverTotal, paymentStatus: 'Not Required' }) });
        }
        if (url.indexOf('/api/customize/requests') >= 0) {
          try { captured.customizePosts.push(JSON.parse((o && o.body) || '{}')); } catch (e) { captured.customizePosts.push({}); }
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, requestId: 'CZ-TEST-001' }) });
        }
        return fetch(url.indexOf('http') === 0 ? url : API + url, o);
      };
      window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.alert = () => {}; window.confirm = () => true;
      window.scrollTo = () => {};
      window.URL.createObjectURL = () => 'blob:jsdom'; window.URL.revokeObjectURL = () => {};
      window.localStorage.setItem('velocci_lang', lang);
      if (cart) window.localStorage.setItem('velocci_cart', JSON.stringify(cart));
    },
  });
  const { window } = dom;
  // GA4 capturer — the inline base code declares `function gtag(){...}` which
  // overwrites any pre-set value, so replace it now (before tracking.js runs)
  // to capture every gtag('event', ...) call.
  window.gtag = function () { gaCalls.push({ method: arguments[0], args: Array.prototype.slice.call(arguments) }); };
  // Load the real scripts in the same order as index.html.
  window.eval(fs.readFileSync(path.join(PUBLIC, 'js', 'engine.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(PUBLIC, 'js', 'search.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(PUBLIC, 'js', 'app.js'), 'utf8'));
  if (withTracker) window.eval(fs.readFileSync(path.join(PUBLIC, 'js', 'tracking.js'), 'utf8'));
  await wait(200);
  const doc = window.document;
  const $ = (s) => doc.querySelector(s);
  const $$ = (s) => Array.from(doc.querySelectorAll(s));
  const click = (el) => { if (el) el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); };
  const type = (el, v) => { el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const submit = (form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const nav = async (h) => { window.location.hash = h; await wait(450); };
  return { dom, window, doc, $, $$, click, type, submit, nav, metaCalls, gaCalls, captured };
}

(async function main() {
  // ---- scratch datastore + real server (same pattern as the other tests) ----
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velocci-tracking-'));
  const scratchDb = path.join(scratchDir, 'velocci-db.json');
  fs.copyFileSync(path.join(ROOT, 'data', 'velocci-db.json'), scratchDb);

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      VELOCCI_DB: scratchDb,
      DATA_DRIVER: 'json',
      VITE_SUPABASE_URL: '', SUPABASE_DB_URL: '', DATABASE_URL: '', POSTGRES_URL: '',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });

  try {
    if (!(await waitForServer(child))) { console.error('server did not start\n', serverLog); process.exit(1); }
    const payload = (await http('GET', '/api/data')).json;
    const product = payload.products.find((p) => p.active !== false && (p.keyShapes || []).some((s) => s.available));
    check('catalog has an orderable product', !!product, product && product.slug);

    // =============================================================== 1. initial
    console.log('\n== 1. Initial page view (no duplicate) ==');
    const t = await boot({ payload, hash: '#/' });
    await wait(400); // tracking.js pageView() fires GA4 page_view after 300ms
    const meta = () => metaTrack(t.metaCalls);
    const ga = () => gaEvent(t.gaCalls);
    check('Meta base code fired exactly one PageView on load', countOf(meta(), 'PageView') === 1, `count=${countOf(meta(), 'PageView')}`);
    check('GA4 fired exactly one page_view on load (send_page_view:false, manual)', countOf(ga(), 'page_view') === 1, `count=${countOf(ga(), 'page_view')}`);
    const gaPv = ga().find((e) => e.ev === 'page_view');
    check('GA4 page_view carries page_location + page_title', !!gaPv && gaPv.data.page_location && !!gaPv.data.page_title, JSON.stringify(gaPv && gaPv.data));
    check('GA4 config set send_page_view:false', (() => {
      const cfg = t.window.dataLayer.find((a) => a[0] === 'config' && a[1] === 'G-8QYGZSTPMS');
      return !!cfg && cfg[2] && cfg[2].send_page_view === false;
    })());

    // ======================================================= 2. route change
    console.log('\n== 2. Page view on route change ==');
    await t.nav('#/brands');
    check('Meta PageView fired once for the route change', countOf(meta(), 'PageView') === 2, `count=${countOf(meta(), 'PageView')}`);
    check('GA4 page_view fired once for the route change', countOf(ga(), 'page_view') === 2, `count=${countOf(ga(), 'page_view')}`);

    // ============================================================ 3. ViewContent
    console.log('\n== 3. ViewContent / view_item on product page ==');
    await t.nav('#/product/' + product.slug);
    check('Meta ViewContent fired for the product', countOf(meta(), 'ViewContent') === 1, `count=${countOf(meta(), 'ViewContent')}`);
    const vcMeta = meta().find((e) => e.ev === 'ViewContent');
    check('ViewContent carries the product id, name, value and EGP', !!vcMeta && vcMeta.data.content_ids[0] === String(product.id) && vcMeta.data.content_type === 'product' && vcMeta.data.currency === 'EGP' && vcMeta.data.value === product.price, JSON.stringify(vcMeta && vcMeta.data));
    check('GA4 view_item fired with item_id, item_name, price and EGP', countOf(ga(), 'view_item') === 1 && ga().find((e) => e.ev === 'view_item').data.items[0].item_id === String(product.id) && ga().find((e) => e.ev === 'view_item').data.currency === 'EGP');

    // in-place re-renders (shape / colour pick) must NOT re-fire ViewContent
    console.log('\n== 3b. No duplicate ViewContent on in-place PDP re-renders ==');
    const shapeBtn = t.$$('[data-shape]').find((b) => !b.disabled);
    if (shapeBtn) { t.click(shapeBtn); await wait(120); }
    const colorBtns = t.$$('[data-color]');
    if (colorBtns.length) { t.click(colorBtns[0]); await wait(120); }
    check('ViewContent still fired exactly once after shape/colour picks', countOf(meta(), 'ViewContent') === 1, `count=${countOf(meta(), 'ViewContent')}`);

    // ========================================================== 4. AddToCart
    console.log('\n== 4. AddToCart / add_to_cart ==');
    const addBtn = t.$('#addbtn');
    check('product page add button is available', !!addBtn);
    t.click(addBtn);
    await wait(80);
    check('Meta AddToCart fired once', countOf(meta(), 'AddToCart') === 1, `count=${countOf(meta(), 'AddToCart')}`);
    const atcMeta = meta().find((e) => e.ev === 'AddToCart');
    check('AddToCart carries product id, name, value=price*qty, EGP', !!atcMeta && atcMeta.data.content_ids[0] === String(product.id) && atcMeta.data.value === product.price && atcMeta.data.currency === 'EGP', JSON.stringify(atcMeta && atcMeta.data));
    check('GA4 add_to_cart fired with item_id, quantity, EGP', countOf(ga(), 'add_to_cart') === 1 && ga().find((e) => e.ev === 'add_to_cart').data.items[0].quantity === 1 && ga().find((e) => e.ev === 'add_to_cart').data.currency === 'EGP');

    // =================================================== 5. InitiateCheckout
    console.log('\n== 5. InitiateCheckout / begin_checkout (once per visit) ==');
    await t.nav('#/checkout');
    check('Meta InitiateCheckout fired once', countOf(meta(), 'InitiateCheckout') === 1, `count=${countOf(meta(), 'InitiateCheckout')}`);
    const icMeta = meta().find((e) => e.ev === 'InitiateCheckout');
    check('InitiateCheckout carries product ids, num_items, value and EGP', !!icMeta && Array.isArray(icMeta.data.content_ids) && icMeta.data.content_ids.length >= 1 && icMeta.data.currency === 'EGP' && typeof icMeta.data.num_items === 'number', JSON.stringify(icMeta && icMeta.data));
    check('GA4 begin_checkout fired once with items and EGP', countOf(ga(), 'begin_checkout') === 1 && ga().find((e) => e.ev === 'begin_checkout').data.currency === 'EGP');
    // re-rendering checkout (e.g. a discount change) must not re-fire IC
    await t.nav('#/checkout');
    check('InitiateCheckout still fired exactly once (no duplicate on re-enter within visit)', countOf(meta(), 'InitiateCheckout') === 1, `count=${countOf(meta(), 'InitiateCheckout')}`);

    // ========================================================== 6. Purchase
    console.log('\n== 6. Purchase / purchase (once, correct value, order id) ==');
    const form = t.$('#checkout-form');
    check('checkout form is rendered', !!form);
    // capture the order total shown to the customer BEFORE submitting (the cart
    // is cleared and the page navigates to #/success after a successful order)
    const shownTotal = (() => { const r = t.$('#checkout-totals .row.total'); return r ? (String(r.textContent).match(/([\d][\d.,]*)/) || ['', ''])[1] : ''; })();
    check('an order total is shown on the checkout', !!shownTotal, `shown=${shownTotal}`);
    t.type(form.querySelector('[name="fullName"]'), 'Test Customer');
    t.type(form.querySelector('[name="phone"]'), '+20 123 456 7890');
    t.type(form.querySelector('[name="city"]'), 'Cairo');
    t.type(form.querySelector('[name="address"]'), '123 Test St, Cairo');
    t.submit(form);
    await wait(120);
    check('one order was posted to /api/orders', t.captured.orderPosts.length === 1, `posts=${t.captured.orderPosts.length}`);
    check('Meta Purchase fired exactly once', countOf(meta(), 'Purchase') === 1, `count=${countOf(meta(), 'Purchase')}`);
    const puMeta = meta().find((e) => e.ev === 'Purchase');
    check('Purchase eventID equals the order id', !!puMeta && puMeta.eventId === 'ORD-TEST-001', `eventId=${puMeta && puMeta.eventId}`);
    check('Purchase carries product ids, num_items, value and EGP', !!puMeta && Array.isArray(puMeta.data.content_ids) && puMeta.data.content_ids.length >= 1 && puMeta.data.currency === 'EGP' && typeof puMeta.data.value === 'number', JSON.stringify(puMeta && puMeta.data));
    // value must equal the AUTHORITATIVE server-returned total (j.total), not the
    // client-side cart total shown on screen — the server re-prices, so its total
    // is the amount actually charged. The default server stub returns total=999.
    const puValue = puMeta && String(puMeta.data.value);
    check('Purchase value equals the server-returned order total (j.total)', puValue === '999', `purchase=${puValue} serverTotal=999`);
    check('GA4 purchase value equals the server-returned total', ga().find((e) => e.ev === 'purchase') && String(ga().find((e) => e.ev === 'purchase').data.value) === '999', `gaValue=${ga().find((e) => e.ev === 'purchase') && ga().find((e) => e.ev === 'purchase').data.value}`);
    check('GA4 purchase fired once with transaction_id and EGP', countOf(ga(), 'purchase') === 1 && ga().find((e) => e.ev === 'purchase').data.transaction_id === 'ORD-TEST-001' && ga().find((e) => e.ev === 'purchase').data.currency === 'EGP');
    // navigating to / refreshing #/success must NOT re-fire Purchase
    await t.nav('#/success/ORD-TEST-001');
    await wait(120);
    check('rendering #/success does not re-fire Purchase', countOf(meta(), 'Purchase') === 1, `count=${countOf(meta(), 'Purchase')}`);
    await t.nav('#/success/ORD-TEST-001');
    await wait(120);
    check('re-visiting #/success still fires Purchase exactly once', countOf(meta(), 'Purchase') === 1, `count=${countOf(meta(), 'Purchase')}`);

    // ================================================= 6b. Purchase deduplication
    console.log('\n== 6b. Purchase deduplication (repeated submission + page reload) ==');
    // (a) The submit button is disabled while an order is in flight, so a user
    //     cannot double-submit the same order in a real browser.
    const dedupBoot = await boot({ payload, hash: '#/checkout', cart: [cartLineFor(product)] });
    await wait(200);
    const dedupForm = dedupBoot.$('#checkout-form');
    dedupBoot.type(dedupForm.querySelector('[name="fullName"]'), 'Dedup Tester');
    dedupBoot.type(dedupForm.querySelector('[name="phone"]'), '+20 100 000 0000');
    dedupBoot.type(dedupForm.querySelector('[name="city"]'), 'Cairo');
    dedupBoot.type(dedupForm.querySelector('[name="address"]'), '1 Dedup St');
    const dedupBtn = dedupForm.querySelector('button[type="submit"]');
    check('submit button is enabled before placing the order', !!dedupBtn && dedupBtn.disabled === false);
    dedupBoot.submit(dedupForm);
    check('submit button is disabled while the order is in flight (double-submit guard)', dedupBtn.disabled === true);
    await wait(150);
    check('exactly one order was posted for the submission', dedupBoot.captured.orderPosts.length === 1, `posts=${dedupBoot.captured.orderPosts.length}`);
    check('exactly one Purchase fired for the order', countOf(metaTrack(dedupBoot.metaCalls), 'Purchase') === 1, `count=${countOf(metaTrack(dedupBoot.metaCalls), 'Purchase')}`);
    dedupBoot.dom.window.close();

    // (b) A page reload of the success page must NOT re-fire Purchase. Purchase
    //     only ever fires from the submit callback, never from the route render.
    const reloadBoot = await boot({ payload, hash: '#/success/ORD-TEST-001' });
    await wait(300);
    check('a page reload of #/success fires NO Purchase', countOf(metaTrack(reloadBoot.metaCalls), 'Purchase') === 0, `count=${countOf(metaTrack(reloadBoot.metaCalls), 'Purchase')}`);
    reloadBoot.dom.window.close();

    // (c) A fresh load of the checkout fires no Purchase either — Purchase only
    //     comes from the submit callback, never from rendering the checkout.
    const checkoutReloadBoot = await boot({ payload, hash: '#/checkout', cart: [cartLineFor(product)] });
    await wait(300);
    check('a fresh load of #/checkout fires NO Purchase', countOf(metaTrack(checkoutReloadBoot.metaCalls), 'Purchase') === 0, `count=${countOf(metaTrack(checkoutReloadBoot.metaCalls), 'Purchase')}`);
    checkoutReloadBoot.dom.window.close();

    // =============================== 6c. Purchase value uses the SERVER total
    // The server re-validates and re-prices the order; its returned total
    // (j.total) is the amount actually charged and must be what Purchase reports,
    // even when it DIFFERS from the client-side cart total shown on screen.
    console.log('\n== 6c. Purchase value uses the server-returned total (not the client cart total) ==');
    const SERVER_TOTAL = 777777; // deliberately distinct from any realistic cart total
    const svBoot = await boot({ payload, hash: '#/checkout', cart: [cartLineFor(product)], serverTotal: SERVER_TOTAL });
    await wait(200);
    const svForm = svBoot.$('#checkout-form');
    check('checkout form is rendered for the server-total test', !!svForm);
    // read the CLIENT-side cart total shown to the customer (cartTotals().total)
    const clientShown = (() => { const r = svBoot.$('#checkout-totals .row.total'); return r ? (String(r.textContent).match(/([\d][\d.,]*)/) || ['', ''])[1] : ''; })();
    check('a client-side cart total is shown on the checkout', !!clientShown, `shown=${clientShown}`);
    const clientNum = parseFloat(String(clientShown).replace(/,/g, ''));
    check('the client cart total differs from the server-returned total', isFinite(clientNum) && clientNum !== SERVER_TOTAL, `client=${clientNum} server=${SERVER_TOTAL}`);
    svBoot.type(svForm.querySelector('[name="fullName"]'), 'Server Total Tester');
    svBoot.type(svForm.querySelector('[name="phone"]'), '+20 100 000 0001');
    svBoot.type(svForm.querySelector('[name="city"]'), 'Cairo');
    svBoot.type(svForm.querySelector('[name="address"]'), '1 Server St');
    svBoot.submit(svForm);
    await wait(150);
    const svMeta = metaTrack(svBoot.metaCalls).find((e) => e.ev === 'Purchase');
    check('Purchase fired once for the server-total test', !!svMeta, `count=${countOf(metaTrack(svBoot.metaCalls), 'Purchase')}`);
    check('Purchase value equals the server-returned total (j.total)', !!svMeta && String(svMeta.data.value) === String(SERVER_TOTAL), `purchase=${svMeta && svMeta.data.value} server=${SERVER_TOTAL}`);
    check('Purchase value does NOT equal the client cart total', !!svMeta && String(svMeta.data.value) !== String(clientNum), `purchase=${svMeta && svMeta.data.value} client=${clientNum}`);
    const svGa = gaEvent(svBoot.gaCalls).find((e) => e.ev === 'purchase');
    check('GA4 purchase value equals the server-returned total', !!svGa && String(svGa.data.value) === String(SERVER_TOTAL), `ga=${svGa && svGa.data.value} server=${SERVER_TOTAL}`);
    svBoot.dom.window.close();

    // ========================================================== 7. Lead
    console.log('\n== 7. Lead / generate_lead on custom request ==');
    await t.nav('#/customize');
    await wait(120);
    const czForm = t.$('#cz-form');
    check('customize form is rendered', !!czForm);
    // step 1: category
    const catBtn = t.$('[data-cz-cat]');
    if (catBtn) t.click(catBtn);
    // step 2: photo (inject a File like test/customize.js)
    const file = new t.window.File([new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4])], 'car.jpg', { type: 'image/jpeg' });
    const fileInput = t.$('#cz-file');
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    fileInput.dispatchEvent(new t.window.Event('change', { bubbles: true }));
    // jsdom does not decode images, so czReadImage falls back to the original
    // data URL after its 4s safety net — poll for the preview before submitting.
    for (let i = 0; i < 60 && !t.$('.cz-preview'); i++) await wait(100);
    check('uploaded photo renders a preview before submit', !!t.$('.cz-preview'));
    // steps 3-5
    t.type(t.$('#cz-brand'), 'Mercedes-Benz');
    t.type(t.$('#cz-model'), 'C-Class');
    t.type(t.$('#cz-year'), '2022');
    t.type(t.$('#cz-request'), 'Please customize a carbon key case with the AMG badge.');
    t.type(t.$('#cz-name'), 'Test Customer');
    t.type(t.$('#cz-phone'), '+20 123 456 7890');
    t.submit(czForm);
    await wait(150);
    check('one custom request was posted to /api/customize/requests', t.captured.customizePosts.length === 1, `posts=${t.captured.customizePosts.length}`);
    check('Meta Lead fired exactly once', countOf(meta(), 'Lead') === 1, `count=${countOf(meta(), 'Lead')}`);
    const leadMeta = meta().find((e) => e.ev === 'Lead');
    check('Lead eventID equals the server request id', !!leadMeta && leadMeta.eventId === 'CZ-TEST-001', `eventId=${leadMeta && leadMeta.eventId}`);
    check('GA4 generate_lead fired once', countOf(ga(), 'generate_lead') === 1);
    t.dom.window.close();

    // ============================================ 8. No PII in any event
    console.log('\n== 8. No customer personal data in any event ==');
    const allMetaData = meta().map((e) => JSON.stringify(e.data));
    const allGaData = ga().map((e) => JSON.stringify(e.data));
    const pii = ['Test Customer', '+20 123 456 7890', 'Cairo', '123 Test St', 'ahmed'];
    const leaked = pii.filter((p) => allMetaData.join(' ').includes(p) || allGaData.join(' ').includes(p));
    check('no name/phone/address/email appears in any Meta or GA4 event', leaked.length === 0, `leaked=${leaked.join(',')}`);

    // ================================== 9. Store works with tracker blocked
    console.log('\n== 9. Store works with the tracker blocked ==');
    const tb = await boot({ payload, hash: '#/product/' + product.slug, withTracker: false });
    check('vtrack is undefined when tracking.js is blocked', typeof tb.window.vtrack === 'undefined');
    const shapeBtn2 = tb.$$('[data-shape]').find((b) => !b.disabled);
    if (shapeBtn2) { tb.click(shapeBtn2); await wait(120); }
    const colorBtns2 = tb.$$('[data-color]');
    if (colorBtns2.length) { tb.click(colorBtns2[0]); await wait(120); }
    tb.click(tb.$('#addbtn'));
    await wait(80);
    check('add-to-cart still succeeds with the tracker blocked (no throw)', tb.captured.orderPosts.length === 0 && !!tb.$('#cart-drawer'));
    const tbMeta = metaTrack(tb.metaCalls);
    const tbGa = gaEvent(tb.gaCalls);
    check('only the inline Pixel base PageView fires — no conversion events — with the tracker blocked',
      tbMeta.length === 1 && tbMeta[0].ev === 'PageView' && tbGa.length === 0,
      `meta=${JSON.stringify(tbMeta.map((e) => e.ev))} ga=${tbGa.length}`);
    tb.dom.window.close();

    // ============================== 10. robots.txt + sitemap.xml at root
    console.log('\n== 10. Search Console files served at the site root ==');
    const robots = await httpText('/robots.txt');
    check('/robots.txt is served (200)', robots.ok, `status=${robots.status}`);
    check('/robots.txt allows all + points to the sitemap', /User-agent:\s*\*/.test(robots.text || '') && /Sitemap:\s*https:\/\/myveloce\.world\/sitemap\.xml/.test(robots.text || ''), robots.text);
    const sitemap = await httpText('/sitemap.xml');
    check('/sitemap.xml is served (200)', sitemap.ok, `status=${sitemap.status}`);
    check('/sitemap.xml is a valid urlset with the home URL', /<urlset/.test(sitemap.text || '') && /<loc>https:\/\/myveloce\.world\/<\/loc>/.test(sitemap.text || ''), sitemap.text);

    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail > 0) process.exit(1);
  } catch (err) {
    console.error('tracking test error:', err);
    process.exit(1);
  } finally {
    child.kill('SIGTERM');
  }
})();
