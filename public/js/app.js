/* ==========================================================================
   VELOCCI — Storefront application (single-file client SPA)
   Loads the shared store once, renders the whole site, and keeps the cart in
   localStorage. Reads live data from /api/data so admin changes reflect.
   Build 20260919c — Shape images: a catalogue shape the admin gave an
   uploaded image to (Admin → Shapes / the Products editor's Key Shapes
   rows, stored in Supabase Storage's public `shape-images` bucket) is
   rendered as that real image card on every selector (product page, Quick
   Add, Fitment Finder, Key Guide); shapes without an image keep the
   generated silhouette, and a stored URL that stops working falls back to
   the silhouette too (error listener in init()). Builds on the
   20260918d base — Shape management: every key-shape selector and every
   shape label reads the key-shape catalogue served by /api/data (Admin →
   Shapes) — localized EN/AR names, catalogue order, and a shape hidden in
   the admin panel disappears from the storefront everywhere; the 20260918c
   base
   (per-shape stock toggle, add/remove, reorder in the Products editor +
   Key shapes column), the Nano Ceramic Coating optional extra (Key Holder /
   Key Case only, flat +EGP 100 per coated cart line), the mobile UX pass,
   the two-step Quick Add flow, and editable brand logos/names.
   No public admin entry anywhere in the customer-facing nav.
   ========================================================================== */
(function () {
  'use strict';
  const $ = (s, root) => (root || document).querySelector(s);
  const $$ = (s, root) => Array.from((root || document).querySelectorAll(s));
  const main = () => $('#main');

  const state = {
    data: null,
    lang: 'en',
    cart: [],
    fitment: null,          // { brand, model, year, shape }
    fitStep: 0,             // which fitment step is active (1 brand, 2 model, 3 year, 4 shape)
    route: { name: 'home', params: {} },
    productShape: {},       // pdp selected key shape per productId
    productColor: {},       // pdp selected color variant per productId
    productCoating: {},     // pdp Nano Ceramic Coating opt-in per productId
    productQty: 1,
    productOption: 0,       // complete-your-set combo index
    lastOrder: null,        // most recently placed order, for the thank-you page
    // The discount code validated by POST /api/validate-discount against
    // Admin → Discounts, or null. Only the code's CONFIGURATION is stored —
    // the amount is recomputed from the cart on every cartTotals(), so adding
    // or removing an item can never leave a stale saving on screen.
    discount: null,
    // Customize request flow — kept here (not in the DOM) so nothing the
    // customer typed is lost when they navigate back and forth.
    customize: {
      category: '',
      photo: '', photoName: '', photoSize: 0,
      carBrand: '', carModel: '', modelYear: '', carDetails: '',
      request: '',
      fullName: '', phone: '', whatsapp: '', email: '',
      preferredContact: 'Phone', additionalNotes: '',
      clientKey: '',
      submitting: false,
      errors: {},
      success: null,
    },
  };

  const LANG_KEY = 'velocci_lang';
  const CART_KEY = 'velocci_cart';
  const FIT_KEY = 'velocci_fitment';

  // ------------------------------------------------------------------ i18n
  function t(key, vars, lang) {
    const L = (state.data && state.data.languages.dict) || {};
    const dict = L[lang || state.lang] || L.en || {};
    let s = dict[key] != null ? dict[key] : (L.en[key] != null ? L.en[key] : key);
    if (vars) {
      for (const k in vars) s = s.split('{' + k + '}').join(vars[k]);
    }
    return s;
  }
  const pt = (key, vars) => t(key, vars, state.lang);
  const L = () => state.lang;
  const A = () => state.lang === 'ar';
  const brandName = (b) => (b && (b['name_' + L()] || b.name_en)) || '';

  // Brand logos: the record's own uploaded logo (Admin → Brands) wins; brands
  // that have never had one keep the shipped /img/logos/<slug> file.
  const brandLogo = (b, h) => VEL.brandLogoImg(
    (b && b.slug) || '',
    { h, src: (b && b.logo) || '', alt: brandName(b) || ((b && b.slug) || '') }
  );

  // Pick a category-balanced subset so curated sections never look monotone.
  function pickBalanced(list, n) {
    const cats = ['keycase', 'keyholder', 'medal'];
    const pools = cats.map(c => list.filter(p => p.category === c));
    const ordered = [...pools[0], ...pools[2], ...pools[1]]; // case, medal, holder
    return ordered.slice(0, n);
  }

  // Render the hero headline; the middle line is highlighted in gold
  // (mirrors "LUXURY FOR / THE KEY YOU / CARRY EVERY DAY").
  function heroHeadline(raw) {
    const lines = String(raw || '').split('\n').filter(x => x && x.trim());
    const total = lines.length;
    return lines.map((line, i) => {
      // First line dark, all subsequent lines gold (matches reference design)
      const cls = (total >= 2 && i >= 1) ? ' class="gold"' : '';
      return `<span${cls}>${VEL.esc(line)}</span>`;
    }).join('<br>');
  }
  const prodName = (p) => (p && (p['name_' + L()] || p.name_en)) || '';

  // ------------------------------------------------------------------------
  // KEY SHAPES — Shape management: the catalogue Admin → Shapes manages.
  // Every selector (product page, Quick Add, Fitment Finder) and every shape
  // label read this list. An empty or missing catalogue (legacy data,
  // migration pending) keeps the classic behaviour — product availability
  // flags alone decide. A code NOT in the catalogue is a product-local
  // custom shape (the Products editor can add those) and stays sellable;
  // only catalogue-listed shapes are subject to the catalogue's hide flag.
  // ------------------------------------------------------------------------
  const catalogShapes = () => (state.data && Array.isArray(state.data.shapes)) ? state.data.shapes : [];
  const shapeDef = (code) => catalogShapes().find(s => String(s.code || '').toUpperCase() === String(code || '').toUpperCase());
  const shapeVisible = (code) => {
    const cats = catalogShapes();
    if (!cats.length) return true;               // no catalogue → no restriction
    const def = shapeDef(code);
    if (!def) return true;                       // product-local custom shape
    return def.active !== false;                 // catalogue shape: not hidden
  };
  const shapeSortIndex = (code) => { const def = shapeDef(code); return def ? (Number(def.order) || 0) : 9999; };
  // Localized display name — the catalogue's EN/AR name, or the classic
  // "Shape A" label when the catalogue has no name for the code.
  function shapeLabel(code) {
    const def = shapeDef(code);
    const nm = def && (L() === 'ar' ? def.name_ar : def.name_en);
    return (nm && String(nm).trim()) ? nm : (pt('shape') + ' ' + code);
  }
  // The visual every selector renders for a shape: the image the admin uploaded
  // for that catalogue shape (Admin → Shapes / the Products editor's Key
  // Shapes rows) when it has one — shown as a real image card — otherwise the
  // generated silhouette the storefront has always used. A broken image URL
  // also falls back to the silhouette (error listener registered in init()).
  function shapeVisual(code, opts) {
    const def = shapeDef(code);
    const url = def && typeof def.image_url === 'string' ? def.image_url.trim() : '';
    if (url) {
      const w = (opts && opts.w) || 60;
      const h = (opts && opts.h) || 92;
      return `<img class="shape-img" src="${VEL.esc(url)}" alt="${VEL.esc(shapeLabel(code))}" data-code="${VEL.esc(String(code || '').toUpperCase())}" width="${w}" height="${h}" loading="lazy">`;
    }
    return VEL.keyShapeSVG(code, opts);
  }
  // The codes the Fitment Finder offers (catalogue order, hidden shapes
  // removed) — falls back to the classic A–D when there is no catalogue.
  function fitShapeCodes() {
    const cats = catalogShapes();
    if (!cats.length) return ['A', 'B', 'C', 'D'];
    return cats.filter(s => s.active !== false)
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map(s => String(s.code || '').toUpperCase())
      .filter(Boolean);
  }
  // The shape options a product offers, catalogue-aware: hidden shapes drop
  // out entirely, the rest keep the product's availability flag, sorted in
  // catalogue order (legacy order is preserved when there is no catalogue).
  function productShapes(p) {
    const list = (p.keyShapes || []).filter(sh => shapeVisible(sh.shape));
    if (catalogShapes().length) list.sort((a, b) => shapeSortIndex(a.shape) - shapeSortIndex(b.shape));
    return list;
  }

  // Field pick — choose localised text or fallback to EN
  function fld(obj, base) {
    if (!obj) return '';
    const loc = obj[base + '_' + L()];
    if (loc && String(loc).trim()) return loc;
    return obj[base + '_en]'] || obj[base + '_en'] || obj[base] || '';
  }

  function setLang(lang) { state.lang = lang; localStorage.setItem(LANG_KEY, lang); document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; }

  // ------------------------------------------------------------------ cart
  function loadCart() { try { state.cart = JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch (e) { state.cart = []; } }
  function saveCart() { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); renderCartBadge(); renderCartDrawer(); renderCheckoutTotals(); }
  function cartCount() { return state.cart.reduce((s, i) => s + i.qty, 0); }

  function currentFitment() {
    const f = state.fitment || {};
    return { brand: f.brand || '', model: f.model || '', year: (f.year != null ? String(f.year) : '') };
  }
  // inherit the active vehicle from an existing cart item of the same brand, else the current context
  function fitForItem(prod) {
    const it = state.cart.find(i => { const p = product(i.productId); return p && p.brandSlug === prod.brandSlug && i.fitment && (i.fitment.brand || i.fitment.model || i.fitment.year); });
    return (it && it.fitment) ? it.fitment : currentFitment();
  }
  // localized vehicle line (Brand · Model · Year) — falls back to brand name alone
  function vehicleLabel(fit) {
    if (!fit) return '';
    const parts = [];
    if (fit.brand) { const b = brand(fit.brand); parts.push(b ? brandName(b) : fit.brand); }
    if (fit.model) parts.push(fit.model);
    if (fit.year) parts.push(String(fit.year));
    return parts.join(' · ');
  }
  // sub-line markup for a cart item: shows the fitted vehicle, or brand + shape
  function cartItemMeta(it, opts) {
    opts = opts || {};
    const style = opts.style ? ` style="${opts.style}"` : '';
    const v = vehicleLabel(it.fitment);
    const shapePart = it.keyShape ? shapeLabel(it.keyShape) : '';
    const colorPart = it.color && it.color.hex ? `${colorDot(it.color, 10)} ${VEL.esc(colorLabel(it.color))}` : '';
    const suffix = [shapePart ? VESt(shapePart) : '', colorPart].filter(Boolean).join(' · ');
    if (v) return `<div class="di-vehicle"${style}>${VEL.esc(v)}${suffix ? ' · ' + suffix : ''}</div>`;
    return `<div class="di-meta"${style}>${VEL.esc(brandName(brandOfAsset(it.prod)))}${suffix ? ' · ' + suffix : ''}</div>`;
  }

  // opts.color — the color variant the customer picked (from the product's own
  // admin-managed list). opts.coating — the Nano Ceramic Coating opt-in (Key
  // Holder / Key Case lines only). Both snapshots travel through
  // cart → checkout → order, so what the customer chose is what the shop
  // fulfills. Coated and un-coated additions of the same variant stay
  // SEPARATE lines, so a merge can never silently change what an existing
  // line costs.
  const addedButtons = new WeakMap();
  function confirmAdded(button) {
    if (!button) return;
    const previous = addedButtons.get(button);
    if (previous) clearTimeout(previous.timer);
    const original = previous ? previous.original : button.innerHTML;
    button.classList.add('is-added');
    button.setAttribute('aria-live', 'polite');
    button.textContent = '✓ ' + (L() === 'ar' ? 'تمت الإضافة' : 'Added');
    const timer = setTimeout(() => {
      button.innerHTML = original;
      button.classList.remove('is-added');
      addedButtons.delete(button);
    }, 2400);
    addedButtons.set(button, { original, timer });
  }

  function addToCart(productId, keyShape, qty, opts) {
    opts = opts || {};
    const prod = product(productId);
    if (!prod) return;
    const previousCart = JSON.stringify(state.cart);
    const fit = opts.fitment || fitForItem(prod);
    const color = opts.color || null;
    const colorId = color ? (color.id || '') : '';
    const coating = opts.coating === true && coatingEligible(prod);
    // if already in cart with same shape AND color AND coating, bump qty
    const existing = state.cart.find(i => i.productId === productId && i.keyShape === (keyShape || '') && (i.colorId || '') === colorId && !!i.coating === coating);
    if (existing) { existing.qty += (qty || 1); existing.fitment = existing.fitment || fit; }
    else {
      state.cart.push({ productId, keyShape: keyShape || '', qty: qty || 1, fitment: fit, colorId, color, coating });
    }
    try { saveCart(); } catch (error) {
      state.cart = JSON.parse(previousCart);
      renderCartBadge(); renderCartDrawer();
      notify(L() === 'ar' ? 'تعذرت الإضافة. يرجى المحاولة مجددًا.' : 'Unable to add. Please try again.');
      return false;
    }
    // <-- ADD (tracking AddToCart / add_to_cart; fires only after the cart was saved)
    if (window.vtrack) window.vtrack.addToCart(prod.id, prod.name_en, prod.price, qty || 1);
    confirmAdded(opts.button);
    if (opts.openCart === true) { openCart(); }
    notify(L() === 'ar' ? 'تمت الإضافة' : 'Added', 'gold');
    return true;
  }

  // Cart lines are keyed by product + shape + color + coating — the same
  // identity addToCart merges on, so qty/remove always hit the exact line the
  // customer sees (a coated line and its un-coated twin never collide).
  function sameLine(i, productId, keyShape, colorId, coating) {
    return i.productId === productId && i.keyShape === keyShape
      && (i.colorId || '') === (colorId || '') && !!i.coating === (coating === true);
  }

  function setQty(productId, keyShape, colorId, coating, qty) {
    const item = state.cart.find(i => sameLine(i, productId, keyShape, colorId, coating));
    if (!item) return;
    qty = parseInt(qty) || 1;
    if (qty <= 0) { state.cart = state.cart.filter(i => !sameLine(i, productId, keyShape, colorId, coating)); }
    else item.qty = qty;
    saveCart();
  }
  function removeCartItem(productId, keyShape, colorId, coating) { state.cart = state.cart.filter(i => !sameLine(i, productId, keyShape, colorId, coating)); saveCart(); }

  // Cart totals — mirrors server logic (full set => bundle discount,
  // coated line => flat Nano Ceramic Coating fee)
  function cartTotals() {
    const items = state.cart.map(item => {
      const prod = product(item.productId);
      return { ...item, prod };
    }).filter(i => i.prod);
    let subtotal = 0;
    let coatingFee = 0;
    const byBrand = {};
    for (const it of items) {
      subtotal += it.prod.price * it.qty;
      // One flat fee per COATED LINE — never × qty. Eligibility is re-checked
      // here (and authoritatively on the server) so an ineligible product can
      // never carry the fee, even from a hand-edited localStorage cart.
      if (it.coating && coatingEligible(it.prod)) coatingFee += COATING_FEE;
      const b = byBrand[it.prod.brandSlug] = byBrand[it.prod.brandSlug] || { cats: {}, lineTotal: 0 };
      b.cats[it.prod.category] = true;
      b.lineTotal += it.prod.price * it.qty;
    }
    let bundleDiscount = 0, bundleSubtotal = 0;
    const bundles = state.data.bundles || [];
    for (const slug in byBrand) {
      const b = byBrand[slug];
      if (b.cats.keycase && b.cats.keyholder && b.cats.medal) {
        const bundle = bundles.find(x => x.brandSlug === slug);
        if (bundle && bundle.active) {
          bundleDiscount += Math.max(0, bundle.normalTotal - bundle.bundlePrice);
          bundleSubtotal += b.lineTotal;
        }
      }
    }
    const shipFee = state.data.settings.shippingFee || 0;
    const threshold = state.data.settings.freeShippingThreshold || 0;
    const deliveryFee = subtotal >= threshold ? 0 : shipFee;

    // Discount code (Admin → Discounts). Mirrors lib/discounts.js for display;
    // the server re-checks the code and recomputes this when the order is
    // placed, so the number on screen can never be the one that gets charged
    // if they disagree.
    let discount = 0;
    const code = state.discount;
    if (code && code.code) {
      if (subtotal < (code.minOrder || 0)) {
        state.discount = null; // the cart dropped under the code's minimum
      } else {
        const raw = code.type === 'fixed' ? (code.value || 0) : subtotal * ((code.value || 0) / 100);
        const headroom = Math.max(0, subtotal - bundleDiscount);
        discount = Math.round(Math.max(0, Math.min(raw, headroom)));
      }
    }

    // The coating fee is an ADDITIONAL charge (like the delivery fee): it is
    // never reduced by bundle or discount-code savings, and it never changes
    // the product prices themselves.
    const total = subtotal - bundleDiscount - discount + deliveryFee + coatingFee;
    return {
      items, subtotal, bundleDiscount, bundleSubtotal, deliveryFee, discount, coatingFee, total,
      discountCode: state.discount ? state.discount.code : null,
    };
  }

  // ------------------------------------------------------------------ nano ceramic coating
  // Optional extra for KEY HOLDERS and KEY CASES ONLY (replaces the old,
  // purely cosmetic Premium Gift Packaging checkbox). One flat EGP 100 per
  // cart LINE that opts in — never multiplied by the line qty, never a
  // percentage of the product price, EGP 0 when not selected.
  //
  // The copy is inline EN/AR (the DISCOPY pattern) so the feature never
  // depends on a dictionary migration, and the SERVER re-checks category
  // eligibility and re-prices every order (the colors/discounts contract):
  // what is rendered here is display, what is charged is recomputed in
  // server.js, so a hand-edited localStorage line can never change the price.
  const COATING_FEE = 100;
  const COATING_CATS = ['keycase', 'keyholder'];
  const coatingEligible = (p) => !!p && COATING_CATS.indexOf(p.category) >= 0;
  const COATCOPY = {
    label: { en: 'Nano Ceramic Coating', ar: 'طلاء نانو سيراميك' },
    desc: {
      en: 'Add a nano ceramic coating to your Key Holder and Key Case for extra protection and durability.',
      ar: 'أضف طبقة نانو سيراميك إلى حامل المفاتيح وجراب المفاتيح لمزيد من الحماية والمتانة.',
    },
    optional: { en: 'Optional extra', ar: 'إضافة اختيارية' },
  };
  const ccopy = (key) => { const v = COATCOPY[key] || COATCOPY.label; return A() ? v.ar : v.en; };
  const COATING_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="16" height="16" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V5z"/><path d="M9 12l2 2 4-4"/></svg>';
  // One shared totals row so the cart drawer, the checkout summary and the
  // order-success page always show the same coating fee in the same words.
  const coatingRowHTML = (totals) => ((totals && totals.coatingFee || 0) > 0
    ? `<div class="row"><span>${VEL.esc(ccopy('label'))}</span><span class="coat-fee">+ ${VEL.money(totals.coatingFee)}</span></div>`
    : '');
  // One shared per-line chip so every surface marks a coated item identically.
  const coatingChipHTML = () => `<span class="coat-chip">${COATING_SVG} ${VEL.esc(ccopy('label'))} · + ${VEL.money(COATING_FEE)}</span>`;

  // ------------------------------------------------------------------ discounts
  // Copy is inline EN/AR (the same pattern the InstaPay block uses) rather
  // than dictionary keys: the dictionary lives in the database, and turning
  // this feature on must never depend on a data migration.
  const DISCOPY = {
    label: { en: 'Discount code', ar: 'كود الخصم' },
    placeholder: { en: 'Enter code', ar: 'أدخل الكود' },
    apply: { en: 'Apply', ar: 'تطبيق' },
    remove: { en: 'Remove', ar: 'إزالة' },
    checking: { en: 'Checking…', ar: 'جارٍ التحقق…' },
    applied: { en: 'Discount applied', ar: 'تم تطبيق الخصم' },
  };
  const DISCOUNT_REASONS = {
    invalid: { en: 'Enter a discount code.', ar: 'أدخل كود الخصم.' },
    not_found: { en: 'That code is not valid.', ar: 'هذا الكود غير صالح.' },
    inactive: { en: 'That code is no longer active.', ar: 'هذا الكود غير مفعل الآن.' },
    expired: { en: 'That code has expired.', ar: 'انتهت صلاحية هذا الكود.' },
    exhausted: { en: 'That code has reached its usage limit.', ar: 'وصل هذا الكود إلى الحد الأقصى للاستخدام.' },
    min_order: { en: 'That code needs a larger order.', ar: 'هذا الكود يتطلب طلباً أكبر.' },
    error: { en: 'Could not check that code. Try again.', ar: 'تعذر التحقق من الكود. حاول مرة أخرى.' },
  };
  const dcopy = (key) => { const v = DISCOPY[key] || DISCOPY.label; return A() ? v.ar : v.en; };
  const discountReasonText = (reason) => {
    const v = DISCOUNT_REASONS[reason] || DISCOUNT_REASONS.not_found;
    return A() ? v.ar : v.en;
  };
  // One shared row so the cart drawer and the checkout summary always explain
  // the same total in the same words.
  const discountRowHTML = (totals) => (totals.discount > 0
    ? `<div class="row"><span>${VEL.esc(dcopy('label'))} <span class="discount-code-tag">${VEL.esc(totals.discountCode || '')}</span></span><span class="disc">− ${VEL.money(totals.discount)}</span></div>`
    : '');

  // The single discount-code entry point. There is exactly one of these: the
  // cart drawer shows the resulting saving through discountRowHTML() and the
  // same cartTotals(), so the two never disagree.
  function discountBoxHTML(totals) {
    if (state.discount && state.discount.code) {
      return `<div class="discount-box is-applied">
        <div class="discount-applied">
          <div class="discount-applied-main">
            <span class="discount-ok">✓ ${VEL.esc(dcopy('applied'))}</span>
            <span class="discount-code-tag lg">${VEL.esc(state.discount.code)}</span>
          </div>
          <div class="discount-applied-side">
            <span class="disc">− ${VEL.money(totals.discount || 0)}</span>
            <button type="button" class="discount-remove" id="discount-remove" aria-label="${VEL.esc(dcopy('remove'))}">✕</button>
          </div>
        </div>
      </div>`;
    }
    return `<div class="discount-box">
      <label class="discount-label" for="discount-code-input">${VEL.esc(dcopy('label'))}</label>
      <div class="discount-row">
        <input type="text" id="discount-code-input" class="discount-input" placeholder="${VEL.esc(dcopy('placeholder'))}" maxlength="40" autocomplete="off" spellcheck="false">
        <button type="button" class="discount-apply" id="discount-apply">${VEL.esc(dcopy('apply'))}</button>
      </div>
      <div class="discount-msg" id="discount-msg" role="status" hidden></div>
    </div>`;
  }

  // Everything inside #checkout-totals. Re-rendered on its own when a code is
  // applied or removed, so the customer's typed name / phone / address in the
  // checkout form are never cleared out from under them.
  function checkoutTotalsHTML(totals) {
    const saved = (totals.bundleDiscount || 0) + (totals.discount || 0);
    return `${discountBoxHTML(totals)}
      <div class="summary">
        <div class="row"><span>${pt('subtotal')}</span><span>${VEL.money(totals.subtotal)}</span></div>
        <div class="row"><span>${pt('bundle_discount')}</span><span class="mut">${totals.bundleDiscount ? '− ' + VEL.money(totals.bundleDiscount) : VEL.money(0)}</span></div>
        ${discountRowHTML(totals)}
        ${coatingRowHTML(totals)}
        <div class="row"><span>${pt('delivery_fee')}</span><span class="mut">${totals.deliveryFee ? VEL.money(totals.deliveryFee) : pt('free')}</span></div>
        ${shippingProgressHTML(totals)}
        <div class="row total"><span>${pt('total')}</span><span>${VEL.money(totals.total)}</span></div>
      </div>
      ${saved > 0 ? `<div class="free" style="color:#5b8a54;font-size:12px;font-weight:700">✓ ${pt('you_saved', { n: Math.round(saved).toLocaleString('en-US') })}</div>` : ''}`;
  }

  function renderCheckoutTotals() {
    const host = $('#checkout-totals');
    if (!host) return;
    const totals = cartTotals();
    host.innerHTML = checkoutTotalsHTML(totals);
    updateInstapayDue(totals);
    bindDiscount();
    renderCartBadge();
  }

  // Validates the typed code against Admin → Discounts. The server answers
  // with the code's configuration (never an amount we then trust blindly):
  // cartTotals() re-derives the saving from the current cart every render, so
  // adding or removing an item after applying a code stays correct.
  function applyDiscountCode(rawValue, report) {
    const say = report || (() => {});
    const code = String(rawValue || '').trim().toUpperCase();
    if (!code) { say(discountReasonText('invalid'), 'bad'); return; }

    const btn = $('#discount-apply');
    if (btn) { btn.disabled = true; btn.textContent = dcopy('checking'); }

    fetch('/api/validate-discount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, cart: state.cart }),
    })
      .then(r => r.json().catch(() => ({})))
      .then((j) => {
        if (j && j.ok) {
          state.discount = {
            code: j.code || code,
            type: j.type,
            value: Number(j.value) || 0,
            minOrder: Number(j.minOrder) || 0,
          };
          notify(A() ? 'تم تطبيق كود الخصم' : 'Discount code applied');
          renderCheckoutTotals();
          return;
        }
        say(discountReasonText(j && j.reason), 'bad');
        if (btn) { btn.disabled = false; btn.textContent = dcopy('apply'); }
      })
      .catch(() => {
        say(discountReasonText('error'), 'bad');
        if (btn) { btn.disabled = false; btn.textContent = dcopy('apply'); }
      });
  }

  function bindDiscount() {
    const input = $('#discount-code-input');
    const applyBtn = $('#discount-apply');
    const removeBtn = $('#discount-remove');
    if (!input && !removeBtn) return;

    const say = (text, kind) => {
      const el = $('#discount-msg');
      if (!el) return;
      el.textContent = text;
      el.className = 'discount-msg' + (kind ? ' ' + kind : '');
      el.hidden = !text;
    };

    if (applyBtn) applyBtn.addEventListener('click', () => applyDiscountCode(input && input.value, say));
    // Enter in the field applies the code; it must not submit the order.
    if (input) input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyDiscountCode(input.value, say); }
    });
    if (removeBtn) removeBtn.addEventListener('click', () => {
      state.discount = null;
      notify(A() ? 'تم إزالة كود الخصم' : 'Discount code removed');
      renderCheckoutTotals();
    });
  }

  function product(id) { return (state.data && state.data.products.find(p => p.id === id)) || null; }
  function brand(slug) { return (state.data && state.data.brands.find(b => b.slug === slug)) || null; }
  function brandOfAsset(prod) { return brand(prod.brandSlug); }
  function bundleOfBrand(slug) { return (state.data && state.data.bundles.find(b => b.brandSlug === slug)) || null; }

  // Bundle set items for a brand
  function brandSetItems(slug) {
    const caseProd = state.data.products.find(p => p.brandSlug === slug && p.category === 'keycase');
    const holderProd = state.data.products.find(p => p.brandSlug === slug && p.category === 'keyholder');
    const medalProd = state.data.products.find(p => p.brandSlug === slug && p.category === 'medal');
    return { keyCase: caseProd, keyHolder: holderProd, medal: medalProd };
  }

  // Cart items of a given brand (dedupe by category)
  function cartHasBrandCat(slug, cat) { return state.cart.some(i => { const p = product(i.productId); return p && p.brandSlug === slug && p.category === cat; }); }
  function cartHasProduct(id) { return state.cart.some(i => i.productId === id); }

  // ============================================================ COLOR VARIANTS
  // A product's colors come straight from the catalog (Admin → Products →
  // Colors). Nothing here is hard-coded: the storefront renders exactly the
  // enabled colors stored for that product, in the admin's order.
  function colorsOf(p) { return (p && Array.isArray(p.colors)) ? p.colors.filter(c => c && c.hex) : []; }
  function activeColorsOf(p) { return colorsOf(p).filter(c => c.enabled !== false); }
  function colorLabel(c) { return c ? (L() === 'ar' ? (c.name_ar || c.name_en) : (c.name_en || c.name_ar)) || '' : ''; }
  // A filled circle straight from the HEX value — the one color preview used
  // everywhere (PDP, quick-add, cart, checkout, success, cards).
  function colorDot(c, size, extra) {
    const s = size || 14;
    return `<span class="cdot ${extra || ''}" style="--cdot:${VEL.esc(c.hex)};width:${s}px;height:${s}px;background:${VEL.esc(c.hex)}" title="${VEL.esc(colorLabel(c))}" aria-label="${VEL.esc(colorLabel(c))}"></span>`;
  }

  // ================================================================ RENDER
  const app = () => $('#app');
  // Product imagery. The first NON-EMPTY entry of products.images is the main
  // image; a product without one shows the generated artwork for its category
  // and brand — the same picture the seed uses — instead of a broken-image icon
  // (the previous fallback, /img/detail_a.png, is not a file the site ships).
  // `artwork(p)` is also what every product <img data-fallback> swaps to when
  // its real source fails to load (a library image that was removed, a Storage
  // object that is no longer public, an offline CDN), see init().
  const artwork = (p) => {
    const type = (p && p.category) ? String(p.category) : 'product';
    const brandQ = (p && p.brandSlug) ? '&brand=' + encodeURIComponent(p.brandSlug) : '';
    return '/img/asset.svg?type=' + encodeURIComponent(type) + brandQ;
  };
  const img = (p) => {
    const list = (p && Array.isArray(p.images)) ? p.images : [];
    const first = list.find((u) => typeof u === 'string' && u.trim());
    return first ? first.trim() : artwork(p);
  };
  // `onerror` fallback attribute for a product <img>: the artwork URL is
  // attribute-escaped and never contains quotes, so it is safe inside the tag.
  const imgFallbackAttr = (p) => ` data-fallback="${VEL.esc(artwork(p))}"`;
  const catLabel = (c) => ({ keycase: pt('key_cases'), keyholder: pt('key_holders'), medal: pt('car_medals') }[c] || c);

  function productCard(p, opts) {
    opts = opts || {};
    const br = brandOfAsset(p);
    const deliveryLabel = p.preorder ? (L()==='ar'?'طلب مسبق':'Pre-order') : '';
    const brandLogo = br ? `<img src="${VEL.brandLogoUrl(br.slug)}" alt="${VEL.esc(brandName(br))}" class="pc-brand-logo" loading="lazy">` : '';
    // available color variants of THIS product (admin order, max 6 dots)
    const pcolors = activeColorsOf(p);
    const shown = pcolors.slice(0, 6);
    const swatchesHTML = pcolors.length ? `<div class="pc-colors" aria-label="${VEL.esc(pt('colors'))}">
      ${shown.map(c => colorDot(c, 12)).join('')}${pcolors.length > shown.length ? `<span class="pc-colors-more">+${pcolors.length - shown.length}</span>` : ''}
    </div>` : '';
    return `<article class="product-card reveal ${opts.fadeClass || ''}" data-slug="${p.slug}">
      <div class="media">
        <a href="#/product/${p.slug}"><img src="${img(p)}" alt="${VEL.esc(p.name_en)}" loading="lazy"${imgFallbackAttr(p)}></a>
        ${(p.badge_en && L() === 'en') ? `<span class="badge">${VEL.esc(p.badge_en)}</span>` : (p.badge_ar && L() === 'ar') ? `<span class="badge">${VEL.esc(p.badge_ar)}</span>` : ''}
        ${p.discount ? `<span class="disc">-${p.discount}%</span>` : ''}
        ${deliveryLabel ? `<span class="badge badge-bottom">${deliveryLabel}</span>` : ''}
      </div>
      <div class="body">
        <span class="cat">${brandLogo}<span class="cat-text">${VEL.esc(brandName(br))}</span></span>
        <a href="#/product/${p.slug}" class="name">${VEL.esc(prodName(p))}</a>
        ${swatchesHTML}
        <div class="price-row">
          <span class="price">${VEL.money(p.price)}</span>
          ${p.oldPrice ? `<span class="old">${VEL.money(p.oldPrice)}</span>` : ''}
        </div>
        <div class="card-footer">
          <button class="btn btn-gold btn-sm btn-block add" data-add="${p.id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="14" height="14"><path d="M3 3h2l2 12h11l2-8H6"/><circle cx="9" cy="20" r="1"/><circle cx="17" cy="20" r="1"/></svg>${pt('add_to_cart')}</button>
        </div>
      </div>
    </article>`;
  }

  function productGrid(prods, opts) {
    prods = prods || [];
    if (!prods.length) {
      return `<div class="empty" style="grid-column:1/-1"><div class="em-ic">◆</div>${pt('no_products')}</div>`;
    }
    return `<div class="product-grid">${prods.map(p => productCard(p, opts)).join('')}</div>`;
  }

  // Section header
  function sectionHead(kicker, title, link) {
    return `<div class="section-head">
      <div><span class="kicker">${VEL.esc(kicker)}</span><h2>${VEL.esc(title)}</h2></div>
      ${link ? `<a class="link-all" href="${link}">${pt('view_all')} →</a>` : ''}
    </div>`;
  }

  // Benefits strip
  function benefitsHTML() {
    const items = [
      ['box', 'premium_materials', 'pm_sub'],
      ['fit', 'perfect_compatibility', 'pc_sub'],
      ['cash', 'cash_on_delivery', 'cod_sub'],
      ['return', 'easy_returns', 'er_sub']
    ];
    const ics = {
      box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M12 3 4 7v10l8 4 8-4V7z"/><path d="M4 7l8 4 8-4M12 11v10"/></svg>',
      fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="12" cy="6" r="2.4"/><path d="M12 9v5m0 0-3 6m3-6 3 6"/></svg>',
      cash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="12" cy="12" r="2.4"/><path d="M3 9h18M3 15h18"/><rect x="3" y="6" width="18" height="12" rx="2"/></svg>',
      return: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>'
    };
    return `<div class="benefits" data-section="benefits"><div class="container"><div class="inner">
      ${items.map(it => `<div class="benefit"><span class="ic">${ics[it[0]]}</span><div><b>${pt(it[1])}</b><span>${pt(it[2])}</span></div></div>`).join('')}
    </div></div></div>`;
  }

  // Natural per-language plural for the product count on brand cards
  function productsLabel(n) {
    if (L() === 'ar') {
      const two = n % 100;
      if (n === 0) return 'منتجات';
      if (n === 1) return 'منتج';
      if (n === 2) return 'منتجان';
      if (two >= 3 && two <= 10) return 'منتجات';
      return 'منتجًا';
    }
    return n === 1 ? 'product' : 'products';
  }

  function brandCard(b) {
    const count = state.data.products.filter(p => p.brandSlug === b.slug).length;
    const medal = state.data.products.find(p => p.brandSlug === b.slug && p.category === 'medal');
    const sculpturePreview = medal ? `<div class="brand-sculpture-preview"><img src="${img(medal)}" alt="" loading="lazy"></div>` : '';
    return `<a class="brand-tile" href="#/brand/${b.slug}">
      <span class="logo-circle">${brandLogo(b, 44)}</span>
      <span class="name">${VEL.esc(brandName(b))}</span>
      <span class="cat">${count} ${productsLabel(count)}</span>
      ${sculpturePreview}
    </a>`;
  }

  function brandsStrip(opts) {
    opts = opts || {};
    const list = state.data.brands || [];
    return `<div class="section brands-section" id="s-brands"><div class="container" data-section="brands">
      ${sectionHead(pt('shop_by_car_brand'), pt('shop_by_car_brand'), '#/brands')}
      <div class="brand-strip-wrap">
        <button class="brand-scroll-arrow brand-prev" id="brand-prev" aria-label="${pt('prev')}" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 6l-6 6 6 6"/></svg>
        </button>
        <div class="brand-strip" data-grid="home" id="brand-strip">
          ${list.map(b => brandCard(b)).join('')}
        </div>
        <button class="brand-scroll-arrow brand-next" id="brand-next" aria-label="${pt('next')}" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 6l6 6-6 6"/></svg>
        </button>
      </div>
    </div></div>`;
  }

  // ============================================================== HOMEPAGE
  function homeHTML() {
    const slides = (state.data.heroSlides || []).filter(s => s.active);
    const hero = slides[0] || { headline_en: 'LUXURY FOR THE KEY', sub_en: '' };
    let heroHTML = '';
    const slide = hero;
    heroHTML = `<section class="hero" data-section="hero">
      <div class="container">
        <div class="hero-slide">
          <div class="hero-copy">
            <div class="eyebrow">${VEL.esc(fld(slide, 'accent'))}</div>
            <h1>${heroHeadline(fld(slide, 'headline'))}</h1>
            <p>${VEL.esc(fld(slide, 'sub'))}</p>
            <div class="hero-actions">
              <a class="btn btn-gold" href="${fld(slide, 'btn1_link') || '#/category/keycases'}">${VEL.esc(fld(slide, 'btn1'))} <span class="btn-arrow">→</span></a>
              <a class="btn btn-ghost" href="${fld(slide, 'btn2_link') || '#/brands'}">${VEL.esc(fld(slide, 'btn2'))} <span class="btn-arrow">→</span></a>
            </div>
          </div>
          <div class="hero-media"><img src="${slide.image || '/img/hero.jpg'}" alt="VELOCE premium key accessory"></div>
        </div>
      </div>
    </section>`;

    // The Customize banner is deliberately NOT an Admin-reorderable home
    // section: it renders unconditionally, directly AFTER the "Complete Your
    // Set" section. If an admin has switched that section off (the API only
    // sends sections with enabled !== false), the banner still renders — at
    // the end of the homepage sections — so Customize is never unreachable.
    const sections = state.data.homeSections || [];
    let sectionsHtml = '';
    let bannerPlaced = false;
    sections.forEach((sec) => {
      const html = renderHomeSection(sec);
      sectionsHtml += html;
      if (!bannerPlaced && sec.type === 'completeset' && html) {
        sectionsHtml += customizeBannerSection();
        bannerPlaced = true;
      }
    });
    if (!bannerPlaced) sectionsHtml += customizeBannerSection();
    return heroHTML + sectionsHtml;
  }

  // "Find Your Key" entry banner on the homepage → the fitment wizard
  function fitCTA() {
    return `<section class="section fit-cta-section" data-section="fitcta">
      <div class="container">
        <div class="fit-cta" role="banner">
          <div class="fcta-txt">
            <span class="kicker">${pt('fitment_finder')}</span>
            <h2 class="fcta-title">${pt('find_your_key')}</h2>
            <p class="fcta-sub">${pt('choose_brand')}</p>
          </div>
          <div class="fcta-art" aria-hidden="true">
            ${VEL.keyShapeSVG('B', { color: 'var(--champagne)', w: 40, h: 62 })}
          </div>
          <a class="btn btn-gold" href="#/category/keycases">${pt('find_your_key')} →</a>
        </div>
      </div>
    </section>`;
  }

  function renderHomeSection(sec) {
    const base = `<div class="section">`;
    switch (sec.type) {
      case 'categoryNav': return categoryNavSection();
      case 'findYourKey': return findYourKeySection();
      case 'heroProduct': return heroProductSection();
      case 'brands': return brandsStrip();
      case 'bestsellers': return '';
      case 'newarrivals': {
        const list = state.data.products.filter(p => p.newArrival).slice(0, 4);
        return `<div class="section" id="s-${sec.id}"><div class="container">
          ${sectionHead(pt('new_arrivals'), pt('new_arrivals'), '#/collections')}
          ${productGrid(list)}
        </div></div>`;
      }
      case 'keycases': {
        const list = state.data.products.filter(p => p.category === 'keycase').slice(0, 4);
        return `<div class="section section-keycases" id="s-${sec.id}"><div class="container">
          ${sectionHead(pt('key_cases'), pt('key_cases'), '#/category/keycases')}
          <div class="keycases-cta"><a class="link-all" href="#/category/keycases">${pt('find_your_key')} →</a></div>
          ${productGrid(list)}
        </div></div>`;
      }
      case 'keyholders': {
        const list = state.data.products.filter(p => p.category === 'keyholder').slice(0, 4);
        return `<div class="section section-keyholders" id="s-${sec.id}"><div class="container">
          ${sectionHead(pt('key_holders'), pt('key_holders'), '#/category/keyholders')}
          ${productGrid(list)}
        </div></div>`;
      }
      case 'medals': {
        const list = state.data.products.filter(p => p.category === 'medal').slice(0, 8);
        return `<div class="section section-medals" id="s-${sec.id}"><div class="container">
          ${sectionHead(pt('car_medals'), pt('car_medals'), '#/category/medals')}
          ${productGrid(list)}
        </div></div>`;
      }
      case 'completeset': {
        return `<div class="section" id="s-${sec.id}"><div class="container">
          ${sectionHead(pt('complete_your_set'), pt('packages_sets'), '#/packages')}
          ${sampleBundleSection()}
        </div></div>`;
      }
      case 'benefits': return benefitsHTML();
      case 'limited': return '';
      case 'why': return '';
      case 'hero': return '';
      default: return '';
    }
  }

  // THREE MAIN CATEGORIES — premium product showcase
  function categoryNavSection() {
    const lang = L();
    // Use diverse product images for visual richness
    const products = state.data.products;
    const holderP = products.find(p => p.category === 'keyholder') || products[2];
    const caseP = products.find(p => p.category === 'keycase') || products[0];
    const medalP = products.find(p => p.category === 'medal') || products[3];
    const cats = [
      { name_en: 'Key Holders', name_ar: 'حاملات المفاتيح', link: '#/category/keyholders', img: img(holderP), sub_en: 'Illuminated 3D metal displays', sub_ar: 'حاملات مفاتيح معدنية فاخرة بتفاصيل ثلاثية الأبعاد', count: products.filter(p=>p.category==='keyholder').length },
      { name_en: 'Key Cases', name_ar: 'جرابات المفاتيح', link: '#/category/keycases', img: img(caseP), sub_en: 'Carbon fibre & leather cases', sub_ar: 'جرابات من ألياف الكربون والجلد', count: products.filter(p=>p.category==='keycase').length },
      { name_en: 'Car Medals', name_ar: 'ميداليات السيارات', link: '#/category/medals', img: img(medalP), sub_en: 'Collector-grade medals', sub_ar: 'ميداليات فاخرة للمقتنين', count: products.filter(p=>p.category==='medal').length },
    ];
    return `<section class="section section-catnav" data-section="catnav">
      <div class="container">
        <div class="catnav-grid">
          ${cats.map(c => `<a class="catnav-card has-img" href="${c.link}">
            <div class="catnav-img"><img src="${c.img}" alt="${VEL.esc(lang === 'ar' ? c.name_ar : c.name_en)}" loading="lazy"></div>
            <div class="catnav-body">
              <span class="catnav-count">${c.count} ${lang === 'ar' ? 'منتج' : 'products'}</span>
              <span class="catnav-name">${VEL.esc(lang === 'ar' ? c.name_ar : c.name_en)}</span>
              <span class="catnav-sub">${VEL.esc(lang === 'ar' ? c.sub_ar : c.sub_en)}</span>
              <span class="catnav-cta">${lang === 'ar' ? 'تسوق الآن' : 'Shop Now'} →</span>
            </div>
          </a>`).join('')}
        </div>
      </div>
    </section>`;
  }


  // FIND YOUR KEY — interactive 17-brand filter on homepage
  function findYourKeySection() {
    const lang = L();
    const FYK_BRANDS = ['mercedes-benz','bmw','mg','audi','hyundai','kia','peugeot','byd','gac','jetour','toyota','jeep','citroen','haval','cupra','volkswagen','skoda'];
    const brands = state.data.brands.filter(b => FYK_BRANDS.includes(b.slug));
    return `<section class="section section-findkey" data-section="findkey">
      <div class="container">
        <div class="findkey-card">
          <div class="findkey-content">
            <span class="findkey-kicker">${pt('fitment_finder')}</span>
            <h2 class="findkey-title">${pt('find_your_key')}</h2>
            <p class="findkey-desc">${lang === 'ar' ? 'اختر علامة سيارتك للعثور على المنتجات المتوافقة تمامًا مع مفتاحك.' : 'Select your car brand to find accessories perfectly compatible with your key.'}</p>
            <div class="fk-brand-strip">
              ${brands.map(b => `<a class="fk-brand" href="#/category/keycases?brand=${b.slug}" title="${VEL.esc(brandName(b))}">
                <span>${VEL.esc(brandName(b))}</span>
              </a>`).join('')}
            </div>
            <a class="btn btn-gold btn-sm" href="#/fitment">${lang === 'ar' ? 'استخدم أداة البحث المتقدمة' : 'Use Advanced Fitment Tool'} →</a>
          </div>
        </div>
      </div>
    </section>`;
  }

  // CUSTOMIZE — premium minimal homepage banner.
  //
  // Rendered directly AFTER the "Complete Your Set" section (see homeHTML()).
  // It is a pure entry point: the button targets the SAME `#/customize` route
  // and therefore the SAME five-step flow. No second Customize implementation,
  // no new route, and no change to the flow itself. All copy comes from the
  // existing CZ_TEXT EN/AR dictionary, so the banner is localised exactly like
  // the page it links to.
  function customizeBannerSection() {
    return `<section class="section section-czbanner" data-section="czbanner">
      <div class="container">
        <div class="czbanner-card">
          <div class="czbanner-content">
            <span class="czbanner-kicker">${czE('kicker')}</span>
            <h2 class="czbanner-title">${czE('customize')}</h2>
            <p class="czbanner-desc">${czE('home_sub')}</p>
            <a class="btn btn-gold btn-sm czbanner-cta" href="#/customize">${czE('title')} <span class="btn-arrow">→</span></a>
          </div>
        </div>
      </div>
    </section>`;
  }

  // HERO PRODUCTS — multiple products controlled from admin (like New Arrivals)
  function heroProductSection() {
    const list = state.data.products.filter(p => p.heroProduct && p.active).slice(0, 8);
    if (!list.length) return '';
    return `<section class="section section-heroproduct" data-section="heroproduct">
      <div class="container">
        ${sectionHead(pt('hero_products'), pt('hero_products'), '#/collections')}
        ${productGrid(list)}
      </div>
    </section>`;
  }

  function sampleBundleSection() {
    const b = (state.data.bundles || [])[0];
    if (!b) return '<div class="empty">No bundles</div>';
    const items = brandSetItems(b.brandSlug);
    const br = brand(b.brandSlug);
    const trio = [items.keyCase, items.medal, items.keyHolder].filter(Boolean);
    if (!trio.length) return '<div class="empty">No bundles</div>';
    const heroItem = trio[0];
    const save = Math.max(0, b.normalTotal - b.bundlePrice);
    return `<div class="set-banner" data-section="set">
      <div class="set-brand">
        <span class="set-logo">${brandLogo(br, 42)}</span>
        <span class="kicker">${pt('complete_your_set')}</span>
        <h3>${VEL.esc(fld(b, 'title'))}</h3>
        <p>${VEL.esc(fld(b, 'sub'))}</p>
        <div class="set-save">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 12 12 20 4 12 12 4z"/><path d="M9 12h6"/></svg>
          <b>${pt('you_save')} ${VEL.money(save)}</b>
        </div>
      </div>
      <div class="set-items">
        ${trio.map(it => `
          <a class="set-item" href="#/product/${it.slug}">
            <img src="${img(it)}" alt="${VEL.esc(prodName(it))}">
            <span class="si-name">${VEL.esc(catLabel(it.category))}</span>
          </a>`).join('<span class="set-plus">+</span>')}
      </div>
      <div class="set-pricing">
        <div class="price-block">
          <span class="rp"><span class="pl">${pt('regular_price')}</span>${VEL.money(b.normalTotal)}</span>
          <span class="bp"><span class="pl">${pt('bundle_price')}</span>${VEL.money(b.bundlePrice)}</span>
        </div>
        <a class="btn btn-gold btn-block" href="#/product/${heroItem.slug}">${pt('add_3_piece_set')}</a>
      </div>
    </div>`;
  }

  function whyVelocci() {
    const points = [
      ['Real materials', 'Carbon fibre, full-grain leather and machined alloy — never a cheap print.'],
      ['Guaranteed compatibility', 'Engineered to your exact key shape and car model.'],
      ['Cash on delivery', 'Pay only when the order reaches your door.'],
      ['7-day easy returns', 'Changed your mind? Send it back within 7 days.']
    ];
    return `<div class="section-head"><div><span class="kicker">${pt('why_velocci')}</span><h2>${pt('why_velocci')}</h2></div></div>
      <div class="product-grid">${points.map(p =>
        `<div class="bundle-card" style="margin-top:0">
          <div class="bs-head" style="color:var(--gold-deep);font-size:14px">${p[0]}</div>
          <div class="bs-sub" style="margin-bottom:0;line-height:1.6">${p[1]}</div>
        </div>`).join('')}</div>`;
  }

  // ============================================================== PRODUCT PAGE
  // Product-page vehicle context line: shows the persisted fitment (if the
  // product is truly compatible with it) or a plain brand compatibility line.
  function pdpFitLine(p, br) {
    const f = state.fitment;
    if (f && f.brand && f.brand === p.brandSlug) {
      const avShape = (p.keyShapes || []).find(s => s.shape === f.shape && s.available);
      // only claim exact fit when the product's data supports model/year/shape
      const modelOk = !f.model || !(p.models && p.models.length) || p.models.includes(f.model);
      const yearOk = !f.year || !(p.years && p.years.length) || p.years.some(y => String(y) === String(f.year));
      if (f.shape && !avShape) {
        // shape not available for this product — show the generic brand line
        return `<div class="brand-line" style="color:var(--muted);font-weight:500;text-transform:none;letter-spacing:.02em;font-size:13px;margin-top:-6px">${pt('compatible_with', { brand: brandName(br) })}</div>`;
      }
      if (modelOk && yearOk) {
        const info = fitSummary(f);
        return `<div class="brand-line fit-vehicle-line" style="margin-top:-6px"><span class="fv-k">${pt('your_vehicle')}</span><span class="fv-v">${VEL.esc(info)}</span></div>`;
      }
    }
    return `<div class="brand-line" style="color:var(--muted);font-weight:500;text-transform:none;letter-spacing:.02em;font-size:13px;margin-top:-6px">${pt('compatible_with', { brand: brandName(br) })}</div>`;
  }

  // Bilingual spec value/label lookup
  function specTxt(spec, base) {
    const key = base + '_' + L();
    return (spec && spec[key]) ? String(spec[key]) : (spec ? (spec[base + '_en'] || spec[base] || '') : '');
  }
  // Elegant "Specifications" panel rendered from the product's explicit spec list
  function specsBlock(p) {
    const specs = (p.specs || []).filter(s => s && (specTxt(s, 'label') || specTxt(s, 'value')));
    if (!specs.length && !p.material_en) return '';
    return `<div class="pdp-specs">
      <h3 class="s-head">${pt('specifications')}</h3>
      <table class="spec-table">
        <tbody>${specs.map(s => `<tr><th>${VEL.esc(specTxt(s, 'label'))}</th><td>${VEL.esc(specTxt(s, 'value'))}</td></tr>`).join('')}</tbody>
      </table>
    </div>`;
  }
  // Group the explicit vehicle list by brand, listing each assigned model + year.
  function compatVehiclesBlock(p) {
    const vehicles = p.vehicles || [];
    if (!vehicles.length) return '';
    // resolve display names from brand model records, group by brand
    const byBrand = {};
    vehicles.forEach(v => {
      const br = brand(v.brand);
      if (!br) return;
      const bGroup = byBrand[v.brand] || (byBrand[v.brand] = { br, models: {} });
      const mGroup = bGroup.models[v.model] || (bGroup.models[v.model] = { years: [] });
      if (v.year != null && mGroup.years.indexOf(v.year) < 0) mGroup.years.push(v.year);
    });
    const hasAny = Object.keys(byBrand).length > 0;
    if (!hasAny) return '';
    const brandCards = Object.values(byBrand).map(g => {
      const mArr = Object.keys(g.models).map(mEn => {
        const rec = (g.br.models || []).find(x => x.en === mEn);
        const mName = rec ? modelName(rec) : mEn;
        const years = g.models[mEn].years.slice().sort((a, b) => a - b);
        const yrTxt = years.length ? `<span class="cv-years">${years.join(' · ')}</span>` : '';
        return `<div class="cv-model"><span class="cv-name">${VEL.esc(mName)}</span>${yrTxt}</div>`;
      });
      return `<div class="cv-brand">
        <div class="cv-brand-head"><span class="cv-logo">${brandLogo(g.br, 22)}</span><span class="cv-brand-name">${VEL.esc(brandName(g.br))}</span></div>
        <div class="cv-models">${mArr.join('')}</div>
      </div>`;
    });
    return `<div class="pdp-vehicles">
      <h3 class="s-head">${pt('compatible_vehicles')}</h3>
      <div class="cv-grid">${brandCards.join('')}</div>
    </div>`;
  }

  function pdpHTML(slug) {
    const p = state.data.products.find(x => x.slug === slug);
    if (!p) return notFound();
    const br = brandOfAsset(p);
    const lang = L();
    // Shape management: the catalogue (Admin → Shapes) is the master list —
    // a shape hidden there is not offered here at all. The product's own
    // availability flags still decide which of the remaining shapes are
    // in stock for THIS product.
    const shapes = productShapes(p);
    // auto-select the fitted shape when arriving from the Fitment Finder
    if (!state.productShape[p.id] && state.fitment && state.fitment.brand === p.brandSlug) {
      const fs = state.fitment.shape;
      const mOk = !state.fitment.model || !(p.models && p.models.length) || p.models.includes(state.fitment.model);
      const yOk = !state.fitment.year || !(p.years && p.years.length) || p.years.some(y => String(y) === String(state.fitment.year));
      if (fs && mOk && yOk && shapes.some(s => s.shape === fs && s.available)) state.productShape[p.id] = fs;
    }
    // A selection that was hidden in the catalogue since the page rendered
    // can never stay picked.
    if (state.productShape[p.id] && !shapes.some(s => s.shape === state.productShape[p.id])) delete state.productShape[p.id];
    const activeShape = shapes.find(sh => sh.shape === (state.productShape[p.id] || ''));
    // Color variants — exactly the enabled colors the admin configured for THIS
    // product (order preserved). Products without colors show no selector.
    const pcolors = activeColorsOf(p);
    const activeColor = pcolors.find(c => c.id === (state.productColor[p.id] || '')) || null;
    const qty = state.productQty || 1;
    const canAdd = !p.outOfStock && activeShape && activeShape.available && (!pcolors.length || activeColor);

    const b = bundleOfBrand(p.brandSlug);
    const setItems = b ? brandSetItems(p.brandSlug) : null;

    // selected color options html (live circles straight from the stored HEX)
    const colorHTML = pcolors.length ? `<div class="color-selector">
      <div class="label">${pt('select_color')} <span style="color:var(--gold-deep)">${activeColor ? '— ' + VEL.esc(colorLabel(activeColor)) : ''}</span></div>
      <div class="color-options">
        ${pcolors.map(c => {
          const sel = activeColor && activeColor.id === c.id ? 'selected' : '';
          return `<button class="color-opt ${sel}" data-color="${VEL.esc(c.id)}" title="${VEL.esc(colorLabel(c))}" aria-label="${VEL.esc(colorLabel(c))}">
            <span class="color-swatch" style="background:${VEL.esc(c.hex)}"></span>
            <div class="lbl">${VEL.esc(colorLabel(c))}</div>
          </button>`;
        }).join('')}
      </div>
    </div>` : '';

    // selected shape options html
    const shapeHTML = `<div class="shape-selector">
      <div class="label">${pt('select_key_shape')} <span style="color:var(--gold-deep)">${activeShape ? '— ' + VEL.esc(shapeLabel(activeShape.shape)) : ''}</span></div>
      <div class="shape-options">
        ${shapes.map(sh => {
          const cls = sh.available ? 'selectable' : 'unavailable';
          const sel = activeShape && activeShape.shape === sh.shape ? 'selected' : '';
          const colr = sh.available ? '#2b2b2b' : '#B9B9B9';
          const shDef = shapeDef(sh.shape);
          const shTitle = shDef && String((L() === 'ar' ? shDef.description_ar : shDef.description_en) || '').trim();
          return `<button class="shape-opt ${cls} ${sel}" data-shapecopy="0" data-shape="${sh.shape}" ${sh.available ? '' : 'disabled'}${shTitle ? ` title="${VEL.esc(shTitle)}"` : ''}>
            ${sh.available ? '' : `<svg class="xstar" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12" stroke="#999" stroke-width="2" stroke-linecap="round"/></svg>`}
            ${shapeVisual(sh.shape, { color: colr, w: 60, h: 92 })}
            <div class="lbl">${VEL.esc(shapeLabel(sh.shape))}</div>
            ${sh.available ? '' : `<div class="oos">${pt('out_of_stock')}</div>`}
          </button>`;
        }).join('')}
      </div>
    </div>`;

    let invHTML = '';
    if (canAdd) {
      const left = p.inventory;
      invHTML = `<div class="inv-note ${left > 5 ? 'many' : ''}">${left <= 5 ? pt('only_left', { n: left }) : '● ' + pt('premium_quality')}</div>`;
    } else if (activeShape && !activeShape.available) {
      invHTML = `<div class="inv-note">${pt('out_of_stock')}</div>`;
    }

    const preorderDays = state.data.settings.preorderDays || 5;
    const isPreorder = p.preorder;
    const deliveryHTML = `<div class="delivery-info-box ${isPreorder ? 'preorder' : 'standard'}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="20" height="20"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
      <div class="delivery-info-text">
        ${isPreorder
          ? (lang === 'ar' ? `<strong>طلب مسبق / تصنيع حسب الطلب</strong><br>يتم التصنيع خلال ${preorderDays} أيام ثم الشحن` : `<strong>Pre-order / Made to Order</strong><br>Production takes ~${preorderDays} days, then shipped`)
          : (lang === 'ar' ? `<strong>جاهز للشحن</strong><br>يتم الشحن في نفس اليوم أو اليوم التالي` : `<strong>Ready to Ship</strong><br>Ships same day or next business day`)}
      </div>
    </div>`;

    // Nano Ceramic Coating — replaces the old Premium Gift Packaging option.
    // Rendered for Key Holders and Key Cases ONLY (never medals or any other
    // category), with the flat +EGP 100 price always visible so the customer
    // knows exactly what selecting it adds. The opt-in lives in state, so the
    // PDP re-renders triggered by shape/color picks never drop it.
    const coatingOn = coatingEligible(p) && !!state.productCoating[p.id];
    const coatingHTML = coatingEligible(p) ? `<div class="coating-option${coatingOn ? ' on' : ''}">
      <label class="coating-toggle">
        <input type="checkbox" id="nano-coating" ${coatingOn ? 'checked' : ''}>
        <span class="coating-check"></span>
        <span class="coating-label">
          ${COATING_SVG}
          <span class="coating-name">${VEL.esc(ccopy('label'))}</span>
          <span class="coating-price">+ ${VEL.money(COATING_FEE)}</span>
        </span>
      </label>
      <p class="coating-desc">${VEL.esc(ccopy('desc'))}</p>
    </div>` : '';

    const preorderHTML = isPreorder ? `
      <div class="preorder-banner"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#C8A15A"><path d="M12 2v7m0 0-2-2m2 2 2-2"/><rect x="3" y="6" width="18" height="14" rx="2"/></svg>
        <span class="pp">${pt('preorder_note')}</span></div>` : '';

    // Gallery
    const gallery = `<div class="gallery">
      <div class="thumbs">${p.images.map((im, i) => `<div class="thumb ${i === 0 ? 'active' : ''}" data-thumb="${i}"><img src="${VEL.esc(im)}" alt=""${imgFallbackAttr(p)}></div>`).join('')}</div>
      <div class="main"><img id="gallery-main" src="${img(p)}" alt=""${imgFallbackAttr(p)}></div>
    </div>`;

    const tabs = `<div class="pdp-tabs">
      <div class="tab-head">
        <button class="tab active" data-tab="desc">${pt('description')}</button>
        <button class="tab" data-tab="material">${pt('material')}</button>
        <button class="tab" data-tab="compat">${pt('compatibility')}</button>
        <button class="tab" data-tab="ship">${pt('shipping_returns')}</button>
      </div>
      <div class="tab-body" id="tab-body">
        <p id="tab-desc">${VEL.esc(fld(p, 'description'))}</p>
      </div>
    </div>`;

    // Complete your set widget
    const setHTML = setItems ? buildSetWidget(p, setItems, b) : '';

    return `
    ${crumbs([pt('breadcrumb_home'), catLabel(p.category), (prodName(p))])}
    <div class="container">
      <div class="pdp">
        ${gallery}
        <div class="pdp-info">
          <div class="brand-line"><span style="display:inline-flex;align-items:center;height:20px;width:auto;max-width:56px">${brandLogo(br, 18)}</span> ${VEL.esc(brandName(br))}</div>
          <h1>${VEL.esc(prodName(p))}</h1>
          ${pdpFitLine(p, br)}
          <div class="rating-row"><span class="rating">★★★★★</span> <b style="color:var(--ink);font-weight:600">${(4.6 + (p.price % 5) / 10).toFixed(1)}</b> <span>(${40 + (p.price % 110)} ${pt('can_review')})</span></div>
          <div class="price-block">
            <span class="price">${VEL.money(p.price)}</span>
            ${p.oldPrice ? `<span class="old">${VEL.money(p.oldPrice)}</span>` : ''}
            ${p.discount ? `<span class="disc-chip">-${p.discount}%</span>` : ''}
          </div>
          <div class="trust">
            <div class="t"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 2 4 5v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V5z"/></svg> ${pt('premium_quality')}</div>
            <div class="t"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M20 6 9 17l-5-5"/></svg> ${pt('warranty')}</div>
          </div>
          ${deliveryHTML}
          ${preorderHTML}
          ${coatingHTML}
          ${colorHTML}
          ${shapeHTML}
          ${invHTML}
          <div class="qty-row">
            <div class="qty">
              <button data-qtymax="1" id="qty-dec">−</button>
              <input id="qty" type="text" inputmode="numeric" value="${qty}">
              <button id="qty-inc">+</button>
            </div>
            ${p.preorder ? `<button class="btn btn-gold" id="preorder-btn" data-preorder="${p.id}" style="flex:1">${pt('reserve')}</button>`
              : `<button class="btn btn-gold" id="addbtn" data-addpdp="${p.id}" ${canAdd ? '' : 'disabled'}>${pt('add_to_cart')}</button>`}
          </div>
          ${setHTML}
          ${tabs}
          ${specsBlock(p)}
          ${compatVehiclesBlock(p)}
        </div>
      </div>
    </div>`;
  }

  function buildSetWidget(baseProduct, setItems, bundle) {
    if (!bundle) return '';
    const br = brand(bundle.brandSlug);
    const isCase = baseProduct.category === 'keycase';
    // referenced items
    const items = [
      { label: pt('key_cases'), prod: setItems.keyCase },
      { label: pt('key_holders'), prod: setItems.keyHolder },
      { label: pt('car_medals'), prod: setItems.medal }
    ].filter(x => x.prod);
    const missing = items.filter(x => x.prod.id !== baseProduct.id);

    const options = [];
    // combo definitions (relative to baseProduct)
    const combos = [
      { label: pt('three_piece'), all: true },
      { label: pt('key_case_only'), only: 'keycase' },
      { label: pt('key_case_medal'), cats: ['keycase', 'medal'] },
      { label: pt('key_case_holder'), cats: ['keycase', 'keyholder'] }
    ];

    return `<div class="bundle-card" data-section="set">
      <div class="bs-head">${pt('complete_your_set', { brand: brandName(br) }).toUpperCase()}</div>
      <div class="bs-sub">${VEL.esc(fld(bundle, 'sub'))}</div>
      <div class="bundle-items">
        ${items.map(it => `<div class="bundle-item">
            <img src="${img(it.prod)}" alt="">
            <div><div class="bi-name">${VEL.esc(prodName(it.prod))}</div><div class="bi-price">${VEL.money(it.prod.price)}</div></div>
          </div>`).join('')}
        <span class="bundle-plus">+</span>
      </div>
      <div class="bundle-price-row">
        <div><div class="bs-sub" style="margin:0">${pt('regular_price')}</div><span class="rp">${VEL.money(bundle.normalTotal)}</span></div>
        <div><div class="bs-sub" style="margin:0">${pt('bundle_price')}</div><span class="nprice">${VEL.money(bundle.bundlePrice)}</span></div>
        <span class="save">${pt('you_save')} ${VEL.money(bundle.discount)}</span>
      </div>
      <div class="bundle-choices">
        ${combos.map((c, i) => {
          const comboItems = itemCombo(baseProduct, c);
          const price = comboPrice(comboItems, bundle);
          const active = state.productOption === i;
          return `<button class="choice-btn ${active ? 'active' : ''}" data-option="${i}" data-base="${baseProduct.id}">
            ${VEL.esc(c.label)} <span class="pb">${VEL.money(price)}</span></button>`;
        }).join('')}
      </div>
      <button class="btn btn-gold btn-block" id="addset" data-base="${baseProduct.id}"><span id="addset-label">${pt('add_3_piece_set')}</span></button>
    </div>`;
  }

  function itemCombo(base, combo) {
    const set = brandSetItems(base.brandSlug);
    const all = [set.keyCase, set.keyHolder, set.medal].filter(Boolean);
    if (combo.all) return all;
    if (combo.only) return [set[combo.only === 'keycase' ? 'keyCase' : combo.only]];
    if (combo.cats) {
      return all.filter(x => x && combo.cats.includes(x.category));
    }
    return [base];
  }
  function comboPrice(comboItems, bundle) {
    if (!comboItems || !comboItems.length) return 0;
    const cats = comboItems.map(x => x.category);
    if (cats.includes('keycase') && cats.includes('keyholder') && cats.includes('medal')) return bundle.bundlePrice;
    return comboItems.reduce((s, x) => s + x.price, 0);
  }

  // ============================================================== CATEGORY
  function categoryHTML(type) {
    const map = { keycases: 'keycase', keyholders: 'keyholder', medals: 'medal' };
    const cat = map[type] || 'keycase';
    const lang = L();
    const title = catLabel(cat);
    // Only show the 17 specified brands in the category filter
    const ALLOWED_BRANDS = ['mercedes-benz','bmw','mg','audi','hyundai','kia','peugeot','byd','gac','jetour','toyota','jeep','citroen','haval','cupra','volkswagen','skoda'];
    const brands = state.data.brands.filter(b => ALLOWED_BRANDS.includes(b.slug));
    // Get active filter from URL params
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const activeBrand = params.get('brand') || '';
    const activeModel = params.get('model') || '';
    const activeYear = params.get('year') || '';
    // Filter products
    let list = state.data.products.filter(p => p.category === cat);
    if (activeBrand) list = list.filter(p => p.brandSlug === activeBrand);
    if (activeModel) list = list.filter(p => p.models && p.models.includes(activeModel));
    if (activeYear) list = list.filter(p => p.years && p.years.some(y => String(y) === activeYear));
    // Get models for selected brand
    const selBrand = brands.find(b => b.slug === activeBrand);
    const models = selBrand ? (selBrand.models || []) : [];
    // Filter models that actually have products in this category
    const availModels = models.filter(m => list.some(p => p.models && p.models.includes(m.en)));
    // Get years for selected model
    const selModel = availModels.find(m => m.en === activeModel);
    const years = selModel ? (selModel.years || []) : [];
    // Filter years that have matching products
    const availYears = years.filter(y => list.some(p => p.years && p.years.some(py => String(py) === String(y))));
    const resultCount = list.length;
    const hasFilters = activeBrand || activeModel || activeYear;

    const catMeta = {
      keycase: {
        icon: '🔑',
        desc: lang === 'ar' ? 'جرابات مفاتيح فاخرة من ألياف الكربون والجلد المصنوع يدويًا — حماية وأناقة لمفتاح سيارتك' : 'Premium key cases crafted from aerospace-grade carbon fibre and hand-stitched leather. Protect your key in style.',
        accent: '--gold-deep'
      },
      keyholder: {
        icon: '✨',
        desc: lang === 'ar' ? 'حاملات مفاتيح معدنية فاخرة بتفاصيل ثلاثية الأبعاد — إكسسوار مميز يجمع بين الأناقة والعملية' : 'Signature metal key holders with 3D-machined details. A premium everyday accessory that combines elegance and function.',
        accent: '--gold-rich'
      },
      medal: {
        icon: '🏅',
        desc: lang === 'ar' ? 'ميداليات سيارات فاخرة للمقتنين — اللمسة الأخيرة لعشاق التفاصيل' : 'Collector-grade car medals finished in deep black and champagne gold. The perfect finishing touch.',
        accent: '--gold'
      }
    };
    const meta = catMeta[cat] || catMeta.keycase;

    return `${crumbs([pt('breadcrumb_home'), title])}
      <div class="container">
        <div class="cat-page">
          <div class="cat-header">
            <div>
              <span class="kicker">${title}</span>
              <h1 class="cat-title"><span class="cat-icon">${meta.icon}</span> ${title}</h1>
              <p class="cat-desc">${meta.desc}</p>
            </div>
            <div class="cat-result-count">
              <span class="crc-num">${resultCount}</span>
              <span class="crc-label">${lang === 'ar' ? 'منتج' : 'product'+(resultCount!==1?'s':'')}</span>
            </div>
          </div>

          <div class="cat-filter" id="cat-filter">
            <div class="cf-label">${lang === 'ar' ? 'اختر سيارتك' : 'Select Your Vehicle'}</div>
            <div class="cf-brands" id="cf-brands">
              <button class="cf-brand-pill${!activeBrand ? ' active' : ''}" data-cfbrand="" title="${lang === 'ar' ? 'الكل' : 'All'}">
                <span class="cf-brand-all">${lang === 'ar' ? 'الكل' : 'All'}</span>
              </button>
              ${brands.map(b => {
                const count = state.data.products.filter(p => p.brandSlug === b.slug && p.category === cat).length;
                return `<button class="cf-brand-pill${activeBrand === b.slug ? ' active' : ''}" data-cfbrand="${b.slug}" title="${VEL.esc(brandName(b))}">
                  <img src="${VEL.brandLogoUrl(b.slug)}" alt="${VEL.esc(brandName(b))}" class="cf-brand-logo" loading="lazy">
                  <span class="cf-brand-name">${VEL.esc(brandName(b))}</span>
                  <span class="cf-brand-count">${count}</span>
                </button>`;
              }).join('')}
            </div>
            <div class="cf-dropdowns">
              <div class="cf-dd-wrap${!activeBrand ? ' disabled' : ''}">
                <label class="cf-dd-label">${lang === 'ar' ? 'الموديل' : 'Model'}</label>
                <select class="cf-dd" id="cf-model" data-cfmodel ${!activeBrand ? 'disabled' : ''}>
                  <option value="">${lang === 'ar' ? 'اختر الموديل' : 'Select Model'}</option>
                  ${availModels.map(m => `<option value="${VEL.esc(m.en)}"${activeModel === m.en ? ' selected' : ''}>${VEL.esc(lang === 'ar' ? (m.ar || m.en) : m.en)}</option>`).join('')}
                </select>
              </div>
              <div class="cf-dd-wrap${!activeModel ? ' disabled' : ''}">
                <label class="cf-dd-label">${lang === 'ar' ? 'السنة' : 'Year'}</label>
                <select class="cf-dd" id="cf-year" data-cfyear ${!activeModel ? 'disabled' : ''}>
                  <option value="">${lang === 'ar' ? 'اختر السنة' : 'Select Year'}</option>
                  ${availYears.map(y => `<option value="${y}"${activeYear === String(y) ? ' selected' : ''}>${y}</option>`).join('')}
                </select>
              </div>
              ${hasFilters ? `<button class="cf-clear" id="cf-clear" title="${lang === 'ar' ? 'مسح الفلاتر' : 'Clear filters'}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M18 6L6 18M6 6l12 12"/></svg>
                ${lang === 'ar' ? 'مسح' : 'Clear'}
              </button>` : ''}
            </div>
          </div>

          ${resultCount > 0 ? productGrid(list) : `<div class="empty"><div class="em-ic">◆</div>${lang === 'ar' ? 'لا توجد منتجات مطابقة' : 'No products match your selection'}<div style="margin-top:16px"><button class="btn btn-outline" id="cf-clear-empty">${lang === 'ar' ? 'مسح الفلاتر' : 'Clear Filters'}</button></div></div>`}
        </div>
      </div>`;
  }

  function brandChips(cat) { return ''; }

  // ============================================================== BRAND PAGE
  function brandHTML(slug) {
    const br = brand(slug);
    if (!br) return notFound();
    const lang = L();
    let list = state.data.products.filter(p => p.brandSlug === slug);
    if (state.fitment) list = fitFilter(list, state.fitment);
    // group by category
    const groups = [
      ['keycases', pt('key_cases'), list.filter(p => p.category === 'keycase')],
      ['keyholders', pt('key_holders'), list.filter(p => p.category === 'keyholder')],
      ['medals', pt('car_medals'), list.filter(p => p.category === 'medal')]
    ].filter(g => g[2].length);
    const b = bundleOfBrand(slug);
    const bName = VEL.esc(brandName(br));
    const totalProducts = list.length;

    // Update page title for SEO
    document.title = `${brandName(br)} — ${lang === 'ar' ? 'إكسسوارات مفاتيح فاخرة' : 'Premium Key Accessories'} | VELOCE`;

    return `${crumbs([pt('breadcrumb_home'), bName])}
      <div class="container">
        <div class="brand-landing">
          <div class="brand-hero">
            <div class="brand-hero-logo">${brandLogo(br, 64)}</div>
            <div class="brand-hero-info">
              <span class="kicker">${lang === 'ar' ? 'مجموعة' : 'Collection'}</span>
              <h1 class="brand-hero-title">${bName}</h1>
              <p class="brand-hero-sub">${lang === 'ar'
                ? `إكسسوارات مفاتيح فاخرة مصممة خصيصًا لسيارات ${bName}. جرابات مفاتيح، حاملات وميداليات بجودة استثنائية.`
                : `Premium key accessories designed exclusively for ${bName}. Key cases, holders and medals crafted with exceptional quality.`}</p>
              <div class="brand-hero-stats">
                <span class="bhs-item"><strong>${totalProducts}</strong> ${lang === 'ar' ? 'منتج' : (totalProducts === 1 ? 'product' : 'products')}</span>
                ${groups.map(g => `<span class="bhs-item">${g[1]}: ${g[2].length}</span>`).join('')}
              </div>
            </div>
          </div>

          ${b ? `<div class="brand-bundle-cta">
            <div class="bbc-inner">
              <div class="bbc-text">
                <strong>${lang === 'ar' ? 'وفّر أكثر مع الطقم الكامل' : 'Save More with the Complete Set'}</strong>
                <span>${lang === 'ar' ? `طقم ${bName} الكامل: جراب + حامل + ميدالية` : `Complete ${bName} set: Key Case + Holder + Medal`}</span>
              </div>
              <a class="btn btn-gold btn-sm" href="#/packages">${lang === 'ar' ? 'تسوق الباقات' : 'Shop Packages'} →</a>
            </div>
          </div>` : ''}

          <div class="brand-categories">
            ${groups.map(g => `
              <div class="brand-cat-section">
                <div class="brand-cat-head">
                  <h2>${g[1]}</h2>
                  <a class="link-all" href="#/category/${g[0]}?brand=${slug}">${pt('view_all')} →</a>
                </div>
                ${productGrid(g[2])}
              </div>
            `).join('')}
          </div>

          ${totalProducts === 0 ? `<div class="empty"><div class="em-ic">◆</div>${lang === 'ar' ? 'لا توجد منتجات حاليًا لهذه الماركة' : 'No products available for this brand yet.'}<div style="margin-top:16px"><a class="btn btn-outline" href="#/collections">${lang === 'ar' ? 'تصفح المجموعات' : 'Browse Collections'}</a></div></div>` : ''}
        </div>
      </div>`;
  }

  // ============================================================== BRANDS PAGE
  function brandsHTML() {
    return `${crumbs([pt('breadcrumb_home'), pt('brands')])}<div class="container">
      <div class="section"><div class="container" style="padding:0">
        <div class="section-head"><div><span class="kicker">${pt('shop_by_car_brand')}</span><h2>${pt('shop_by_car_brand')}</h2></div></div>
        <div class="brand-grid" data-grid="all">${state.data.brands.map(b => brandCard(b)).join('')}</div>
      </div></div>
    </div>`;
  }

  // ============================================================== FITMENT
  // Localised model display name (models are {en, ar} objects)
  function modelName(m) { return (m && (L() === 'ar' ? (m.ar || m.en) : (m.en || m.ar))) || ''; }
  // Localised summary of the current selection
  function fitSummary(f) {
    if (!f || !f.brand) return '';
    const br = brand(f.brand);
    const bits = [];
    if (br) bits.push(brandName(br));
    const m = (br && br.models || []).find(x => x.en === f.model);
    if (m) bits.push(modelName(m));
    if (f.year) bits.push(f.year);
    if (f.shape) bits.push(shapeLabel(f.shape));
    return bits.join(' · ');
  }

  // alias used by category / brand pages — persistent "Your Vehicle" context bar
  function fitmentChip() {
    const f = state.fitment;
    if (!f || !f.brand) return '';
    return fitVehicleContext(f, !!(f.brand && f.model && f.year && f.shape));
  }

  function fitmentHTML() {
    const brands = state.data.brands;
    const f = state.fitment || {};
    const curBrand = f.brand ? brand(f.brand) : null;
    const models = curBrand ? curBrand.models : [];
    const curModel = (f.model && models) ? models.find(m => m.en === f.model) : null;
    const years = curModel ? curModel.years : [];
    // shapes the vehicle really supports (from the brand model record), refined
    // to those that actually have an in-stock, compatible product — so an
    // out-of-stock key shape becomes unclickable in the Fitment Finder.
    const modelShapes = curModel ? (curModel.shapes || []) : [];
    const inStockShapes = new Set();
    state.data.products.forEach(p => {
      if (p.brandSlug !== f.brand) return;
      if (f.model && p.models && p.models.length && !p.models.includes(f.model)) return;
      if (f.year && p.years && p.years.length && !p.years.some(y => String(y) === String(f.year))) return;
      (p.keyShapes || []).forEach(s => { if (s.available && shapeVisible(s.shape)) inStockShapes.add(s.shape); });
    });
    const supShapes = modelShapes.filter(sh => shapeVisible(sh) && inStockShapes.has(sh));
    // Shape management: a previously picked shape that the admin has since
    // hidden is no longer a valid selection — drop it so step 4 reopens.
    if (f.shape && !shapeVisible(f.shape)) {
      f.shape = '';
      saveFit();
    }
    const step = state.fitStep || 1;
    const done1 = !!f.brand, done2 = !!f.model, done3 = !!f.year, done4 = !!f.shape;
    const complete = done1 && done2 && done3 && done4;

    let results = [];
    if (complete) results = state.data.products.filter(p => compatibleWithModel(p, f));

    const stepsMeta = [
      { n: 1, label: pt('brand'), done: done1 },
      { n: 2, label: pt('model'), done: done2 },
      { n: 3, label: pt('year'), done: done3 },
      { n: 4, label: pt('key_shape'), done: done4 },
    ];

    // ---- step-specific selectors (visual, not dropdowns) ----
    let body = '';
    if (step === 1) {
      body = `<div class="fit-subhead"><span class="kicker">${pt('step')} 1</span><h3>${pt('select_car_brand')}</h3></div>
        <div class="fit-brand-grid">
          ${brands.map(b => `<button class="fit-brand-card ${f.brand === b.slug ? 'sel' : ''}" data-fitbrand="${b.slug}" type="button">
            <span class="logo-circle">${brandLogo(b, 44)}</span>
            <span class="name">${VEL.esc(brandName(b))}</span>
          </button>`).join('')}
        </div>`;
    } else if (step === 2) {
      body = `<div class="fit-subhead"><span class="kicker">${pt('step')} 2</span><h3>${pt('select_car_model')}</h3></div>
        ${models.length ? `<div class="fit-model-grid">
          ${models.map(m => `<button class="fit-model-card ${f.model === m.en ? 'sel' : ''}" data-fitmodel="${VEL.esc(m.en)}" type="button">
            <span class="model-name">${VEL.esc(modelName(m))}</span>
          </button>`).join('')}
        </div>` : `<div class="empty"><div class="em-ic">◆</div>${pt('no_results')}</div>`}`;
    } else if (step === 3) {
      body = `<div class="fit-subhead"><span class="kicker">${pt('step')} 3</span><h3>${pt('select_year_of_model')}</h3></div>
        <div class="fit-year-grid">
          ${years.map(y => `<button class="fit-year ${f.year === y ? 'sel' : ''}" data-fityear="${y}" type="button">${y}</button>`).join('')}
        </div>`;
    } else {
      body = `<div class="fit-subhead"><span class="kicker">${pt('step')} 4</span><h3>${pt('select_key_shape')}</h3></div>
        <div class="shape-options">
          ${fitShapeCodes().map(sh => {
            const av = supShapes.includes(sh);
            const sel = f.shape === sh;
            return `<button class="shape-opt ${av ? 'selectable' : 'unavailable'} ${sel ? 'selected' : ''}" data-fit-shape="${sh}" ${av ? '' : 'disabled'} type="button">
              ${av ? '' : `<svg class="xstar" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12" stroke="#999" stroke-width="2" stroke-linecap="round"/></svg>`}
              ${shapeVisual(sh, { color: av ? '#2b2b2b' : '#B9B9B9', w: 60, h: 92 })}
              <div class="lbl">${VEL.esc(shapeLabel(sh))}</div>
              ${av ? '' : `<div class="oos">${pt('not_available')}</div>`}
            </button>`;
          }).join('')}
        </div>
        <div class="fit-hint">${pt('exact_match')}</div>`;
    }

    return `${crumbs([pt('breadcrumb_home'), pt('fitment_finder')])}
    <div class="container">
      <div class="fitment-hero">
        <span class="fit-eyebrow">${pt('fitment_finder')}</span>
        <h1 class="fit-title">${pt('find_your_key')}</h1>
        <p class="fit-sub">${pt('choose_brand')}</p>
      </div>

      <div class="fit-steps">
        ${stepsMeta.map(s => `<button class="fit-step ${step === s.n ? 'active' : ''} ${s.done ? 'done' : ''}" data-fitstep="${s.n}" type="button">
          <span class="dot">${s.done ? '✓' : s.n}</span><span class="lbl">${s.label}</span>
        </button>`).join('')}
      </div>

      ${fitVehicleContext(f, complete)}
      <div class="fitment-body">
        ${body}
      </div>

      ${complete ? `<div class="section fit-results" style="padding-top:26px">
        <div class="container" style="padding:0">
          <div class="section-head"><div><span class="kicker">${pt('results_for')}</span><h2>${pt('compatible_products')}</h2></div></div>
          ${results.length ? resultsGrid(results, f) : `<div class="empty"><div class="em-ic">◆</div>${pt('no_results')}</div>`}
        </div>
      </div>` : ''}
    </div>`;
  }

  // Persistent vehicle context bar (seen while browsing the fitment page)
  function fitVehicleContext(f, complete) {
    if (!f || !f.brand) return '';
    const info = fitSummary(f);
    return `<div class="fit-vehicle">
      <div class="fh">
        <span class="fh-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="6" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><path d="M3 14 4 9h16l1 5"/><rect x="2" y="14" width="20" height="5" rx="1"/></svg></span>
        <div class="fh-txt">
          <span class="fh-label">${pt('your_vehicle')}</span>
          <span class="fh-value">${VEL.esc(info)}</span>
        </div>
      </div>
      <div class="fit-vehicle-actions">
        <button class="btn btn-ghost btn-sm" id="fit-change" type="button">${pt('change')}</button>
        ${complete ? `<button class="btn btn-ghost btn-sm" id="clear-fitment" type="button">${pt('clear_fitment')}</button>` : ''}
      </div>
    </div>`;
  }

  function compatibleWithModel(p, f) {
    if (!f || !f.brand) return true;
    if (p.brandSlug !== f.brand) return false;
    if (f.model && p.models && p.models.length && !p.models.includes(f.model)) return false;
    if (f.year && p.years && p.years.length && !p.years.some(y => String(y) === String(f.year))) return false;
    if (f.shape) {
      const rec = (p.keyShapes || []).find(s => s.shape === f.shape);
      if (!rec || !rec.available) return false;
    }
    return true;
  }

  function fitFilter(list, f) {
    if (!f || !f.brand) return list;
    return list.filter(p => compatibleWithModel(p, f));
  }

  // Fitment result card — image, name, brand, compatibility, price, discount,
  // stock status, View Product + Add to Cart.
  // localised model names for a product, using the brand's {en,ar} records
  function modelLabelList(p, br) {
    const rec = (br && br.models) || [];
    return (p.models || []).map(en => {
      const m = rec.find(x => x.en === en);
      return m ? modelName(m) : en;
    }).join(' · ');
  }

  function fitResultCard(p, f) {
    const br = brandOfAsset(p);
    const shape = f.shape;
    const shapeAvail = (p.keyShapes || []).some(s => s.shape === shape && s.available);
    const inStock = !p.outOfStock && shapeAvail;
    const compatModels = modelLabelList(p, br);
    const stock = inStock ? (p.inventory <= 5 ? pt('only_left', { n: p.inventory }) : pt('available')) : pt('out_of_stock');
    return `<article class="product-card reveal fit-card" data-slug="${p.slug}">
      <div class="media">
        <a href="#/product/${p.slug}"><img src="${img(p)}" alt="${VEL.esc(p.name_en)}" loading="lazy"${imgFallbackAttr(p)}></a>
        ${p.discount ? `<span class="disc">-${p.discount}%</span>` : ''}
        <span class="stock ${inStock ? 'ok' : 'no'}">${VEL.esc(stock)}</span>
      </div>
      <div class="body">
        <span class="cat">${VEL.esc(brandName(br))} · ${catLabel(p.category)}</span>
        <a href="#/product/${p.slug}" class="name">${VEL.esc(prodName(p))}</a>
        <span class="compat">${VEL.esc(pt('compatible_with', { brand: brandName(br) }))} — ${VEL.esc(compatModels)} · ${f.year}</span>
        <div class="price-row">
          <span class="price">${VEL.money(p.price)}</span>
          ${p.oldPrice ? `<span class="old">${VEL.money(p.oldPrice)}</span>` : ''}
        </div>
        <div class="fit-actions">
          <a class="btn btn-outline btn-sm" href="#/product/${p.slug}">${pt('view_product')}</a>
          <button class="btn btn-gold btn-sm" data-addfit="${p.id}" ${inStock ? '' : 'disabled'}>${pt('add_to_cart')}</button>
        </div>
      </div>
    </article>`;
  }

  function resultsGrid(results, f) {
    return `<div class="product-grid">${results.map(p => fitResultCard(p, f)).join('')}</div>`;
  }
  // ============================================================== STATIC PAGES
  function staticHTML(kind) {
    const pages = {
      keyguide: { title: 'Key Guide', body: keyGuideHTML() },
      shipping: { title: pt('shipping'), body: `<p>${VEL.esc(state.data.settings.deliveryNote_en)}</p><p>Free delivery on orders of ${VEL.money(state.data.settings.freeShippingThreshold)} or more. Delivery fee is ${VEL.money(state.data.settings.shippingFee)} otherwise.</p><p><b>${pt('easy_returns')}:</b> ${VEL.esc(state.data.settings.returnPolicy.note_en)}</p>` },
      warranty: { title: pt('warranty_page'), body: `<p>${VEL.esc(state.data.settings.warranty_en)}</p><ul><li>Coverage against manufacturing defects</li><li>2-year warranty on Carbon Edition</li><li>1-year warranty on leather, holders and medals</li></ul>` },
      about: { title: pt('about_velocci'), body: `<p>${VEL.esc(state.data.settings.footerAbout_en)}</p><p>VELOCE was born from a simple belief — that the key you carry every day deserves the same attention to design as the car you love. Every case, holder and medal is engineered with real materials and guaranteed compatibility.</p>` },
      workshop: { title: pt('workshop'), body: `<p>Every VELOCE piece passes through our workshop where craftsmen check the fit, the finish and the feel. From carbon-fibre layup to the final gold bezel, nothing leaves without being tested against a real car key.</p>` }
    };
    const pg = pages[kind];
    if (!pg) return notFound();
    return `${crumbs([pt('breadcrumb_home'), pg.title])}<div class="container">
      <div class="section"><div class="container" style="padding:0;max-width:820px">
        <div class="section-head"><div><span class="kicker">${pg.title}</span><h2>${pg.title}</h2></div></div>
        ${pg.body}
      </div></div></div>`;
  }

  // The classic per-shape descriptions, used only while the catalogue (Admin
  // → Shapes) carries no description of its own for a code.
  const KEY_GUIDE_FALLBACK = {
    A: 'slim rectangular fob with a single rubber button.',
    B: 'rounder fob with a metal ring and two buttons.',
    C: 'wide oval fob with a large screen area.',
    D: 'key card / slim card-style key.',
  };
  function keyGuideHTML() {
    // Shape management: the guide lists the SAME active shapes the selectors
    // offer, in catalogue order, with the catalogue's own descriptions.
    const guideShapes = fitShapeCodes();
    return `<p>To find the right case for your key, identify the shape of your keyfob:</p>
      <div class="shape-options" style="margin:20px 0">
        ${guideShapes.map(sh => `<div class="shape-opt selectable">${shapeVisual(sh, { color: '#2b2b2b', w: 60, h: 92 })}<div class="lbl">${VEL.esc(shapeLabel(sh))}</div></div>`).join('')}
      </div>
      <ul>${guideShapes.map(sh => {
        const def = shapeDef(sh);
        const own = def && String((L() === 'ar' ? def.description_ar : def.description_en) || '').trim();
        const desc = own || KEY_GUIDE_FALLBACK[sh] || '';
        return desc ? `<li><b>${VEL.esc(shapeLabel(sh))}</b> — ${VEL.esc(desc)}</li>` : `<li><b>${VEL.esc(shapeLabel(sh))}</b></li>`;
      }).join('')}</ul>
      <p>Still unsure? Use the <a href="#/fitment" style="color:var(--gold-deep);font-weight:700">Fitment Finder</a> to match your exact model.</p>`;
  }

  function notFound() {
    return `<div class="container"><div class="empty"><div class="em-ic">◆</div><h2>Page not found</h2><p>${pt('no_results')}</p><a class="btn btn-gold" href="#/">${pt('back_home')}</a></div></div>`;
  }

  function crumbs(items) {
    const arr = items.map((it, i) => {
      if (i === items.length - 1) return `<b>${VEL.esc(it)}</b>`;
      const href = i === 0 ? '#/' : '';
      return `<a href="${href}">${VEL.esc(it)}</a>`;
    });
    return `<div class="container"><nav class="crumbs">${arr.join('<span class="sep">›</span>')}</nav></div>`;
  }

  // ============================================================== CART DRAWER
  function shippingProgressHTML(totals) {
    const threshold = state.data.settings.freeShippingThreshold;
    const progress = Math.max(0, Math.min(100, totals.subtotal / threshold * 100));
    const unlocked = totals.subtotal >= threshold;
    const ar = L() === 'ar';
    const title = unlocked
      ? (ar ? 'توصيل مجاني يرافق طلبك' : 'Complimentary delivery is yours')
      : (ar ? 'اختياراتك تقرّبك من التوصيل المجاني' : 'Your selection, closer to complimentary delivery');
    const detail = unlocked ? (ar ? 'مع تحيات VELOCE' : 'With our compliments')
      : `${VEL.money(totals.subtotal)} / ${VEL.money(threshold)}`;
    return `<div class="shipping-progress" role="status" aria-live="polite">
      <div class="shipping-progress-title">${unlocked ? '✓ ' : ''}${title}</div>
      <div class="shipping-progress-track" role="progressbar" aria-label="${ar ? 'التوصيل المجاني' : 'Complimentary delivery'}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress)}"><span style="width:${progress}%"></span></div>
      <div class="shipping-progress-detail" dir="${unlocked ? (ar ? 'rtl' : 'ltr') : 'ltr'}">${detail}</div>
    </div>`;
  }

  function renderCartDrawer() {
    const drawer = $('#cart-drawer');
    if (!drawer) return;
    const lang = L();
    const totals = cartTotals();
    const empty = !totals.items.length;

    let itemsHTML = '';
    if (!empty) {
      itemsHTML = totals.items.map(it => `
        <div class="drawer-item">
          <img src="${img(it.prod)}" alt="">
          <div class="di-info">
            <div class="di-name">${VEL.esc(prodName(it.prod))}</div>
            ${cartItemMeta(it)}
            ${it.coating && coatingEligible(it.prod) ? `<div class="di-coat">${coatingChipHTML()}</div>` : ''}
            <div class="di-qty">
              <button data-qtyd="${it.productId}|${it.keyShape}|${it.colorId || ''}|${it.coating ? 1 : 0}" data-qtyv="-1">−</button>
              <input type="text" value="${it.qty}" readonly>
              <button data-qtyd="${it.productId}|${it.keyShape}|${it.colorId || ''}|${it.coating ? 1 : 0}" data-qtyv="1">+</button>
            </div>
          </div>
          <div class="di-side">
            <div class="di-price">${VEL.money(it.prod.price * it.qty)}</div>
            <button class="di-remove" data-remove="${it.productId}|${it.keyShape}|${it.colorId || ''}|${it.coating ? 1 : 0}" title="${lang === 'ar' ? 'إزالة' : 'Remove'}" aria-label="${lang === 'ar' ? 'إزالة من السلة' : 'Remove from cart'}">✕</button>
          </div>
        </div>`).join('');
    } else {
      itemsHTML = `<div class="empty" style="padding:40px 0"><div class="em-ic">🛒</div>${pt('empty_cart')}</div>`;
    }

    const free = state.data.settings.freeShippingThreshold || 0;
    const sub = totals.subtotal;
    const freeRemaining = Math.max(0, free - sub);

    const head = $('#drawer-head-count');
    if (head) head.textContent = '(' + cartCount() + ')';
    $('#drawer-body').innerHTML = itemsHTML;
    const bundleActive = totals.bundleDiscount > 0;
    $('#cart-summary').innerHTML = `
      <div class="summary">
        ${bundleActive ? `<div class="bundle-tag">${pt('bundle_applied')}</div>
        <div class="bundle-price-box"><div class="bp-label">${pt('bundle_price')}</div><div class="bp-val"><span class="old">${VEL.money(totals.bundleSubtotal)}</span><span class="bp-arrow">→</span><span class="bp-new">${VEL.money(totals.bundleSubtotal - totals.bundleDiscount)}</span></div></div>
        <div class="drawer-savebox"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M20 12 12 20 4 12 12 4z"/><path d="M9 12h6"/></svg><div class="txt">${pt('you_saved', { n: Math.round(totals.bundleDiscount).toLocaleString('en-US') })}</div></div>` : ''}
        <div class="row"><span>${pt('subtotal')}</span><span>${VEL.money(totals.subtotal)}</span></div>
        <div class="row"><span>${pt('bundle_discount')}</span><span class="disc">${bundleActive ? '− ' + VEL.money(totals.bundleDiscount) : VEL.money(0)}</span></div>
        ${discountRowHTML(totals)}
        ${coatingRowHTML(totals)}
        <div class="row"><span>${pt('delivery_fee')}</span><span class="mut">${totals.deliveryFee ? VEL.money(totals.deliveryFee) : (freeRemaining <= 0 ? pt('free') : VEL.money(totals.deliveryFee))}</span></div>
        ${shippingProgressHTML(totals)}
        <div class="row total"><span>${pt('total')}</span><span>${VEL.money(totals.total)}</span></div>
      </div>`;
  }

  function openCart() { $('#drawer-overlay').classList.add('open'); $('#cart-drawer').classList.add('open'); document.body.style.overflow = 'hidden'; }
  function closeCart() { $('#drawer-overlay').classList.remove('open'); $('#cart-drawer').classList.remove('open'); document.body.style.overflow = ''; }

  // InstaPay from /api/data settings. Accepts object, JSON string, or alt keys.
  // Hidden only when explicitly disabled or when no URL is configured.
  function getInstapay() {
    const s = (state.data && state.data.settings) || {};
    let cfg = s.instapay;
    if (typeof cfg === 'string') {
      try { cfg = JSON.parse(cfg); } catch (e) { cfg = null; }
    }
    if (!cfg || typeof cfg !== 'object') cfg = {};
    const url = String(cfg.url || s.instapayUrl || s.instapay_url || '').trim();
    const raw = cfg.enabled;
    const off = raw === false || raw === 'false' || raw === 0 || raw === '0';
    return { enabled: !off && !!url, url: url };
  }

  const INSTAPAY_PROOF_COPY = {
    title: 'Upload Transfer Proof',
    description: 'Upload your InstaPay payment screenshot',
    button: 'Upload Transfer Proof',
  };

  function instapayDueHTML(totals) {
    const label = L() === 'ar' ? 'حوّل هذا المبلغ بالضبط' : 'Transfer exactly';
    const note = L() === 'ar'
      ? 'إجمالي الطلب النهائي بعد الخصومات والرسوم وأي إضافات'
      : 'Final checkout total after discounts, Nano Ceramic Coating, delivery and all fees';
    return `<div class="instapay-due" id="instapay-due" data-total="${Number(totals.total || 0)}">
      <span class="instapay-due-label">${VEL.esc(label)}</span>
      <strong class="instapay-due-amount" id="instapay-due-amount">${VEL.money(totals.total)}</strong>
      <small>${VEL.esc(note)}</small>
    </div>`;
  }

  function updateInstapayDue(totals) {
    const box = $('#instapay-due');
    const amount = $('#instapay-due-amount');
    if (!box || !amount) return;
    box.setAttribute('data-total', String(Number(totals.total || 0)));
    amount.textContent = VEL.money(totals.total);
  }

  function paymentMethodsHTML(totals) {
    const ip = getInstapay();
    const cashInner = `<svg class="pay-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#C8A15A"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/></svg>
        <div class="pay-option-body">
          <b class="pay-option-title">${pt('cash')}</b>
          <div class="pay-option-desc">${pt('cod_note')}</div>
        </div>`;
    if (!ip.enabled) {
      return `<div class="pay-option pay-option-static">${cashInner}</div>`;
    }
    const isAr = L() === 'ar';
    const instapayTitle = isAr ? 'انستاباي (InstaPay)' : 'Pay with InstaPay';
    const instapayDesc = isAr ? 'تحويل فوري وآمن عبر تطبيق انستاباي' : 'Instant and secure payment via InstaPay';
    const payBtnText = isAr ? 'فتح رابط الدفع عبر انستاباي ↗' : 'Open InstaPay Link ↗';
    const hint = isAr ? 'اضغط الرابط لإتمام التحويل ثم اضغط تأكيد الطلب بالأسفل' : 'Open link to transfer via InstaPay, then click Place Order below.';
    const safeUrl = VEL.esc(ip.url);
    return `<div class="pay-methods" id="pay-methods">
      <div class="pay-methods-label">${isAr ? 'طريقة الدفع' : 'Payment Method'}</div>
      <label class="pay-option">
        <input type="radio" name="paymentMethod" value="Cash on Delivery" checked>
        ${cashInner}
      </label>
      <label class="pay-option pay-option-instapay" id="pay-option-instapay">
        <input type="radio" name="paymentMethod" value="InstaPay" id="pay-instapay-radio">
        <div class="pay-option-body">
          <a class="pay-instapay-title" href="${safeUrl}" target="_blank" rel="noopener noreferrer" id="instapay-title-link">${instapayTitle}</a>
          <div class="pay-option-desc">${instapayDesc}</div>
          <div class="instapay-cta" id="instapay-cta-box" hidden>
            ${instapayDueHTML(totals || cartTotals())}
            <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-gold btn-sm" id="instapay-link-btn">${payBtnText}</a>
            <div class="instapay-hint">${hint}</div>
            <div class="instapay-proof" id="instapay-proof-box">
              <label class="instapay-proof-label" for="instapay-proof-input">${INSTAPAY_PROOF_COPY.title} <span class="req">*</span></label>
              <div class="instapay-proof-copy">${INSTAPAY_PROOF_COPY.description}</div>
              <input id="instapay-proof-input" name="paymentProof" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" aria-describedby="instapay-proof-error instapay-proof-name">
              <div class="instapay-proof-actions">
                <button type="button" class="btn btn-line btn-sm instapay-proof-picker" id="instapay-proof-picker">${INSTAPAY_PROOF_COPY.button}</button>
                <button type="button" class="btn btn-line btn-sm instapay-proof-remove" id="instapay-proof-remove" hidden>${L() === 'ar' ? 'إزالة' : 'Remove'}</button>
              </div>
              <div class="instapay-proof-preview" id="instapay-proof-preview" hidden>
                <img id="instapay-proof-preview-img" alt="Upload Transfer Proof preview">
              </div>
              <div class="instapay-proof-name" id="instapay-proof-name" aria-live="polite"></div>
              <div class="instapay-proof-error" id="instapay-proof-error" role="alert"></div>
            </div>
          </div>
        </div>
      </label>
    </div>`;
  }

  // ============================================================== CHECKOUT
  function checkoutHTML() {
    const totals = cartTotals();
    if (!totals.items.length) {
      return `<div class="container"><div class="empty"><div class="em-ic">🛒</div>${pt('empty_cart')}<div style="margin-top:16px"><a class="btn btn-gold" href="#/">${pt('continue_shopping')}</a></div></div></div>`;
    }
    const date = new Date().toISOString().slice(0, 10);
    return `${crumbs([pt('breadcrumb_home'), pt('cash')])}<div class="container">
      <div class="checkout-grid">
        <div class="form-card">
          <h2>${pt('order_summary')}</h2>
          <form id="checkout-form" novalidate>
            <div class="frow">
              <div class="field"><label>${pt('full_name')} <span class="req">*</span></label><input name="fullName" required maxlength="60"><div class="field-hint">${L()==='ar'?'الحد الأقصى 60 حرف':'Max 60 characters'}</div></div>
              <div class="field"><label>${pt('phone')} <span class="req">*</span></label><input name="phone" required inputmode="tel" maxlength="20" pattern="[\d\s+\-()]{6,20}"><div class="field-hint">${L()==='ar'?'الحد الأقصى 20 رقم':'Max 20 digits'}</div></div>
            </div>
            <div class="frow">
              <div class="field"><label>${pt('city')} <span class="req">*</span></label><input name="city" required maxlength="40"></div>
              <div class="field"><label>${pt('area')}</label><input name="area"></div>
            </div>
            <div class="field"><label>${pt('full_address')} <span class="req">*</span></label><textarea name="address" rows="3" required maxlength="200"></textarea><div class="field-hint">${L()==='ar'?'الحد أقصى 200 حرف':'Max 200 characters'}</div></div>
            <div class="field"><label>${pt('order_notes')}</label><textarea name="notes" rows="2" maxlength="300"></textarea><div class="field-hint">${L()==='ar'?'الحد أقصى 300 حرف':'Max 300 characters'}</div></div>
            ${paymentMethodsHTML(totals)}
            <button class="btn btn-gold btn-block" type="submit" style="margin-top:20px">${pt('place_order')}</button>
          </form>
        </div>
        <div>
          <div class="form-card">
            <h2>${pt('your_cart')} (${cartCount()})</h2>
            ${totals.items.map(it => `<div class="drawer-item" style="padding:10px 0"><img src="${img(it.prod)}" alt=""><div class="di-info"><div class="di-name" style="font-size:12.5px">${VEL.esc(prodName(it.prod))}</div>${cartItemMeta(it, {style:'font-size:11px'})}${it.coating && coatingEligible(it.prod) ? `<div class="di-coat">${coatingChipHTML()}</div>` : ''}</div><div class="di-side"><div style="font-size:11px;color:var(--muted)">× ${it.qty}</div><div class="di-price" style="font-size:13px">${VEL.money(it.prod.price * it.qty)}</div></div></div>`).join('')}
            ${totals.bundleDiscount ? `<div class="bundle-tag" style="margin-top:14px">${pt('bundle_applied')}</div>
            <div class="bundle-price-box"><div class="bp-label">${pt('bundle_price')}</div><div class="bp-val"><span class="old">${VEL.money(totals.bundleSubtotal)}</span><span class="bp-arrow">→</span><span class="bp-new">${VEL.money(totals.bundleSubtotal - totals.bundleDiscount)}</span></div></div>` : ''}
            <div id="checkout-totals">${checkoutTotalsHTML(totals)}</div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function submitOrder(payload) {
    return fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(r => r.json().then(j => ({ ok: r.ok, j })));
  }

  // ============================================================== HEADER / FOOTER / PROMO
  function headerHTML() {
    const lang = L();
    const navLinks = [
      [pt('key_cases'), '#/category/keycases'],
      [lang === 'ar' ? 'حاملات المفاتيح' : 'Key Holders', '#/category/keyholders'],
      [lang === 'ar' ? 'ميداليات السيارات' : 'Car Medals', '#/category/medals'],
      [lang === 'ar' ? 'الباقات' : 'Packages', '#/packages'],
    ];
    // The Customize entry is ALWAYS part of the main navigation: it is a
    // primary customer flow, so it must never depend on a data condition to
    // show up. (It used to be gated on `czCategories().length`, which silently
    // hid it on any deployment whose catalogue reported no categories — the
    // link simply vanished from the live storefront.) Which categories the
    // customer may pick inside the flow is still driven entirely by the Admin
    // Customize Settings screen.
    navLinks.push([cz('customize'), '#/customize']);
    const topBrandSlugs = ['mercedes-benz','bmw','audi','toyota','hyundai','kia'];
    const topBrands = state.data.brands.filter(b => topBrandSlugs.includes(b.slug));
    return `<header class="header" id="header">
      <div class="container header-inner">
        <button class="mobile-toggle" id="menu-btn" aria-label="Menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>
        <a class="logo header-logo" href="#/"><img class="logo-img" src="/img/veloce-logo.png" alt="VELOCE" width="1255" height="1255"></a>
        <nav class="nav">
          ${navLinks.map(l => l[1] === '#/customize'
            ? `<a href="${l[1]}" data-nav="${l[0]}" class="nav-customize">${l[0]}</a>`
            : `<a href="${l[1]}" data-nav="${l[0]}">${l[0]}</a>`).join('')}
          <a href="#/brands" data-nav="${pt('brands')}">${pt('brands')}</a>
        </nav>
        <div class="header-actions">
          <div class="header-search">
            <button class="icon-btn" id="search-btn" aria-label="Search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4-4"/></svg></button>
            <div class="search-panel hidden" id="search-panel" role="search">
              <button class="search-close" id="search-close" type="button" aria-label="${L() === 'ar' ? 'إغلاق البحث' : 'Close search'}">×</button>
              <input id="search-input" autocomplete="off" placeholder="${VEL.esc(pt('search'))}...">
              <div class="results" id="search-results"></div>
            </div>
          </div>
          <button class="icon-btn" id="cart-btn" aria-label="${VEL.esc(pt('cart'))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3h2l2 12h11l2-8H6"/><circle cx="9" cy="20" r="1"/><circle cx="17" cy="20" r="1"/></svg><span class="badge" id="cart-badge">${cartCount()}</span></button>
          <div class="lang-switch">
            <button data-lang="en" class="${L() === 'en' ? 'active' : ''}">EN</button>
            <button data-lang="ar" class="${L() === 'ar' ? 'active' : ''}">ع</button>
          </div>
        </div>
      </div>
      <div class="nav-mobile hidden" id="nav-mobile">
        <button class="close" id="mobile-close">×</button>
        <a href="#/">${pt('home')}</a>
        ${navLinks.map(l => l[1] === '#/customize'
          ? `<a href="${l[1]}" class="nav-customize-m">${l[0]}</a>`
          : `<a href="${l[1]}">${l[0]}</a>`).join('')}
        <a href="#/fitment">${pt('find_your_key')}</a>
        <a href="#/about">${pt('about_velocci')}</a>
        <div class="nav-brands-section">
          <span class="nav-brands-label">${lang === 'ar' ? 'تسوق حسب الماركة' : 'Shop by Brand'}</span>
          ${topBrands.map(b => `<a href="#/brand/${b.slug}" class="nav-brand-link">${VEL.esc(brandName(b))}</a>`).join('')}
          <a href="#/brands" class="nav-brand-link nav-brand-all">${lang === 'ar' ? 'كل الماركات →' : 'All Brands →'}</a>
        </div>
        <div class="langrow">
          <button class="btn btn-outline btn-sm" data-lang="en">English</button>
          <button class="btn btn-outline btn-sm" data-lang="ar">العربية</button>
        </div>
      </div>
    </header>`;
  }

  function footerHTML() {
    const s = state.data.settings;
    const lang = L();
    return `<footer class="footer">
      <div class="container">
        <div class="footer-grid">
          <div>
            <a class="logo" href="#/"><span class="mark">${VEL.logoMark(28, '#DCC58F')}</span><span class="word" style="color:#fff">VELOCE</span></a>
            <p>${VEL.esc(fld(s, 'footerAbout'))}</p>
            <div class="socials">
              <a href="https://instagram.com/${VEL.esc(s.instagram)}" target="_blank" rel="noopener" aria-label="Instagram"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17" cy="7" r="1"/></svg></a>
              <a href="https://facebook.com/${VEL.esc(s.facebook)}" target="_blank" rel="noopener" aria-label="Facebook"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"><path d="M15 3h-2a4 4 0 0 0-4 4v3H6v4h3v7h4v-7h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/></svg></a>
              <a href="https://tiktok.com/@${VEL.esc(s.tiktok)}" target="_blank" rel="noopener" aria-label="TikTok"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"><path d="M16 4c.5 2 2 3.5 4 3.7v3c-1.5 0-3-.5-4-1.3v6a6 6 0 1 1-4-5.7"/></svg></a>
              <a href="https://wa.me/${VEL.esc(s.whatsapp.replace(/\D/g, ''))}" target="_blank" rel="noopener" aria-label="WhatsApp"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"><path d="M12 3a9 9 0 0 0-7.4 14L3 21l4.3-1.4A9 9 0 1 0 12 3Z"/></svg></a>
            </div>
          </div>
          <div>
            <h4>${lang === 'ar' ? 'روابط مهمة' : 'Quick Links'}</h4>
            <ul>
              <li><a href="#/about">${pt('about_velocci')}</a></li>
              <li><a href="#/customize">${czE('customize')}</a></li>
              <li><a href="#/keyguide">${pt('keyguide')}</a></li>
              <li><a href="#/shipping">${pt('shipping')}</a></li>
              <li><a href="#/warranty">${pt('warranty_page')}</a></li>
            </ul>
          </div>
        </div>
        <div class="footer-bottom">
          <span>${VEL.esc(fld(s, 'copyright'))}</span>
          <span>${VEL.esc(fld(s, 'deliveryNote'))}</span>
        </div>
      </div>
    </footer>`;
  }

  function promoHTML() {
    const p = state.data.promoBar;
    if (!p) return '';
    return `<div class="promo"><div class="container"><div class="inner">
      <strong>${VEL.esc(fld(p, 'text'))}</strong>
      <span class="sub">${VEL.esc(fld(p, 'sub'))}</span>
      <span class="count" id="countdown"><span class="cell" id="cd-d">--</span><span class="sep">:</span><span class="cell" id="cd-h">--</span><span class="sep">:</span><span class="cell" id="cd-m">--</span><span class="sep">:</span><span class="cell" id="cd-s">--</span></span>
    </div></div></div>`;
  }


  // ============================================================== PACKAGES PAGE
  function packagesHTML() {
    const lang = L();
    const bundles = (state.data.bundles || []).filter(b => b.active);
    return `${crumbs([pt('breadcrumb_home'), lang === 'ar' ? 'الباقات والمجموعات' : 'Packages & Sets'])}
    <div class="container">
      <div class="section">
        <div class="section-head"><div><span class="kicker">${lang === 'ar' ? 'وفّر أكثر' : 'Save More'}</span><h2>${lang === 'ar' ? 'الباقات والمجموعات' : 'Packages & Sets'}</h2></div></div>
        <p class="packages-intro">${lang === 'ar' ? 'احصل على مجموعة كاملة من أغطية المفاتيح والحاملات والميداليات لسيارتك المفضلة بسعر مخفض.' : 'Get a complete set of key covers, holders, and medals for your favorite car brand at a bundled price.'}</p>
        ${bundles.length ? `<div class="packages-grid">${bundles.map(b => {
          const br = brand(b.brandSlug);
          const items = brandSetItems(b.brandSlug);
          const trio = [items.keyCase, items.medal, items.keyHolder].filter(Boolean);
          const save = Math.max(0, b.normalTotal - b.bundlePrice);
          return `<div class="package-card">
            <div class="pc-brand">${br ? brandLogo(br, 36) : ''}</div>
            <h3 class="pc-title">${VEL.esc(fld(b, 'title'))}</h3>
            <p class="pc-sub">${VEL.esc(fld(b, 'sub'))}</p>
            <div class="pc-items">
              ${trio.map(it => `<div class="pc-item"><img src="${img(it)}" alt=""><span>${VEL.esc(catLabel(it.category))}</span></div>`).join('')}
            </div>
            <div class="pc-pricing">
              <span class="pc-regular">${VEL.money(b.normalTotal)}</span>
              <span class="pc-bundle">${VEL.money(b.bundlePrice)}</span>
              <span class="pc-save">${lang === 'ar' ? 'توفير' : 'Save'} ${VEL.money(save)}</span>
            </div>
            <a class="btn btn-gold btn-block" href="#/brand/${b.brandSlug}">${lang === 'ar' ? 'تسوق المجموعة' : 'Shop This Set'}</a>
          </div>`;
        }).join('')}</div>` : ''}
        <div class="packages-all">
          <h3>${lang === 'ar' ? 'أو تسوق حسب فئة المنتج' : 'Or Shop by Product Category'}</h3>
          <div class="packages-cats">
            <a class="btn btn-outline" href="#/category/keycases">${pt('key_cases')}</a>
            <a class="btn btn-outline" href="#/category/keyholders">${lang === 'ar' ? 'حاملات المفاتيح' : 'Key Holders'}</a>
            <a class="btn btn-outline" href="#/category/medals">${lang === 'ar' ? 'ميداليات السيارات' : 'Car Medals'}</a>
            <a class="btn btn-gold" href="#/fitment">${pt('find_your_key')} →</a>
          </div>
        </div>
      </div>
    </div>`;
  }

  // ============================================================== ROUTER
  let lastProductSlug = null;
  // Search's outside-tap listener is kept here so a re-render (language switch)
  // replaces it instead of stacking a second one on the document.
  let searchOutsideEvent = 'pointerdown';
  let searchOutsideHandler = null;

  // COLLECTIONS OVERVIEW PAGE — shows all categories
  function collectionsHTML() {
    const lang = L();
    const cats = [
      { key: 'keycase', name: lang === 'ar' ? 'جرابات المفاتيح' : 'Key Cases', desc: lang === 'ar' ? 'جرابات مفاتيح فاخرة من ألياف الكربون والجلد' : 'Premium key covers in carbon fibre and leather', icon: '🔑' },
      { key: 'keyholder', name: lang === 'ar' ? 'حاملات المفاتيح' : 'Key Holders', desc: lang === 'ar' ? 'حاملات مفاتيح معدنية فاخرة بتفاصيل ثلاثية الأبعاد' : 'Illuminated 3D metal key holders', icon: '💡' },
      { key: 'medal', name: lang === 'ar' ? 'ميداليات السيارات' : 'Car Medals', desc: lang === 'ar' ? 'ميداليات فاخرة للمقتنين' : 'Collector-grade car medals', icon: '🏅' },
    ];
    return `${crumbs([pt('breadcrumb_home'), lang === 'ar' ? 'المجموعات' : 'Collections'])}
      <div class="container">
        <div class="collections-page">
          <div class="collections-head">
            <h1 class="collections-title">${lang === 'ar' ? 'المجموعات' : 'Collections'}</h1>
            <p class="collections-sub">${lang === 'ar' ? 'اختر مجموعة لاستكشاف منتجاتنا الفاخرة' : 'Choose a collection to explore our premium products'}</p>
          </div>
          <div class="collections-grid">
            ${cats.map(c => {
              const count = state.data.products.filter(p => p.category === c.key && p.active).length;
              return `<a class="collection-card" href="#/category/${c.key}">
                <div class="collection-icon">${c.icon}</div>
                <div class="collection-info">
                  <h2 class="collection-name">${c.name}</h2>
                  <p class="collection-desc">${c.desc}</p>
                  <span class="collection-count">${count} ${lang === 'ar' ? 'منتج' : 'products'}</span>
                </div>
                <span class="collection-arrow">→</span>
              </a>`;
            }).join('')}
          </div>
        </div>
      </div>`;
  }

  function route() {
    const hash = (location.hash || '#/').slice(1) || '/';
    const parts = hash.split('?')[0].split('/').filter(Boolean);
    const query = {};
    (location.hash.split('?')[1] || '').split('&').forEach(kv => { const [k, v] = kv.split('='); if (k) query[k] = decodeURIComponent(v || ''); });

    let html = '';
    const first = parts[0] || '';
    // Tracking: a product view fires only when the product route is entered
    // with a new slug. In-place re-renders (shape/color pick, language switch)
    // call route() again for the SAME slug and must not re-fire ViewContent.
    // lastProductSlug resets to null on any non-product route so returning to
    // a product later counts as a fresh view.
    if (first !== 'product') lastProductSlug = null;
    if (first === '' ) html = homeHTML();
    else if (first === 'product') {
      if (parts[1] !== lastProductSlug) {
        state.productShape = {}; state.productQty = 1; state.productOption = 0;
        const pv = state.data.products.find(function (x) { return x.slug === parts[1]; });
        // <-- ADD (tracking ViewContent / view_item; safe when tracker blocked)
        if (pv && window.vtrack) window.vtrack.viewContent(pv.id, pv.name_en, pv.price);
      }
      lastProductSlug = parts[1];
      html = pdpHTML(parts[1]);
    }
    else if (first === 'collections') html = collectionsHTML();
    else if (first === 'category') html = categoryHTML(parts[1]);
    else if (first === 'brand' && parts[1]) html = brandHTML(parts[1]);
    else if (first === 'brands') html = brandsHTML();
    else if (first === 'fitment') html = fitmentHTML();
    else if (first === 'packages') html = packagesHTML();
    else if (first === 'customize') html = customizeHTML();
    else if (first === 'checkout') {
      const ct = cartTotals();
      // <-- ADD (tracking InitiateCheckout / begin_checkout; fires once per
      // checkout visit — vtrack.once('ic') is reset when leaving #/checkout)
      if (ct.items.length && window.vtrack && window.vtrack.once('ic')) {
        window.vtrack.initiateCheckout(
          ct.items.map(function (i) { return i.productId; }),
          ct.total,
          ct.items.reduce(function (s, i) { return s + i.qty; }, 0)
        );
      }
      html = checkoutHTML();
    }
    else if (first === 'success') html = successHTML(parts[1] || query.id);
    else if (first === 'keyguide') html = staticHTML('keyguide');
    else if (first === 'shipping') html = staticHTML('shipping');
    else if (first === 'warranty') html = staticHTML('warranty');
    else if (first === 'about') html = staticHTML('about');
    else if (first === 'workshop') html = staticHTML('workshop');
    else if (first === 'account') html = accountHTML();
    else html = notFound();

    main().innerHTML = html;
    window.scrollTo(0, 0);
    bindPage();
  }

  function fmtDate(iso) { try { return new Date(iso).toLocaleDateString(L() === 'ar' ? 'ar-EG' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return iso || ''; } }

  function successHTML(id) {
    const o = state.lastOrder && state.lastOrder.id === id ? state.lastOrder : null;
    if (!o) {
      return `<div class="container"><div class="success">
        <div class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></div>
        <h1>${pt('order_confirmed')}</h1>
        <p>${pt('your_order_is')}</p>
        <p style="color:var(--muted)">${pt('order_id')}: <b style="color:var(--gold-deep)">${VESt(id)}</b></p>
        <div style="margin-top:20px"><a class="btn btn-gold" href="#/">${pt('back_home')}</a></div>
      </div></div>`;
    }
    const itemsHTML = o.items.map(it => {
      const v = vehicleLabel(it.fitment);
      const nm = L() === 'ar' ? (it.name_ar || it.name_en) : (it.name_en || it.name_ar);
      const shape = it.keyShape ? VESt(shapeLabel(it.keyShape)) : '';
      const colorPart = it.color && it.color.hex ? `${colorDot(it.color, 10)} ${VESt(colorLabel(it.color))}` : '';
      const meta = [shape, colorPart].filter(Boolean).join(' · ');
      return `<div class="s-item"><img src="${it.image}" alt=""><div class="s-info"><div class="s-name">${VESt(nm)}</div>${v ? `<div class="s-vehicle">${VESt(v)}${meta ? ' · ' + meta : ''}</div>` : (meta ? `<div class="s-vehicle">${meta}</div>` : '')}${it.coating ? `<div class="di-coat">${coatingChipHTML()}</div>` : ''}<div class="s-qty">${pt('quantity')}: ${it.qty}</div></div><div class="s-price">${VEL.money(it.lineTotal)}</div></div>`;
    }).join('');
    return `<div class="container"><div class="success">
      <div class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></div>
      <h1>${pt('order_confirmed')}</h1>
      <p>${pt('your_order_is')}</p>

      <div class="success-card">
        <div class="sc-row"><span>${pt('order_id')}</span><b class="gold">${VESt(o.id)}</b></div>
        <div class="sc-row"><span>${pt('order_date')}</span><span>${VESt(fmtDate(o.createdAt))}</span></div>
        <div class="sc-row"><span>${pt('payment_method')}</span><b class="cod">${o.payment === 'InstaPay' ? `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg> InstaPay` : `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/></svg> ${pt('cash_on_delivery')}`}</b></div>
        <div class="sc-note">${o.payment === 'InstaPay' ? (L() === 'ar' ? 'تم اختيار الدفع عبر انستاباي · حالة الدفع: Pending Verification' : 'InstaPay payment status: Pending Verification') : pt('cod_note')}</div>
      </div>

      ${o.bundleDiscount ? `<div class="bundle-tag" style="display:flex;gap:8px;justify-content:center;margin:22px 0 6px">${pt('bundle_applied')}</div>
      <div class="bundle-price-box" style="border:1px dashed var(--gold);border-radius:10px;background:var(--ivory);padding:16px 20px"><div class="bp-label">${pt('bundle_price')}</div><div class="bp-val"><span class="old">${VEL.money(o.subtotal)}</span><span class="bp-arrow">→</span><span class="bp-new">${VEL.money(o.subtotal - o.bundleDiscount)}</span></div></div>
      <div class="drawer-savebox" style="margin:12px 0 0"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M20 12 12 20 4 12 12 4z"/><path d="M9 12h6"/></svg><div class="txt">${pt('you_saved', { n: Math.round(o.bundleDiscount).toLocaleString('en-US') })}</div></div>` : ''}

      <div class="success-card">
        <h3>${pt('order_items')}</h3>
        ${itemsHTML}
        <div class="s-totals">
          <div class="row"><span>${pt('subtotal')}</span><span>${VEL.money(o.subtotal)}</span></div>
          ${o.bundleDiscount ? `<div class="row"><span>${pt('bundle_discount')}</span><span class="disc">− ${VEL.money(o.bundleDiscount)}</span></div>` : ''}
          ${o.discount ? `<div class="row"><span>${VEL.esc(dcopy('label'))} <span class="discount-code-tag">${VEL.esc(o.discountCode || '')}</span></span><span class="disc">− ${VEL.money(o.discount)}</span></div>` : ''}
          ${coatingRowHTML(o)}
          <div class="row"><span>${pt('delivery_fee')}</span><span>${o.deliveryFee ? VEL.money(o.deliveryFee) : pt('free')}</span></div>
          <div class="row total"><span>${pt('total')}</span><span>${VEL.money(o.total)}</span></div>
        </div>
      </div>

      <div class="success-card">
        <h3>${pt('customer_details')}</h3>
        <div class="sc-cust"><b>${VESt(o.customer.fullName)}</b> · ${VESt(o.customer.phone)}</div>
        <div class="sc-cust">${VESt(o.customer.city)}${o.customer.area ? ', ' + VESt(o.customer.area) : ''} · ${VESt(o.customer.address)}${o.customer.notes ? '<br>' + VESt(o.customer.notes) : ''}</div>
      </div>

      <div style="margin-top:20px"><a class="btn btn-gold" href="#/">${pt('back_home')}</a> <a class="btn btn-line" href="#/category/keycases">${pt('continue_shopping')}</a></div>
    </div></div>`;
  }
  const VESt = (s) => VEL.esc(s || '');

  function accountHTML() {
    return `<div class="container"><div class="section" style="padding-top:40px"><div class="container" style="padding:0;max-width:640px">
      <div class="form-card">
        <h2>${pt('account')}</h2>
        <p style="color:var(--muted);font-size:13px">${pt('cod_note')}</p>
        <p style="color:var(--muted);font-size:13px">You can also pre-order reserved items or contact us on WhatsApp.</p>
        <a class="btn btn-gold" href="#/checkout">${pt('proceed_to_checkout')}</a>
      </div>
    </div></div></div>`;
  }

  // ============================================================== CUSTOMIZE
  // The five-step bespoke flow. The categories are NEVER hard-coded: they come
  // from the Admin-controlled Customize settings via /api/data → `customize`
  // (only the ones switched ON for Customize, while normal shopping keeps
  // showing every active category).
  const CZ_PHOTO_MAX_BYTES = 8 * 1024 * 1024;     // raw file
  const CZ_PHOTO_MAX_DATA = 4.2 * 1024 * 1024;    // after optimization
  const CZ_PHOTO_DIM = 1600;                      // longest edge
  const CZ_TEXT = {
    customize: ['Customize', 'تخصيص'],
    kicker: ['Bespoke Atelier', 'أتيليه خاص'],
    title: ['Customize Your Car', 'خصّص سيارتك'],
    sub: ['Choose a category, show us your car and tell us exactly what you have in mind. Our atelier will contact you to make it real.',
      'اختر الفئة، وأرسل لنا صورة سيارتك، وأخبرنا بالضبط بما تريده. سيتواصل معك الأتيليه لتنفيذه.'],
    // Copy for the HOMEPAGE banner only. The banner deliberately reuses
    // `kicker`, `customize` and `title` above, so the homepage and the
    // five-step flow can never drift apart (and nothing here touches the
    // site dictionary, the API or the database).
    home_sub: ['Tell us exactly what you have in mind and our atelier will craft it for your car.',
      'أخبرنا بما تريده بالضبط وسيقوم أتيليهنا بتنفيذه خصيصًا لسيارتك.'],
    step1: ['Choose', 'الفئة'],
    step2: ['Photo', 'الصورة'],
    step3: ['Car info', 'السيارة'],
    step4: ['Your request', 'طلبك'],
    step5: ['Your details', 'بياناتك'],
    s1_title: ['Choose a category', 'اختر الفئة'],
    s1_sub: ['What would you like us to customize for you?', 'ما الذي تريد أن نخصصه لك؟'],
    s2_title: ['Upload a photo of your car', 'ارفع صورة سيارتك'],
    s2_sub: ['A clear photo helps our team advise you precisely.', 'صورة واضحة تساعد فريقنا على تقديم النصيحة بدقة.'],
    upload_cta: ['Tap to upload a photo', 'اضغط لرفع صورة'],
    upload_hint: ['Gallery or camera · JPG, PNG or WebP · max 5 MB', 'من المعرض أو الكاميرا · JPG أو PNG أو WebP · بحد أقصى 5 ميجابايت'],
    replace: ['Replace photo', 'تغيير الصورة'],
    remove: ['Remove', 'إزالة'],
    photo_ready: ['Photo added', 'تمت إضافة الصورة'],
    photo_type_err: ['Please upload a JPG, PNG or WebP image.', 'يرجى رفع صورة بصيغة JPG أو PNG أو WebP.'],
    photo_size_err: ['That photo is too large (max 8 MB).', 'الصورة كبيرة جدًا (بحد أقصى 8 ميجابايت).'],
    photo_big_err: ['That photo is too large after optimization. Please choose a smaller one.', 'الصورة كبيرة جدًا بعد الضغط. يرجى اختيار صورة أصغر.'],
    photo_read_err: ['We could not read that file. Please try another photo.', 'لم نتمكن من قراءة الملف. يرجى تجربة صورة أخرى.'],
    s3_title: ['Car information', 'بيانات السيارة'],
    car_brand: ['Car brand', 'ماركة السيارة'],
    car_brand_ph: ['e.g. Mercedes-Benz', 'مثال: مرسيدس'],
    car_model: ['Car model', 'موديل السيارة'],
    car_model_ph: ['e.g. C-Class', 'مثال: سي كلاس'],
    model_year: ['Model year', 'سنة الصنع'],
    car_details: ['Additional car details', 'تفاصيل إضافية عن السيارة'],
    car_details_ph: ['Colour, trim, interior — anything that helps us.', 'اللون، الفئة، المقصورة — أي تفاصيل تساعدنا.'],
    s4_title: ['What would you like us to customize?', 'ماذا تريد أن نخصص؟'],
    s4_sub: ['Describe exactly what you want — materials, colours, engraving, ideas.', 'اكتب بالضبط ما تريده — الخامات، الألوان، الحفر، والأفكار.'],
    request_ph: ['Tell us exactly what you want us to customize for your car...', 'أخبرنا بالضبط بما تريد أن نخصصه لسيارتك...'],
    s5_title: ['Your information', 'بياناتك'],
    full_name: ['Full name', 'الاسم بالكامل'],
    phone: ['Phone number', 'رقم الهاتف'],
    whatsapp: ['WhatsApp number', 'رقم واتساب'],
    email: ['Email (optional)', 'البريد الإلكتروني (اختياري)'],
    preferred_contact: ['Preferred contact method', 'طريقة التواصل المفضلة'],
    contact_phone: ['Phone call', 'اتصال هاتفي'],
    contact_whatsapp: ['WhatsApp', 'واتساب'],
    contact_email: ['Email', 'البريد الإلكتروني'],
    additional_notes: ['Additional notes', 'ملاحظات إضافية'],
    required: ['Required', 'مطلوب'],
    submit: ['SUBMIT CUSTOM REQUEST', 'إرسال طلب التخصيص'],
    submitting: ['Submitting…', 'جارٍ الإرسال…'],
    success_title: ['Request received', 'تم استلام الطلب'],
    success_msg: ['Your customization request has been received. Our team will contact you shortly.',
      'تم استلام طلب التخصيص الخاص بك. سيتواصل معك فريقنا قريبًا.'],
    request_id: ['Request ID', 'رقم الطلب'],
    success_note: ['Keep this number for reference — we reply on the contact method you chose.',
      'احتفظ بهذا الرقم للمراجعة — سنرد عليك عبر وسيلة التواصل التي اخترتها.'],
    back_home: ['Back to home', 'العودة للرئيسية'],
    unavailable_title: ['Customization is coming soon', 'التخصيص قريبًا'],
    unavailable_sub: ['Our atelier is not accepting custom requests right now. Meanwhile, explore the collection.',
      'الأتيليه لا يستقبل طلبات التخصيص حاليًا. في الوقت نفسه، استكشف المجموعة.'],
    brand_hint: ['Start typing your brand', 'ابدأ بكتابة الماركة'],
    err_form: ['Something went wrong. Please try again.', 'حدث خطأ ما. يرجى المحاولة مرة أخرى.'],
    err_network: ['We could not reach the atelier. Please check your connection and try again.', 'تعذر الوصول إلى الأتيليه. تحقق من الاتصال وحاول مرة أخرى.'],
  };
  function cz(key) { const v = CZ_TEXT[key]; if (!v) return key; return L() === 'ar' ? v[1] : v[0]; }
  const czE = (key) => VEL.esc(cz(key));

  // The site's real categories, in the order the storefront and the Admin
  // Customize Settings screen already use them. Only used as a label/order
  // source for the fallback below — never to invent categories.
  const CZ_CAT_DICT = { keycase: 'key_cases', keyholder: 'key_holders', medal: 'car_medals' };
  const CZ_CAT_ORDER = { keycase: 1, keyholder: 2, medal: 3 };

  function czCategories() {
    const c = state.data && state.data.customize;
    const enabled = (c && Array.isArray(c.categories)) ? c.categories.filter(Boolean) : [];
    if (enabled.length) return enabled;
    // The API can report no Customize categories — for example a database
    // whose `categories` table holds no rows. The flow must stay usable
    // anyway, so fall back to the categories the storefront already knows:
    // first the catalogue, then the categories the products belong to. Both
    // are the site's own real categories, never a hard-coded list, and the
    // Admin ON/OFF switch still governs the normal case above.
    const catalogue = (state.data && Array.isArray(state.data.categories))
      ? state.data.categories.filter((x) => x && x.active !== false)
      : [];
    if (catalogue.length) return catalogue;
    const seen = {};
    return ((state.data && state.data.products) || []).reduce((acc, p) => {
      const key = p && p.category;
      if (!key || seen[key]) return acc;
      seen[key] = true;
      const dictKey = CZ_CAT_DICT[key] || key;
      acc.push({
        id: key,
        slug: key,
        name_en: t(dictKey, null, 'en'),
        name_ar: t(dictKey, null, 'ar'),
        image: (p.images && p.images[0]) || p.main_image || null,
        icon: null,
        product_count: 0,
        order: CZ_CAT_ORDER[key] || 99,
      });
      return acc;
    }, []).sort((a, b) => (a.order || 0) - (b.order || 0));
  }
  function czCatName(c) { return (L() === 'ar' && c.name_ar) ? c.name_ar : (c.name_en || c.slug || c.id); }

  // Which of the five steps are already satisfied (drives the stepper).
  function czStepDone() {
    const f = state.customize;
    return [
      !!f.category,
      !!f.photo,
      !!(f.carBrand && f.carModel && f.modelYear),
      !!(f.request && String(f.request).trim().length >= 10),
      !!(f.fullName && f.phone),
    ];
  }
  function czStepItems() {
    const done = czStepDone();
    const firstOpen = done.indexOf(false);
    return done.map((d, i) => {
      const cls = d ? 'done' : (i === (firstOpen < 0 ? done.length - 1 : firstOpen) ? 'active' : '');
      return `<li class="cz-step ${cls}"><span class="cz-step-n">${d ? '✓' : i + 1}</span><span class="cz-step-l">${czE('step' + (i + 1))}</span></li>`;
    }).join('');
  }
  function czSyncSteps() { const el = $('#cz-steps'); if (el) el.innerHTML = czStepItems(); }

  function czNewClientKey() {
    return 'cz_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function czPhotoInner() {
    const f = state.customize;
    const err = f.errors.carImage ? `<div class="cz-err">${VESt(f.errors.carImage)}</div>` : '';
    if (f.photo) {
      return `<div class="cz-preview-wrap">
          <img class="cz-preview" src="${f.photo}" alt="Your car">
          <span class="cz-preview-badge">✓ ${czE('photo_ready')}</span>
        </div>
        <div class="cz-photo-actions">
          <button type="button" class="btn btn-outline btn-sm" data-cz-action="replace">${czE('replace')}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-cz-action="remove">${czE('remove')}</button>
        </div>${err}`;
    }
    return `<div class="cz-drop-inner">
        <span class="cz-drop-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 16.5 8.5 12l3 3L15 11l5 5.5"/><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.6"/></svg></span>
        <b>${czE('upload_cta')}</b>
        <span class="cz-drop-hint">${czE('upload_hint')}</span>
      </div>${err}`;
  }
  function czRenderPhoto() {
    const host = $('#cz-photo');
    if (!host) return;
    host.classList.toggle('has-photo', !!state.customize.photo);
    host.innerHTML = czPhotoInner();
  }

  // Reads the picked file, downscaling it in the browser so a 12 MP phone photo
  // travels as a few hundred KB. Any failure (no canvas, HEIC, …) falls back to
  // the original data URL — the server validates type and size again anyway.
  function czReadImage(file) {
    return new Promise((resolve) => {
      let reader;
      try { reader = new FileReader(); } catch (e) { return resolve({ ok: false }); }
      reader.onerror = () => resolve({ ok: false });
      reader.onload = () => {
        const raw = String(reader.result || '');
        if (!raw || raw.indexOf('data:image/') !== 0) return resolve({ ok: false });
        let settled = false;
        const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
        // Safety net: if the browser never reports load/error (unsupported
        // format, blocked decode, headless environment), use the original file.
        const timer = setTimeout(() => done({ ok: true, dataUrl: raw }), 4000);
        let image;
        try { image = new Image(); } catch (e) { return done({ ok: true, dataUrl: raw }); }
        image.onerror = () => done({ ok: true, dataUrl: raw });
        image.onload = () => {
          try {
            const w0 = image.width || 0, h0 = image.height || 0;
            if (!w0 || !h0) return done({ ok: true, dataUrl: raw });
            const scale = Math.min(1, CZ_PHOTO_DIM / Math.max(w0, h0));
            const w = Math.max(1, Math.round(w0 * scale));
            const h = Math.max(1, Math.round(h0 * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext && canvas.getContext('2d');
            if (!ctx) return done({ ok: true, dataUrl: raw });
            ctx.drawImage(image, 0, 0, w, h);
            const out = canvas.toDataURL('image/jpeg', 0.85);
            if (!out || out.indexOf('data:image/') !== 0 || out.length >= raw.length) {
              return done({ ok: true, dataUrl: raw });
            }
            done({ ok: true, dataUrl: out, compressed: true });
          } catch (e) { done({ ok: true, dataUrl: raw }); }
        };
        image.src = raw;
      };
      reader.readAsDataURL(file);
    });
  }

  async function czHandleFile(file) {
    const f = state.customize;
    if (!file) return;
    const type = String(file.type || '').toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp|heic|heif|avif)$/.test(type)) {
      f.errors = Object.assign({}, f.errors, { carImage: cz('photo_type_err') });
      czRenderPhoto();
      return;
    }
    if (file.size > CZ_PHOTO_MAX_BYTES) {
      f.errors = Object.assign({}, f.errors, { carImage: cz('photo_size_err') });
      czRenderPhoto();
      return;
    }
    const res = await czReadImage(file);
    if (!res.ok || !res.dataUrl) {
      f.errors = Object.assign({}, f.errors, { carImage: cz('photo_read_err') });
      czRenderPhoto();
      return;
    }
    if (res.dataUrl.length > CZ_PHOTO_MAX_DATA) {
      f.errors = Object.assign({}, f.errors, { carImage: cz('photo_big_err') });
      czRenderPhoto();
      return;
    }
    f.photo = res.dataUrl;
    f.photoName = file.name || '';
    f.photoSize = file.size;
    delete f.errors.carImage;
    czRenderPhoto();
    czSyncSteps();
    notify(cz('photo_ready'), 'gold');
  }

  function czError(k) {
    const e = state.customize.errors[k];
    return e ? `<div class="cz-err">${VESt(e)}</div>` : '';
  }
  function customizeHTML() {
    if (state.customize.success) return czSuccessHTML();
    const cats = czCategories();
    const f = state.customize;

    if (!cats.length) {
      return `${crumbs([pt('breadcrumb_home'), czE('customize')])}
      <div class="container"><div class="cz-empty">
        <div class="cz-empty-ic" aria-hidden="true">✦</div>
        <h1>${czE('unavailable_title')}</h1>
        <p>${czE('unavailable_sub')}</p>
        <div class="cz-empty-actions">
          <a class="btn btn-gold" href="#/collections">${pt('continue_shopping')}</a>
          <a class="btn btn-ghost" href="#/">${pt('back_home')}</a>
        </div>
      </div></div>`;
    }

    return `${crumbs([pt('breadcrumb_home'), czE('customize')])}
    <section class="cz-hero">
      <div class="container">
        <span class="kicker">${czE('kicker')}</span>
        <h1>${czE('title')}</h1>
        <p>${czE('sub')}</p>
      </div>
    </section>
    <div class="container cz-wrap">
      <ol class="cz-steps" id="cz-steps">${czStepItems()}</ol>

      <form id="cz-form" class="cz-form" novalidate>
        <section class="cz-block" id="cz-block-1">
          <div class="cz-block-head"><span class="cz-num">1</span><div><h2>${czE('s1_title')}</h2><p>${czE('s1_sub')}</p></div></div>
          <div class="cz-cats">
            ${cats.map(c => `<button type="button" class="cz-cat ${f.category === c.id ? 'selected' : ''}" data-cz-cat="${VEL.esc(c.id)}">
              <span class="cz-cat-img">${c.image ? `<img src="${VEL.esc(c.image)}" alt="" loading="lazy">` : '◆'}</span>
              <span class="cz-cat-body">
                <span class="cz-cat-name">${VEL.esc(czCatName(c))}</span>
                <span class="cz-cat-count">${c.product_count || 0} ${VEL.plural(c.product_count || 0, 'product', 'products')}</span>
              </span>
              <span class="cz-cat-check" aria-hidden="true">✓</span>
            </button>`).join('')}
          </div>
          ${czError('category')}
        </section>

        <section class="cz-block" id="cz-block-2">
          <div class="cz-block-head"><span class="cz-num">2</span><div><h2>${czE('s2_title')}</h2><p>${czE('s2_sub')}</p></div></div>
          <div class="cz-upload ${f.photo ? 'has-photo' : ''}" id="cz-photo">${czPhotoInner()}</div>
          <input type="file" id="cz-file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden>
        </section>

        <section class="cz-block" id="cz-block-3">
          <div class="cz-block-head"><span class="cz-num">3</span><div><h2>${czE('s3_title')}</h2></div></div>
          <div class="frow">
            <div class="field">
              <label for="cz-brand">${czE('car_brand')} <span class="req">*</span></label>
              <input id="cz-brand" name="carBrand" list="cz-brand-list" maxlength="60" placeholder="${czE('car_brand_ph')}" value="${VEL.esc(f.carBrand)}">
              <datalist id="cz-brand-list">${(state.data.brands || []).map(b => `<option value="${VEL.esc(b.name_en || '')}"></option>`).join('')}</datalist>
              ${czError('carBrand')}
            </div>
            <div class="field">
              <label for="cz-model">${czE('car_model')} <span class="req">*</span></label>
              <input id="cz-model" name="carModel" maxlength="60" placeholder="${czE('car_model_ph')}" value="${VEL.esc(f.carModel)}">
              ${czError('carModel')}
            </div>
          </div>
          <div class="frow">
            <div class="field">
              <label for="cz-year">${czE('model_year')} <span class="req">*</span></label>
              <input id="cz-year" name="modelYear" inputmode="numeric" maxlength="4" placeholder="2022" value="${VEL.esc(f.modelYear)}">
              ${czError('modelYear')}
            </div>
            <div class="field">
              <label for="cz-details">${czE('car_details')}</label>
              <input id="cz-details" name="carDetails" maxlength="600" placeholder="${czE('car_details_ph')}" value="${VEL.esc(f.carDetails)}">
            </div>
          </div>
        </section>

        <section class="cz-block" id="cz-block-4">
          <div class="cz-block-head"><span class="cz-num">4</span><div><h2>${czE('s4_title')}</h2><p>${czE('s4_sub')}</p></div></div>
          <div class="field">
            <textarea id="cz-request" name="customizationRequest" rows="7" maxlength="2000" placeholder="${czE('request_ph')}">${VESt(f.request)}</textarea>
            ${czError('customizationRequest')}
          </div>
        </section>

        <section class="cz-block" id="cz-block-5">
          <div class="cz-block-head"><span class="cz-num">5</span><div><h2>${czE('s5_title')}</h2></div></div>
          <div class="frow">
            <div class="field">
              <label for="cz-name">${czE('full_name')} <span class="req">*</span></label>
              <input id="cz-name" name="fullName" maxlength="60" autocomplete="name" value="${VEL.esc(f.fullName)}">
              ${czError('fullName')}
            </div>
            <div class="field">
              <label for="cz-phone">${czE('phone')} <span class="req">*</span></label>
              <input id="cz-phone" name="phone" inputmode="tel" maxlength="20" autocomplete="tel" value="${VEL.esc(f.phone)}">
              ${czError('phone')}
            </div>
          </div>
          <div class="frow">
            <div class="field">
              <label for="cz-whatsapp">${czE('whatsapp')}</label>
              <input id="cz-whatsapp" name="whatsapp" inputmode="tel" maxlength="20" value="${VEL.esc(f.whatsapp)}">
              ${czError('whatsapp')}
            </div>
            <div class="field">
              <label for="cz-email">${czE('email')}</label>
              <input id="cz-email" name="email" type="email" inputmode="email" maxlength="120" autocomplete="email" value="${VEL.esc(f.email)}">
              ${czError('email')}
            </div>
          </div>
          <div class="field">
            <label>${czE('preferred_contact')} <span class="req">*</span></label>
            <div class="cz-contacts">
              ${[['Phone', 'contact_phone'], ['WhatsApp', 'contact_whatsapp'], ['Email', 'contact_email']].map(([val, key]) => `<label class="cz-contact ${f.preferredContact === val ? 'active' : ''}">
                <input type="radio" name="preferredContact" value="${val}" ${f.preferredContact === val ? 'checked' : ''}>
                <span>${czE(key)}</span>
              </label>`).join('')}
            </div>
            ${czError('preferredContact')}
          </div>
          <div class="field">
            <label for="cz-notes">${czE('additional_notes')}</label>
            <textarea id="cz-notes" name="additionalNotes" rows="3" maxlength="600">${VESt(f.additionalNotes)}</textarea>
          </div>
        </section>

        <div class="cz-submit">
          ${state.customize.errors._form ? `<div class="cz-err cz-err-form">${VESt(state.customize.errors._form)}</div>` : ''}
          <button class="btn btn-gold btn-block cz-submit-btn" type="submit" id="cz-submit" ${f.submitting ? 'disabled' : ''}>
            ${f.submitting ? czE('submitting') : czE('submit')}
          </button>
          <p class="cz-submit-note">${czE('success_note')}</p>
        </div>
      </form>
    </div>`;
  }

  function czSuccessHTML() {
    const s = state.customize.success || {};
    const wa = (state.data.settings && state.data.settings.whatsapp) ? String(state.data.settings.whatsapp).replace(/\D/g, '') : '';
    return `<div class="container"><div class="cz-success">
      <div class="cz-success-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg></div>
      <h1>${czE('success_title')}</h1>
      <p class="cz-success-msg">${czE('success_msg')}</p>
      <div class="cz-success-card">
        <div class="cz-success-row"><span>${czE('request_id')}</span><b>${VESt(s.id || '')}</b></div>
        ${s.category ? `<div class="cz-success-row"><span>${czE('step1')}</span><span>${VESt(s.category)}</span></div>` : ''}
        ${s.car ? `<div class="cz-success-row"><span>${czE('step3')}</span><span>${VESt(s.car)}</span></div>` : ''}
      </div>
      <p class="cz-success-note">${czE('success_note')}</p>
      <div class="cz-success-actions">
        <a class="btn btn-gold" href="#/">${pt('back_home')}</a>
        <a class="btn btn-outline" href="#/collections">${pt('continue_shopping')}</a>
        ${wa ? `<a class="btn btn-ghost" href="https://wa.me/${VESt(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      </div>
    </div></div>`;
  }

  function czValidate(f) {
    const e = {};
    if (!f.category) e.category = L() === 'ar' ? 'يرجى اختيار الفئة.' : 'Please choose a category.';
    if (!f.photo) e.carImage = L() === 'ar' ? 'صورة السيارة مطلوبة.' : 'A photo of your car is required.';
    if (!f.carBrand.trim()) e.carBrand = L() === 'ar' ? 'ماركة السيارة مطلوبة.' : 'Car brand is required.';
    if (!f.carModel.trim()) e.carModel = L() === 'ar' ? 'موديل السيارة مطلوب.' : 'Car model is required.';
    if (!String(f.modelYear).trim()) e.modelYear = L() === 'ar' ? 'سنة الصنع مطلوبة.' : 'Model year is required.';
    else if (!/^\d{4}$/.test(String(f.modelYear).trim())) e.modelYear = L() === 'ar' ? 'أدخل سنة من 4 أرقام.' : 'Enter a 4-digit model year.';
    const req = String(f.request).trim();
    if (!req) e.customizationRequest = L() === 'ar' ? 'أخبرنا بما تريد أن نخصصه.' : 'Tell us what you would like us to customize.';
    else if (req.length < 10) e.customizationRequest = L() === 'ar' ? 'اشرح طلبك في 10 أحرف على الأقل.' : 'Please describe your request in at least 10 characters.';
    if (!f.fullName.trim()) e.fullName = L() === 'ar' ? 'الاسم بالكامل مطلوب.' : 'Full name is required.';
    if (!f.phone.trim()) e.phone = L() === 'ar' ? 'رقم الهاتف مطلوب.' : 'Phone number is required.';
    else if (!/^[\d\s+\-()]{6,20}$/.test(f.phone.trim())) e.phone = L() === 'ar' ? 'أدخل رقم هاتف صحيح.' : 'Enter a valid phone number.';
    if (f.whatsapp.trim() && !/^[\d\s+\-()]{6,20}$/.test(f.whatsapp.trim())) e.whatsapp = L() === 'ar' ? 'أدخل رقم واتساب صحيح.' : 'Enter a valid WhatsApp number.';
    if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) e.email = L() === 'ar' ? 'أدخل بريدًا إلكترونيًا صحيحًا.' : 'Enter a valid email address.';
    if (f.preferredContact === 'WhatsApp' && !f.whatsapp.trim()) e.whatsapp = L() === 'ar' ? 'أضف رقم واتساب لنتمكن من التواصل معك.' : 'Add your WhatsApp number so we can reach you there.';
    return e;
  }

  async function submitCustomize(ev) {
    ev.preventDefault();
    const f = state.customize;
    if (f.submitting) return;                     // double-tap guard (client side)
    const form = ev.target;
    const fd = new FormData(form);
    Object.assign(f, {
      carBrand: String(fd.get('carBrand') || ''),
      carModel: String(fd.get('carModel') || ''),
      modelYear: String(fd.get('modelYear') || ''),
      carDetails: String(fd.get('carDetails') || ''),
      request: String(fd.get('customizationRequest') || ''),
      fullName: String(fd.get('fullName') || ''),
      phone: String(fd.get('phone') || ''),
      whatsapp: String(fd.get('whatsapp') || ''),
      email: String(fd.get('email') || ''),
      preferredContact: String(fd.get('preferredContact') || 'Phone'),
      additionalNotes: String(fd.get('additionalNotes') || ''),
    });

    const errors = czValidate(f);
    if (Object.keys(errors).length) {
      f.errors = errors;
      route();
      const firstBad = document.querySelector('.cz-err');
      if (firstBad && firstBad.scrollIntoView) firstBad.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }

    if (!f.clientKey) f.clientKey = czNewClientKey();   // one key per form fill
    f.errors = {};
    f.submitting = true;
    czSyncSteps();
    const btn = $('#cz-submit');
    if (btn) { btn.disabled = true; btn.textContent = cz('submitting'); }

    const payload = {
      category: f.category,
      carImage: f.photo,
      carBrand: f.carBrand.trim(),
      carModel: f.carModel.trim(),
      modelYear: String(f.modelYear).trim(),
      carDetails: f.carDetails.trim(),
      customizationRequest: String(f.request).trim(),
      fullName: f.fullName.trim(),
      phone: f.phone.trim(),
      whatsapp: f.whatsapp.trim(),
      email: f.email.trim(),
      preferredContact: f.preferredContact,
      additionalNotes: f.additionalNotes.trim(),
      clientKey: f.clientKey,
      locale: L(),
    };

    try {
      const res = await fetch('/api/customize/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j && j.ok) {
        const cat = czCategories().find(c => c.id === f.category);
        state.customize = Object.assign({}, state.customize, {
          success: {
            id: j.requestId,
            category: cat ? czCatName(cat) : '',
            car: [f.carBrand.trim(), f.carModel.trim(), String(f.modelYear).trim()].filter(Boolean).join(' · '),
          },
          submitting: false,
          errors: {},
          clientKey: '',
        });
        // <-- ADD (tracking Lead / generate_lead). Fires only after the server
        // accepted the custom request; requestId is the server-returned id.
        if (window.vtrack) window.vtrack.lead(j.requestId);
        route();
        notify(cz('success_title'), 'gold');
        return;
      }
      f.submitting = false;
      f.errors = Object.assign({}, (j && j.errors) || {}, { _form: (j && j.error) || cz('err_form') });
    } catch (err) {
      f.submitting = false;
      f.errors = { _form: cz('err_network') };
    }
    route();
    const box = document.querySelector('.cz-err-form');
    if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function bindCustomize() {
    const zone = $('#cz-photo');
    const input = $('#cz-file');

    if (zone && input) {
      // One delegated handler: the block's inner HTML is swapped when a photo is
      // added / replaced / removed, and it must keep responding.
      zone.addEventListener('click', (ev) => {
        const action = ev.target.closest('[data-cz-action]');
        if (action) {
          const kind = action.getAttribute('data-cz-action');
          if (kind === 'remove') {
            state.customize.photo = '';
            state.customize.photoName = '';
            state.customize.photoSize = 0;
            czRenderPhoto(); czSyncSteps();
          } else {
            input.click();
          }
          return;
        }
        input.click();
      });
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (file) czHandleFile(file);
        input.value = '';                    // allow picking the same file again
      });
      ['dragenter', 'dragover'].forEach(evt => zone.addEventListener(evt, (ev) => { ev.preventDefault(); zone.classList.add('dragging'); }));
      ['dragleave', 'drop'].forEach(evt => zone.addEventListener(evt, (ev) => { ev.preventDefault(); zone.classList.remove('dragging'); }));
      zone.addEventListener('drop', (ev) => {
        const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (file) czHandleFile(file);
      });
    }

    $$('[data-cz-cat]').forEach(el => el.addEventListener('click', () => {
      const id = el.getAttribute('data-cz-cat');
      state.customize.category = id;
      delete state.customize.errors.category;
      $$('[data-cz-cat]').forEach(x => x.classList.toggle('selected', x === el));
      czSyncSteps();
    }));

    const form = $('#cz-form');
    if (form) form.addEventListener('submit', submitCustomize);
  }

  // ============================================================== BINDINGS
  function bindPage() {
    // reveal (progressive fade-in that never leaves content hidden)
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.06 });
      $$('.reveal', main()).forEach(el => io.observe(el));
      // safety net: any element still hidden after a moment reveals itself
      setTimeout(() => { $$('.reveal', main()).forEach(el => el.classList.add('in')); }, 900);
    } else {
      $$('.reveal', main()).forEach(el => el.classList.add('in'));
    }

    // nano ceramic coating toggle (Key Holder / Key Case product pages only)
    const coatingToggle = $('#nano-coating');
    if (coatingToggle) {
      coatingToggle.addEventListener('change', () => {
        const p = productBySlug(currentSlug());
        if (p) state.productCoating[p.id] = coatingToggle.checked;
        const box = coatingToggle.closest('.coating-option');
        if (box) box.classList.toggle('on', coatingToggle.checked);
      });
    }

    // gallery — thumbnails + swipe
    // The main image is switched from the product's OWN image list (looked up
    // by slug — `product()` takes an id, which is why the thumbnails used to
    // throw and never change the picture). On touch screens the main image can
    // also be swiped: left / right moves to the next / previous image (mirrored
    // in RTL), the matching thumbnail becomes active and is scrolled into view.
    // Vertical page scrolling over the image is untouched.
    const galleryProduct = productBySlug(currentSlug());
    const galleryImages = galleryProduct ? (galleryProduct.images || []).filter((u) => typeof u === 'string' && u.trim()) : [];
    const galleryThumbs = $$('[data-thumb]');
    let galleryIndex = Math.max(0, galleryThumbs.findIndex((t) => t.classList.contains('active')));
    function showGalleryImage(i) {
      if (!galleryImages.length) return;
      const n = galleryImages.length;
      const idx = ((i % n) + n) % n;
      galleryIndex = idx;
      const main = $('#gallery-main');
      if (main) {
        main.setAttribute('data-fallback', artwork(galleryProduct));
        main.src = galleryImages[idx];
      }
      galleryThumbs.forEach((x) => {
        const active = Number(x.getAttribute('data-thumb')) === idx;
        x.classList.toggle('active', active);
        if (active && typeof x.scrollIntoView === 'function') {
          try { x.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); } catch (e) { /* older engines */ }
        }
      });
    }
    galleryThumbs.forEach((t) => t.addEventListener('click', () => showGalleryImage(Number(t.getAttribute('data-thumb')) || 0)));

    const galleryMain = $('.gallery .main');
    if (galleryMain && galleryImages.length > 1) {
      const SWIPE_MIN = 40;      // px of horizontal travel that counts as a swipe
      let sx = 0, sy = 0, tracking = false;
      galleryMain.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) { tracking = false; return; }
        sx = e.touches[0].clientX; sy = e.touches[0].clientY; tracking = true;
      }, { passive: true });
      galleryMain.addEventListener('touchend', (e) => {
        if (!tracking) return;
        tracking = false;
        const t = e.changedTouches && e.changedTouches[0];
        if (!t) return;
        const dx = t.clientX - sx;
        const dy = t.clientY - sy;
        if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) <= Math.abs(dy)) return;   // a tap or a vertical scroll
        const rtl = (document.documentElement.getAttribute('dir') || '').toLowerCase() === 'rtl';
        const forward = rtl ? dx > 0 : dx < 0;                                   // swipe towards the "next" side
        showGalleryImage(galleryIndex + (forward ? 1 : -1));
      }, { passive: true });
      galleryMain.addEventListener('touchcancel', () => { tracking = false; }, { passive: true });
    }

    // shape select
    $$('[data-shape]').forEach(b => b.addEventListener('click', () => {
      const slug = currentSlug(); const p = productBySlug(slug);
      if (!p) return;
      state.productShape[p.id] = b.getAttribute('data-shape');
      // re-render pdp to update price/inv/button
      route();
    }));

    // color select (admin-managed variants of THIS product)
    $$('[data-color]').forEach(b => b.addEventListener('click', () => {
      const slug = currentSlug(); const p = productBySlug(slug);
      if (!p) return;
      state.productColor[p.id] = b.getAttribute('data-color');
      route();
    }));

    // qty
    $('#qty-inc') && $('#qty-inc').addEventListener('click', () => { state.productQty = Math.min(99, state.productQty + 1); $('#qty').value = state.productQty; });
    $('#qty-dec') && $('#qty-dec').addEventListener('click', () => { state.productQty = Math.max(1, state.productQty - 1); $('#qty').value = state.productQty; });

    // add to cart (product page)
    $('#addbtn') && $('#addbtn').addEventListener('click', () => {
      const p = productBySlug(currentSlug()); if (!p) return;
      const shape = state.productShape[p.id];
      if (!shape) { notify(pt('select_key_shape')); return; }
      // the Nano Ceramic Coating opt-in travels with THIS cart line
      const coating = coatingEligible(p) && !!state.productCoating[p.id];
      const pcolors = activeColorsOf(p);
      if (pcolors.length) {
        const color = pcolors.find(c => c.id === state.productColor[p.id]);
        if (!color) { notify(pt('color_required')); return; }
        addToCart(p.id, shape, state.productQty, { color, coating, button: $('#addbtn') });
        return;
      }
      addToCart(p.id, shape, state.productQty, { coating, button: $('#addbtn') });
    });

    // preorder
    $('#preorder-btn') && $('#preorder-btn').addEventListener('click', () => {
      const p = productBySlug(currentSlug()); if (!p) return;
      openPreorderModal(p);
    });

    // add set
    $('#addset') && $('#addset').addEventListener('click', () => {
      const base = product($('#addset').getAttribute('data-base')); if (!base) return;
      const set = brandSetItems(base.brandSlug);
      const combo = [
        { label: pt('three_piece'), all: true },
        { label: pt('key_case_only'), only: 'keycase' },
        { label: pt('key_case_medal'), cats: ['keycase', 'medal'] },
        { label: pt('key_case_holder'), cats: ['keycase', 'keyholder'] }
      ][state.productOption];
      const items = itemCombo(base, combo);
      let added = false;
      items.forEach(it => {
        if (!it) return;
        const shape = (it.keyShapes || []).find(s => s.available);
        if (cartHasProduct(it.id)) return;
        // one-tap set: use the product's FIRST enabled color variant as the
        // default (customers can always change it from the product page)
        const success = addToCart(it.id, shape ? shape.shape : '', 1, { openCart: false, color: activeColorsOf(it)[0] || null });
        added = success || added;
      });
      if (!added) { notify(pt('empty_cart')); return; }
      confirmAdded($('#addset')); openCart();
    });

    // option choices on pdp
    $$('[data-option]').forEach(b => b.addEventListener('click', () => {
      state.productOption = parseInt(b.getAttribute('data-option'));
      $$('[data-option]').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      const lbl = $('#addset-label');
      if (lbl) lbl.textContent = state.productOption === 0 ? pt('add_3_piece_set') : pt('add_to_cart');
    }));

    // tabs
    const tabContent = {
      desc: (p) => `<p>${VEL.esc(fld(p, 'description'))}</p>`,
      material: (p) => `<p><b>${pt('material')}:</b> ${VEL.esc(fld(p, 'material'))}</p><ul><li>${VEL.esc(fld(p, 'material'))}</li><li>${pt('premium_quality')}</li></ul>`,
      compat: (p) => {
        if (p.vehicles && p.vehicles.length) {
          const byBr = {};
          p.vehicles.forEach(v => { const br = brand(v.brand); if (!br) return; const gp = byBr[v.brand] || (byBr[v.brand] = { br, m: {} }); const mm = gp.m[v.model] || (gp.m[v.model] = new Set()); if (v.year != null) mm.add(v.year); });
          return Object.values(byBr).map(g => `<p><b>${VEL.esc(brandName(g.br))}</b><ul style="margin:6px 0 0 18px">${Object.keys(g.m).map(mEn => { const rec = (g.br.models || []).find(x => x.en === mEn); const nm = rec ? modelName(rec) : mEn; return `<li>${VEL.esc(nm)} — ${[...g.m[mEn]].sort((a,b)=>a-b).join(' · ')}</li>`; }).join('')}</ul></p>`).join('');
        }
        return `<p>${VEL.esc(brandName(brandOfAsset(p)))} ${(p.models || []).join(', ')} · ${(p.years || []).join(' / ')}</p>`;
      },
      ship: (p) => `<p>${VEL.esc(fld(state.data.settings, 'deliveryNote'))}</p><p>${VEL.esc(fld(state.data.settings.returnPolicy, 'note'))}</p><p>${VEL.esc(fld(state.data.settings, 'warranty'))}</p>`
    };
    $$('.tab').forEach(tb => tb.addEventListener('click', () => {
      $$('.tab').forEach(x => x.classList.remove('active'));
      tb.classList.add('active');
      const p = productBySlug(currentSlug());
      $('#tab-body').innerHTML = tabContent[tb.getAttribute('data-tab')](p);
    }));

    // brand strip horizontal scroll — single row, swipe + arrow buttons
    const strip = $('#brand-strip');
    if (strip) {
      const step = () => 240;
      $('#brand-next') && $('#brand-next').addEventListener('click', () => strip.scrollBy({ left: step(), behavior: 'smooth' }));
      $('#brand-prev') && $('#brand-prev').addEventListener('click', () => strip.scrollBy({ left: -step(), behavior: 'smooth' }));
      // mouse drag-to-scroll (touch uses native overflow scrolling)
      let down = false, startX = 0, startLeft = 0;
      strip.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') { down = true; startX = e.clientX; startLeft = strip.scrollLeft; } });
      window.addEventListener('pointermove', (e) => { if (down) { strip.scrollLeft = startLeft - (e.clientX - startX); } });
      window.addEventListener('pointerup', () => { down = false; });
      // hide prev arrow at the left edge
      const sync = () => {
        const canPrev = strip.scrollLeft > 10;
        const canNext = strip.scrollLeft < (strip.scrollWidth - strip.clientWidth - 10);
        $('#brand-prev') && $('#brand-prev').classList.toggle('is-hidden', !canPrev);
        $('#brand-next') && $('#brand-next').classList.toggle('is-hidden', !canNext);
      };
      strip.addEventListener('scroll', sync, { passive: true });
      sync();
    }

    // Category page filter — brand pills, model dropdown, year dropdown
    function rebuildCatUrl() {
      const base = location.hash.split('?')[0];
      const params = new URLSearchParams();
      const ab = document.querySelector('.cf-brand-pill.active');
      const brand = ab ? ab.getAttribute('data-cfbrand') : '';
      const modelEl = $('#cf-model');
      const yearEl = $('#cf-year');
      if (brand) params.set('brand', brand);
      if (modelEl && modelEl.value) params.set('model', modelEl.value);
      if (yearEl && yearEl.value) params.set('year', yearEl.value);
      const qs = params.toString();
      location.hash = base + (qs ? '?' + qs : '');
    }
    $$('.cf-brand-pill').forEach(pill => pill.addEventListener('click', () => {
      $$('.cf-brand-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      // When brand changes, reset model and year
      const modelEl = $('#cf-model');
      const yearEl = $('#cf-year');
      if (modelEl) { modelEl.value = ''; }
      if (yearEl) { yearEl.value = ''; }
      rebuildCatUrl();
    }));
    const cfModel = $('#cf-model');
    if (cfModel) cfModel.addEventListener('change', () => {
      const yearEl = $('#cf-year');
      if (yearEl) yearEl.value = '';
      rebuildCatUrl();
    });
    const cfYear = $('#cf-year');
    if (cfYear) cfYear.addEventListener('change', rebuildCatUrl);
    const cfClear = $('#cf-clear') || $('#cf-clear-empty');
    if (cfClear) cfClear.addEventListener('click', () => {
      location.hash = location.hash.split('?')[0];
    });

    // fitment wizard
    bindFitment();

    // wishlist
    $$('[data-wish]', main()).forEach(b => b.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      b.classList.toggle('active');
      notify(b.classList.contains('active') ? '♥ ' + pt('add_to_cart') : '✓');
    }));

    // cart drawer actions — delegated on the drawer so dynamically-rendered
    // items (qty, remove, cross-sell "add to set") always respond.
    $$('[data-add]', main()).forEach(b => b.addEventListener('click', (e) => { e.preventDefault(); const p = product(b.getAttribute('data-add')); if (p) openProductQuickAdd(p, b); }));
    const drawer = $('#cart-drawer');
    if (drawer && !drawer.dataset.dlgBound) {
      drawer.dataset.dlgBound = '1';
      drawer.addEventListener('click', (e) => {
        const q = e.target.closest('[data-qtyd]');
        if (q) { const [pid, sh, cid, coat] = q.getAttribute('data-qtyd').split('|'); const coated = coat === '1'; const item = state.cart.find(i => sameLine(i, pid, sh, cid || '', coated)); if (item) setQty(pid, sh, cid, coated, item.qty + parseInt(q.getAttribute('data-qtyv') || '1')); return; }
        const rm = e.target.closest('[data-remove]');
        if (rm) { const [pid, sh, cid, coat] = rm.getAttribute('data-remove').split('|'); removeCartItem(pid, sh, cid, coat === '1'); notify(L() === 'ar' ? 'تمت الإزالة' : 'Item removed'); return; }
        const ab = e.target.closest('[data-addbundle]');
        if (ab) { const p = product(ab.getAttribute('data-addbundle')); if (!p) return; const shape = (p.keyShapes||[]).find(s=>s.available); addToCart(p.id, shape?shape.shape:'', 1, { color: activeColorsOf(p)[0] || null, button: ab }); return; }
      });
    }

    // customize (five-step bespoke request)
    if ($('#cz-form')) bindCustomize();

    // checkout form
    const form = $('#checkout-form');
    if (form) {
      form.addEventListener('submit', submitCheckout);
      bindDiscount();
      const radioInsta = form.querySelector('input[name="paymentMethod"][value="InstaPay"]');
      // Clicking the InstaPay title or the transfer link selects InstaPay and
      // tells the block below to appear (the same path the radio itself uses).
      function selectInstapay() {
        if (!radioInsta || radioInsta.checked) return;
        radioInsta.checked = true;
        radioInsta.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const titleLink = $('#instapay-title-link');
      const ctaLink = $('#instapay-link-btn');
      if (titleLink) titleLink.addEventListener('click', selectInstapay);
      if (ctaLink) ctaLink.addEventListener('click', selectInstapay);
      bindInstapayProof(form);
      bindCheckoutValidation(form);
    }

    // clear fitment
    $('#clear-fitment') && $('#clear-fitment').addEventListener('click', () => { state.fitment = null; localStorage.removeItem(FIT_KEY); route(); });
  }

  function currentSlug() { const parts = (location.hash||'').slice(1).split('?')[0].split('/').filter(Boolean); return parts[1] || ''; }
  function productBySlug(slug) { return state.data.products.find(p => p.slug === slug); }

  // deepest step already completed — used to clamp forward navigation
  function fitDeep() {
    const f = state.fitment || {};
    let d = 1;
    if (f.brand) d = 2;
    if (f.brand && f.model) d = 3;
    if (f.brand && f.model && f.year) d = 4;
    return d;
  }

  function saveFit() {
    if (state.fitment && state.fitment.brand) localStorage.setItem(FIT_KEY, JSON.stringify(state.fitment));
    else localStorage.removeItem(FIT_KEY);
  }

  function bindFitment() {
    const m = main();

    // step selector: clicking a completed / reachable step jumps to it (back nav)
    $$('[data-fitstep]', m).forEach(b => b.addEventListener('click', () => {
      const want = Number(b.getAttribute('data-fitstep'));
      const deep = fitDeep();          // how far the user may already have gone
      const allowed = Math.min(want, Math.max(deep, 1));
      state.fitStep = allowed;
      // clear any fields belonging to steps beyond `allowed`
      const f = Object.assign({}, state.fitment || {});
      if (allowed <= 1) { f.brand = null; f.model = null; f.year = null; f.shape = null; }
      if (allowed <= 2) { f.model = null; f.year = null; f.shape = null; }
      if (allowed <= 3) { f.year = null; f.shape = null; }
      if (allowed <= 4 && want <= 3) { f.shape = null; }
      if (want >= allowed) { } // no-op
      state.fitment = (f.brand || f.model || f.year || f.shape) ? f : null;
      saveFit();
      route();
    }));

    // 1) brand
    $$('[data-fitbrand]', m).forEach(b => b.addEventListener('click', () => {
      state.fitment = Object.assign({}, state.fitment || {}, { brand: b.getAttribute('data-fitbrand'), model: null, year: null, shape: null });
      state.fitStep = 2; saveFit(); route();
    }));
    // 2) model
    $$('[data-fitmodel]', m).forEach(b => b.addEventListener('click', () => {
      state.fitment = Object.assign({}, state.fitment || {}, { model: b.getAttribute('data-fitmodel'), year: null, shape: null });
      state.fitStep = 3; saveFit(); route();
    }));
    // 3) year
    $$('[data-fityear]', m).forEach(b => b.addEventListener('click', () => {
      state.fitment = Object.assign({}, state.fitment || {}, { year: Number(b.getAttribute('data-fityear')), shape: null });
      state.fitStep = 4; saveFit(); route();
    }));
    // 4) shape (only selectable/unavailable-safe — unavailable ones are disabled)
    $$('[data-fit-shape]', m).forEach(b => b.addEventListener('click', () => {
      const shape = b.getAttribute('data-fit-shape');
      state.fitment = Object.assign({}, state.fitment || {}, { shape });
      state.fitStep = 4; saveFit(); route();
    }));

    // change vehicle → return to brand step
    $('#fit-change') && $('#fit-change').addEventListener('click', () => {
      state.fitment = null; state.fitStep = 1; localStorage.removeItem(FIT_KEY); route();
    });
    // clear
    $('#clear-fitment') && $('#clear-fitment').addEventListener('click', () => {
      state.fitment = null; state.fitStep = 1; localStorage.removeItem(FIT_KEY); route();
    });

    // add-to-cart from fitment results — shape already known
    $$('[data-addfit]', m).forEach(b => b.addEventListener('click', (e) => {
      e.preventDefault();
      const p = product(b.getAttribute('data-addfit'));
      const f = state.fitment || {};
      const shape = p ? (p.keyShapes || []).find(s => s.shape === f.shape && s.available) : null;
      if (!p) return;
      // products with color variants always go through the picker so the
      // customer chooses a color before the item lands in the cart
      if (shape && !activeColorsOf(p).length) { addToCart(p.id, shape.shape, 1, { button: b }); }
      else openProductQuickAdd(p, b);
    }));
  }

  // ============================================================ QUICK ADD
  // Strict two-step flow, exactly as labelled in the modal:
  //
  //   1. SELECT YOUR KEY SHAPE  →  2. SELECT YOUR COLOR  →  ADD TO CART
  //
  // The customer MUST pick a key shape first; only then are that product's
  // colors revealed. The color list is never invented here — it is the
  // product's own admin-configured set (Admin → Products → Colors): enabled
  // colors only, in the admin's order, rendered as ROUND swatches from the
  // stored HEX values. Products without configured colors keep the existing
  // fallback (shape → add) and never render a color step.
  //
  // The Add button stays tappable on purpose (aria-disabled + .is-locked):
  // tapping it before both choices are made performs NO add and surfaces the
  // existing localized validation message (pt('select_key_shape') /
  // pt('color_required')), which is the same behaviour the product page uses.
  function openProductQuickAdd(p, sourceButton) {
    // Catalogue-aware: hidden shapes never reach Quick Add (same rule as the
    // product page and the server-side order check).
    const avail = productShapes(p).filter(s => s.available);
    if (!avail.length) { notify(pt('out_of_stock')); return; }
    // only one quick-add modal may exist at a time (duplicate element ids would
    // otherwise break lookups if a customer re-opens it quickly)
    const open = document.querySelector('.modal-overlay.qa-overlay');
    if (open) open.remove();
    const pcolors = activeColorsOf(p);
    const hasColors = pcolors.length > 0;

    const stepBar = `<ol class="qa-steps">
      <li class="qa-step is-active" data-qastep="1"><span class="qa-step-n">1</span><span class="qa-step-t">${pt('select_key_shape')}</span></li>
      ${hasColors ? `<li class="qa-step" data-qastep="2"><span class="qa-step-n">2</span><span class="qa-step-t">${pt('select_color')}</span></li>` : ''}
    </ol>`;

    const shapeBlock = `<section class="qa-block" data-qablock="shape">
      <div class="label qa-label">${pt('select_key_shape')} <span class="sel qa-shape-sel" id="qa-shape-sel"></span></div>
      <div class="shape-options qa-shapes">${avail.map(sh => `<button type="button" class="shape-opt selectable" data-qa="${sh.shape}">${shapeVisual(sh.shape, { color: '#2b2b2b', w: 52, h: 80 })}<div class="lbl">${VEL.esc(shapeLabel(sh.shape))}</div></button>`).join('')}</div>
    </section>`;

    // The color step is revealed only after a shape has been chosen — the
    // colors always belong to THIS product and come straight from its data.
    const colorBlock = hasColors ? `<section class="qa-block is-locked" data-qablock="color">
      <div class="label qa-label">${pt('select_color')} <span class="sel qa-color-sel" id="qa-color-sel"></span></div>
      <div class="color-options qa-colors">${pcolors.map(c => `<button type="button" class="color-opt" data-qac="${VEL.esc(c.id)}" title="${VEL.esc(colorLabel(c))}" aria-label="${VEL.esc(colorLabel(c))}"><span class="color-swatch" style="background:${VEL.esc(c.hex)}"></span><div class="lbl">${VEL.esc(colorLabel(c))}</div></button>`).join('')}</div>
    </section>` : '';

    // Nano Ceramic Coating — an OPTIONAL extra (never a required step, so the
    // two-step shape → color contract above is untouched). Offered only for
    // Key Holders and Key Cases; medals and any other category never see it.
    // The flat +EGP 100 is always visible next to the label.
    const canCoat = coatingEligible(p);
    const coatingBlock = canCoat ? `<section class="qa-block qa-coating" data-qablock="coating">
      <div class="qa-coat-head"><span class="qa-coat-optional">${VEL.esc(ccopy('optional'))}</span></div>
      <label class="coating-toggle">
        <input type="checkbox" id="qa-coating">
        <span class="coating-check"></span>
        <span class="coating-label">
          ${COATING_SVG}
          <span class="coating-name">${VEL.esc(ccopy('label'))}</span>
          <span class="coating-price">+ ${VEL.money(COATING_FEE)}</span>
        </span>
      </label>
      <p class="coating-desc">${VEL.esc(ccopy('desc'))}</p>
    </section>` : '';

    const modal = document.createElement('div');
    modal.className = 'modal-overlay qa-overlay';
    modal.innerHTML = `<div class="modal qa-modal" role="dialog" aria-modal="true" aria-label="${VEL.esc(prodName(p))}">
      <button type="button" class="qa-close" id="qa-close" aria-label="${VEL.esc(L() === 'ar' ? 'إغلاق' : 'Close')}">×</button>
      <h3 class="qa-title">${VEL.esc(prodName(p))}</h3>
      <div class="qa-price">${VEL.money(p.price)}</div>
      ${stepBar}
      ${shapeBlock}
      ${colorBlock}
      ${coatingBlock}
      <div class="qa-error hidden" id="qa-error" role="alert"></div>
      <button type="button" class="btn btn-gold btn-block qa-add is-locked" id="qa-add" aria-disabled="true">${pt('add_to_cart')}</button>
    </div>`;
    document.body.appendChild(modal);
    const $m = (s) => modal.querySelector(s);
    const addBtn = $m('.qa-add');
    const errBox = $m('.qa-error');
    const colorStep = $m('[data-qablock="color"]');
    let chosen = '';
    let chosenColor = '';

    const isReady = () => !!chosen && (!hasColors || !!chosenColor);

    function showError(msg) {
      if (!errBox) return;
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
      clearTimeout(showError._t);
      showError._t = setTimeout(() => errBox.classList.add('hidden'), 3200);
    }

    // Locked ≠ disabled: the button must stay tappable so the localized
    // validation message can be shown when a choice is still missing.
    const syncAdd = () => {
      const ready = isReady();
      addBtn.classList.toggle('is-locked', !ready);
      addBtn.setAttribute('aria-disabled', ready ? 'false' : 'true');
    };

    modal.querySelectorAll('[data-qa]').forEach(b => b.addEventListener('click', () => {
      modal.querySelectorAll('[data-qa]').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      chosen = b.getAttribute('data-qa');
      $m('.qa-shape-sel').textContent = '— ' + shapeLabel(chosen);
      $m('[data-qastep="1"]').classList.add('is-done');
      // reveal step 2 (colors of THIS product) now that a shape is chosen
      if (colorStep) {
        colorStep.classList.remove('is-locked');
        $m('[data-qastep="2"]').classList.add('is-active');
        setTimeout(() => { try { colorStep.scrollIntoView({ block: 'nearest' }); } catch (e) { /* jsdom / old browsers */ } }, 30);
      }
      if (errBox) errBox.classList.add('hidden');
      syncAdd();
    }));

    modal.querySelectorAll('[data-qac]').forEach(b => b.addEventListener('click', () => {
      modal.querySelectorAll('[data-qac]').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      chosenColor = b.getAttribute('data-qac');
      const c = pcolors.find(x => x.id === chosenColor);
      $m('.qa-color-sel').textContent = c ? '— ' + colorLabel(c) : '';
      $m('[data-qastep="2"]').classList.add('is-done');
      errBox && errBox.classList.add('hidden');
      syncAdd();
    }));

    addBtn.addEventListener('click', () => {
      // never add without both choices — show the existing localized message
      if (!chosen) { showError(pt('select_key_shape')); notify(pt('select_key_shape')); return; }
      const color = pcolors.find(c => c.id === chosenColor) || null;
      if (hasColors && !color) {
        showError(pt('color_required'));
        notify(pt('color_required'));
        if (colorStep) colorStep.classList.add('needs-attention');
        return;
      }
      // shape, color AND the coating opt-in travel with the cart item
      // (and on through checkout into the order)
      const coatBox = $m('#qa-coating');
      if (!addToCart(p.id, chosen, 1, { color, coating: canCoat && !!coatBox && coatBox.checked, button: addBtn })) return;
      confirmAdded(sourceButton);
      modal.remove();
    });

    $m('.qa-close').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape' && document.body.contains(modal)) { modal.remove(); }
      if (!document.body.contains(modal)) document.removeEventListener('keydown', onEsc);
    });
  }

  function openPreorderModal(p) {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.innerHTML = `<div class="modal">
      <h3 style="margin:0 0 6px">${pt('reserve')}</h3>
      <p style="color:var(--muted);font-size:13px;margin:0 0 16px">${VEL.esc(prodName(p))} — ${pt('preorder_note')}</p>
      <form id="preorder-form">
        <div class="field"><label>${pt('full_name')} *</label><input name="fullName" required maxlength="60"></div>
        <div class="field"><label>${pt('phone')} *</label><input name="phone" required maxlength="20"></div>
        <div class="field"><label>${pt('city')}</label><input name="city" maxlength="40"></div>
        <div class="field"><label>${pt('full_address')}</label><textarea name="address" rows="2" maxlength="200"></textarea></div>
        <button class="btn btn-gold btn-block" type="submit">${pt('place_order')}</button>
      </form>
    </div>`;
    document.body.appendChild(modal);
    // Single-flight submission: the button is disabled before the request
    // leaves and `inFlight` refuses any further submit until a failure
    // restores it, so a double tap can never create two pre-orders (or two
    // Purchase events).
    let inFlight = false;
    modal.querySelector('#preorder-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (inFlight) return;
      inFlight = true;
      const form = e.target;
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      const f = new FormData(form);
      fetch('/api/preorders', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ productId: p.id, keyShape: state.productShape[p.id]||'', customer: { fullName: f.get('fullName'), phone: f.get('phone'), city: f.get('city'), address: f.get('address') } }) })
        .then(r => r.json())
        .then(res => {
          // Tracking Purchase / purchase — same event as the regular order flow,
          // fired ONLY after the server accepted the pre-order. eventID = the
          // server-generated pre-order id and value = the server-computed total
          // (res.total), never a client-side estimate. The form opens from the
          // product page and submits one unit of that product (qty = 1).
          if (res && res.ok) {
            modal.remove();
            if (window.vtrack) window.vtrack.purchase(res.orderId, [p.id], res.total, 1);
            notify(pt('order_confirmed'), 'gold');
          } else {
            // Any non-success response: keep the existing message and hand
            // the button back so the customer can retry.
            inFlight = false;
            if (btn) btn.disabled = false;
            if (res && res.error) notify(res.error);
          }
        })
        .catch(() => {
          // Network failure or a non-JSON body — Purchase must not fire;
          // restore the button so the customer can try again.
          inFlight = false;
          if (btn) btn.disabled = false;
        });
    });
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
  }

  function setInstapayProofError(message) {
    const error = $('#instapay-proof-error');
    if (error) error.textContent = message || '';
    const input = $('#instapay-proof-input');
    if (input) input.setCustomValidity(message || '');
    const box = $('#instapay-proof-box');
    if (box) box.classList.toggle('has-error', !!message);
  }

  function proofFileAllowed(file) {
    if (!file || file.size <= 0) return false;
    const type = String(file.type || '').toLowerCase();
    if (/^image\/(jpeg|jpg|png|webp|heic|heif|avif)$/i.test(type)) return true;
    // Some mobile browsers/camera roll providers leave HEIC MIME blank.
    return /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.name || '');
  }

  function clearInstapayProof({ keepError } = {}) {
    const input = $('#instapay-proof-input');
    if (input) input.value = '';
    const name = $('#instapay-proof-name');
    if (name) name.textContent = '';
    const preview = $('#instapay-proof-preview');
    const imgEl = $('#instapay-proof-preview-img');
    if (imgEl) {
      if (imgEl.dataset.objectUrl) URL.revokeObjectURL(imgEl.dataset.objectUrl);
      imgEl.removeAttribute('src');
      delete imgEl.dataset.objectUrl;
    }
    if (preview) preview.hidden = true;
    const remove = $('#instapay-proof-remove');
    if (remove) remove.hidden = true;
    if (!keepError) setInstapayProofError('');
  }

  function showInstapayProofPreview(file) {
    const name = $('#instapay-proof-name');
    if (name) name.textContent = file ? pt('instapay_proof_selected', { name: file.name }) : '';
    const preview = $('#instapay-proof-preview');
    const imgEl = $('#instapay-proof-preview-img');
    if (imgEl && file) {
      if (imgEl.dataset.objectUrl) URL.revokeObjectURL(imgEl.dataset.objectUrl);
      const url = URL.createObjectURL(file);
      imgEl.src = url;
      imgEl.dataset.objectUrl = url;
      if (preview) preview.hidden = false;
    }
    const remove = $('#instapay-proof-remove');
    if (remove) remove.hidden = !file;
  }

  // The InstaPay block (exact amount, transfer link, instructions and the
  // payment-screenshot upload) belongs to InstaPay only: it is shown the
  // moment the InstaPay radio is selected and hidden again — completely —
  // as soon as Cash on Delivery is selected. Nothing reloads; the radios'
  // change events drive this, so switching back and forth is instant.
  function syncInstapayProofUI(form) {
    const radio = form && form.querySelector('input[name="paymentMethod"][value="InstaPay"]');
    const input = $('#instapay-proof-input');
    const box = $('#instapay-proof-box');
    const cta = $('#instapay-cta-box');
    const active = !!(radio && radio.checked);
    if (cta) cta.hidden = !active;
    if (box) box.classList.toggle('is-active', active);
    if (input) input.required = active;
    if (!active) setInstapayProofError('');
    return active;
  }

  function bindInstapayProof(form) {
    const input = $('#instapay-proof-input');
    const radios = $$('input[name="paymentMethod"]', form);
    radios.forEach((radio) => radio.addEventListener('change', () => {
      syncInstapayProofUI(form);
      // Keep the transfer-link action untouched; the proof picker remains a
      // deliberate second tap on mobile rather than opening unexpectedly.
    }));
    const picker = $('#instapay-proof-picker');
    if (picker) picker.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const radio = form.querySelector('input[name="paymentMethod"][value="InstaPay"]');
      if (radio && !radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (input) input.click();
    });
    const remove = $('#instapay-proof-remove');
    if (remove) remove.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearInstapayProof();
      if (syncInstapayProofUI(form)) setInstapayProofError(pt('instapay_proof_missing'));
    });
    if (input) input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) { clearInstapayProof({ keepError: true }); setInstapayProofError(pt('instapay_proof_missing')); return; }
      if (!proofFileAllowed(file)) {
        clearInstapayProof({ keepError: true });
        setInstapayProofError(pt('instapay_proof_invalid'));
        return;
      }
      if (file.size > 6 * 1024 * 1024) {
        clearInstapayProof({ keepError: true });
        setInstapayProofError(pt('instapay_proof_too_large'));
        return;
      }
      showInstapayProofPreview(file);
      setInstapayProofError('');
    });
    syncInstapayProofUI(form);
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(pt('instapay_proof_read_error')));
      reader.readAsDataURL(file);
    });
  }

  // ------------------------------------------------------- checkout validation
  // The customer fields an order cannot be created without. This is exactly
  // what the form markup marks with `required` and what POST /api/orders
  // refuses to accept when missing — `area` and `notes` stay optional.
  const CHECKOUT_REQUIRED = ['fullName', 'phone', 'city', 'address'];

  // Returns the message for a required field, or '' when the value is fine.
  // The phone rule mirrors the input's own pattern attribute.
  function checkoutFieldMessage(name, value) {
    const ar = L() === 'ar';
    const v = String(value == null ? '' : value).trim();
    if (!v) {
      if (name === 'fullName') return ar ? 'الاسم بالكامل مطلوب.' : 'Full name is required.';
      if (name === 'phone') return ar ? 'رقم الهاتف مطلوب.' : 'Phone number is required.';
      if (name === 'city') return ar ? 'المدينة مطلوبة.' : 'City is required.';
      if (name === 'address') return ar ? 'العنوان بالكامل مطلوب.' : 'Full address is required.';
      return ar ? 'هذا الحقل مطلوب.' : 'This field is required.';
    }
    if (name === 'phone' && !/^[\d\s+\-()]{6,20}$/.test(v)) {
      return ar ? 'أدخل رقم هاتف صحيح.' : 'Enter a valid phone number.';
    }
    return '';
  }

  // Paints (or clears) the red error state of one field: the wrapper goes red
  // and the message sits under the input until the value is valid again.
  function setCheckoutFieldError(name, message) {
    const form = $('#checkout-form');
    const control = form && form.querySelector(`[name="${name}"]`);
    if (!control) return;
    const field = control.closest('.field');
    if (field) field.classList.toggle('has-error', !!message);
    control.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (!field) return;
    let box = field.querySelector('.field-error');
    if (!box && message) {
      box = document.createElement('div');
      box.className = 'field-error';
      box.setAttribute('role', 'alert');
      field.appendChild(box);
    }
    if (box) box.textContent = message || '';
  }

  // Validates every required field. Marks each offending one, brings the first
  // one into view and returns false so the order is never created. A field
  // that is filled in correctly is never touched.
  function validateCheckoutFields(form) {
    let firstBad = null;
    CHECKOUT_REQUIRED.forEach((name) => {
      const control = form.querySelector(`[name="${name}"]`);
      if (!control) return;
      const message = checkoutFieldMessage(name, control.value);
      setCheckoutFieldError(name, message);
      if (message && !firstBad) firstBad = control;
    });
    if (firstBad) {
      const field = firstBad.closest('.field');
      if (field && field.scrollIntoView) field.scrollIntoView({ block: 'center', behavior: 'smooth' });
      try { firstBad.focus({ preventScroll: true }); } catch (e) { firstBad.focus(); }
      return false;
    }
    return true;
  }

  // Re-checks a field the moment the customer edits it, so the red state
  // disappears by itself once the value is valid — and never appears on a
  // field the customer has not submitted yet.
  function bindCheckoutValidation(form) {
    CHECKOUT_REQUIRED.forEach((name) => {
      const control = form.querySelector(`[name="${name}"]`);
      if (!control) return;
      const revalidate = () => {
        const field = control.closest('.field');
        if (!field || !field.classList.contains('has-error')) return;
        setCheckoutFieldError(name, checkoutFieldMessage(name, control.value));
      };
      control.addEventListener('input', revalidate);
      control.addEventListener('change', revalidate);
      control.addEventListener('blur', revalidate);
    });
  }

  async function submitCheckout(e) {
    e.preventDefault();
    const form = e.target;

    // Required customer information is checked before anything is sent: an
    // incomplete form never reaches POST /api/orders (the server keeps its own
    // check as the final authority).
    if (!validateCheckoutFields(form)) return;

    const f = new FormData(form);
    const customer = { fullName: f.get('fullName'), phone: f.get('phone'), city: f.get('city'), area: f.get('area'), address: f.get('address'), notes: f.get('notes') };
    const payment = f.get('paymentMethod') || 'Cash on Delivery';

    // A color is mandatory for every product that has color variants. A stale
    // cart item from before the color system existed gets the customer sent to
    // the product page to choose one — the server enforces the same rule.
    for (const i of state.cart) {
      const prod = product(i.productId);
      if (prod && activeColorsOf(prod).length && !prod.colors.find(c => c.id === i.colorId && c.enabled !== false)) {
        notify(pt('color_required'));
        location.hash = '#/product/' + prod.slug;
        return;
      }
    }

    const instaPaySelected = payment === 'InstaPay';
    const proofInput = $('#instapay-proof-input');
    let paymentProof = null;
    if (instaPaySelected) {
      if (!proofInput || !proofInput.files || !proofInput.files[0]) {
        setInstapayProofError(pt('instapay_proof_missing'));
        proofInput && proofInput.focus({ preventScroll: false });
        return;
      }
      const proofFile = proofInput.files[0];
      if (!proofFileAllowed(proofFile)) {
        setInstapayProofError(pt('instapay_proof_invalid'));
        return;
      }
      if (proofFile.size > 6 * 1024 * 1024) {
        setInstapayProofError(pt('instapay_proof_too_large'));
        return;
      }
      try {
        paymentProof = await readFileAsDataUrl(proofFile);
      } catch (readError) {
        setInstapayProofError(readError.message || pt('instapay_proof_read_error'));
        return;
      }
    }

    // The coating opt-in travels with each line; the server re-checks the
    // product category and re-prices the fee itself (never trusts this).
    const cart = state.cart.map(i => ({ productId: i.productId, keyShape: i.keyShape, qty: i.qty, fitment: i.fitment || null, colorId: i.colorId || null, coating: !!i.coating }));
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = '…';
    // The code is sent for the server to re-validate and re-price; it never
    // carries an amount from the browser.
    const payload = { customer, cart, payment };
    if (paymentProof) payload.paymentProof = paymentProof;
    if (state.discount && state.discount.code) payload.discountCode = state.discount.code;
    submitOrder(payload).then(({ ok, j }) => {
      if (ok) {
        const totals = cartTotals();
        // <-- ADD (tracking Purchase / purchase). Fires ONLY from this success
        // callback — i.e. once the server confirmed the order — never from the
        // #/success render, so a refresh or language switch cannot count it again.
        // eventID = order id; value = the AUTHORITATIVE order total in EGP returned
        // by the server (j.total), not the client-side cart total — the server
        // re-validates and re-prices (discount code, coating eligibility, delivery),
        // so its returned total is the amount actually charged. No customer
        // personal data is sent.
        if (window.vtrack) window.vtrack.purchase(
          j.orderId,
          totals.items.map(i => i.productId),
          j.total,
          totals.items.reduce((s, i) => s + i.qty, 0)
        );
        state.lastOrder = {
          id: j.orderId, createdAt: new Date().toISOString(), customer,
          payment, paymentStatus: j.paymentStatus || (payment === 'InstaPay' ? 'Pending Verification' : 'Not Required'),
          items: totals.items.map(it => ({ productId: it.productId, keyShape: it.keyShape, qty: it.qty, fitment: it.fitment || null, color: it.color || null, coating: !!(it.coating && coatingEligible(it.prod)), name_en: it.prod.name_en, name_ar: it.prod.name_ar, price: it.prod.price, lineTotal: it.prod.price * it.qty, image: img(it.prod), brandSlug: it.prod.brandSlug, category: it.prod.category })),
          subtotal: totals.subtotal, bundleDiscount: totals.bundleDiscount,
          discount: totals.discount, discountCode: totals.discountCode,
          coatingFee: totals.coatingFee,
          deliveryFee: totals.deliveryFee, total: totals.total,
        };
        state.cart = []; state.discount = null; saveCart(); location.hash = '#/success/' + j.orderId;
      }
      else {
        // A code that was valid a moment ago can expire or run out before the
        // order lands. Say so in the customer's language and drop it, rather
        // than failing the order with a generic English alert.
        if (j && j.reason && DISCOUNT_REASONS[j.reason]) {
          state.discount = null;
          renderCheckoutTotals();
          alert(discountReasonText(j.reason));
        } else {
          alert((j && j.error) || 'Something went wrong');
        }
        btn.disabled = false; btn.textContent = pt('place_order');
      }
    }).catch((error) => {
      btn.disabled = false;
      alert(error && error.message ? error.message : pt('instapay_proof_upload_error'));
    });
  }

  // ============================================================== GLOBAL BINDINGS
  function bindGlobal() {
    // header scroll
    window.addEventListener('scroll', () => { $('#header') && $('#header').classList.toggle('scrolled', window.scrollY > 10); });

    // language
    $$('[data-lang]').forEach(b => b.addEventListener('click', () => { setLang(b.getAttribute('data-lang')); renderSite(); }));

    // cart
    $('#cart-btn').addEventListener('click', openCart);
    $('#drawer-close').addEventListener('click', closeCart);
    $('#drawer-overlay').addEventListener('click', closeCart);
    $('#cart-proceed').addEventListener('click', () => { if (cartCount()) { closeCart(); location.hash = '#/checkout'; } });

    // Search is deliberately indexed once per render: typing only scores the small
    // in-memory index, rather than normalizing every product on every keystroke.
    const panel = $('#search-panel'), input = $('#search-input');
    const searchIndex = VEL.Search.createIndex(state.data.products, state.data.brands);
    const closeSearch = () => {
      panel.classList.add('hidden');
      input.value = '';
      $('#search-results').innerHTML = '';
      if (document.activeElement === input) input.blur();   // the closed panel gives up focus
    };
    const openSearch = (event) => { panel.classList.remove('hidden'); input.focus({ preventScroll: true }); if (event) setTimeout(() => input.focus({ preventScroll: true }), 0); };
    $('#search-btn').addEventListener('click', openSearch);
    $('#search-close').addEventListener('click', closeSearch);
    input.addEventListener('input', (e) => {
      const matches = VEL.Search.search(searchIndex, e.target.value, 7), res = $('#search-results');
      if (!e.target.value.trim()) { res.innerHTML = ''; return; }
      res.innerHTML = matches.map(p => `<a class="result" href="#/product/${p.slug}"><img src="${img(p)}"><div><div style="font-size:13px;font-weight:600">${VEL.esc(prodName(p))}</div><div style="font-size:12px;color:var(--gold-deep)">${VEL.money(p.price)}</div></div></a>`).join('') || `<div style="color:var(--muted);padding:8px">${pt('no_results')}</div>`;
    });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') closeSearch(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.classList.contains('hidden')) closeSearch(); });
    $('#search-results').addEventListener('click', closeSearch);

    // Tapping or clicking anywhere outside search closes it — on desktop and on
    // mobile — so the X button is never required. The panel itself (field,
    // results, close button, padding) and the header search icon are excluded:
    // inside the panel the search keeps working, and the icon keeps its
    // existing "open and focus" behaviour. Capture phase so the check runs
    // before any handler that could re-render the area.
    if (searchOutsideHandler) document.removeEventListener(searchOutsideEvent, searchOutsideHandler, true);
    searchOutsideEvent = ('PointerEvent' in window) ? 'pointerdown' : 'mousedown';
    searchOutsideHandler = (event) => {
      if (!panel || panel.classList.contains('hidden')) return;
      const target = event.target;
      if (panel.contains(target)) return;
      const toggle = $('#search-btn');
      if (toggle && toggle.contains(target)) return;
      closeSearch();
    };
    document.addEventListener(searchOutsideEvent, searchOutsideHandler, true);

    // mobile menu
    $('#menu-btn').addEventListener('click', () => { $('#nav-mobile').classList.remove('hidden'); $('#nav-mobile').classList.add('open'); });
    $('#mobile-close').addEventListener('click', () => { $('#nav-mobile').classList.add('hidden'); $('#nav-mobile').classList.remove('open'); });
    $$('#nav-mobile a').forEach(a => a.addEventListener('click', () => { $('#nav-mobile').classList.add('hidden'); $('#nav-mobile').classList.remove('open'); }));

    // routing (global listeners bound once in renderSite)
    window.addEventListener('hashchange', () => { route(); });
  }

  function renderCartBadge() { const b = $('#cart-badge'); if (b) b.textContent = cartCount(); }

  function notify(msg, kind) {
    const wrap = $('#toast-wrap');
    const t = document.createElement('div');
    t.className = 'toast ' + (kind === 'gold' ? 'gold' : '');
    t.textContent = msg;
    wrap.appendChild(t);
    setTimeout(() => t.remove(), 2400);
  }

  function startCountdown() {
    const p = state.data.promoBar;
    if (!p) return;
    let end = new Date(p.endTime).getTime();
    const upd = () => {
      const n = Math.max(0, end - Date.now());
      const d = Math.floor(n / 86400000), h = Math.floor(n / 3600000) % 24, m = Math.floor(n / 60000) % 60, s = Math.floor(n / 1000) % 60;
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v).padStart(2, '0'); };
      set('cd-d', d); set('cd-h', h); set('cd-m', m); set('cd-s', s);
    };
    upd(); setInterval(upd, 1000);
  }

  function renderSite() {
    app().innerHTML = headerHTML() + promoHTML() + `<main id="main"></main>` + footerHTML() + `
      <div class="drawer-overlay" id="drawer-overlay"></div>
      <aside class="drawer" id="cart-drawer">
        <div class="drawer-head"><h3>${pt('your_cart')} <span style="color:var(--gold-deep)" id="drawer-head-count">(${cartCount()})</span></h3><button class="drawer-close" id="drawer-close">×</button></div>
        <div class="drawer-body" id="drawer-body"></div>
        <div id="cart-summary"></div>
        <div class="drawer-foot">
          <button class="btn btn-gold btn-block" id="cart-proceed">${pt('proceed_to_checkout')}</button>
          <div class="cashnote"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/></svg> ${pt('cash')} — ${pt('cod_note')}</div>
        </div>
      </aside>
      <div class="toast-wrap" id="toast-wrap"></div>`;
    // render current route into #main which is inside the shell
    route();
    renderCartBadge();
    renderCartDrawer();
    startCountdown();
    bindGlobal();
  }

  // ------------------------------------------------------------------ routes
  // Client routes the SPA owns. A request for one of these as a plain path
  // (/customize) is normalised into its hash form on boot, so the very same
  // router renders it and there is exactly one implementation of every page.
  const CLEAN_ROUTES = ['customize'];

  function normalizeCleanUrl() {
    if (location.hash) return;                       // the hash already wins
    const seg = (location.pathname || '').split('/').filter(Boolean);
    if (!seg.length || CLEAN_ROUTES.indexOf(seg[0]) === -1) return;
    try { history.replaceState(null, '', '#/' + seg.join('/')); }
    catch (e) { location.hash = '#/' + seg.join('/'); }
  }

  function init() {
    // A broken uploaded shape image falls back to the generated silhouette —
    // exactly the look of a shape that has no image (capture phase: error
    // events do not bubble).
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.classList || !img.classList.contains('shape-img')) return;
      const code = img.getAttribute('data-code') || '';
      const opts = { w: Number(img.getAttribute('width')) || 60, h: Number(img.getAttribute('height')) || 92 };
      const holder = document.createElement('span');
      holder.innerHTML = VEL.keyShapeSVG(code, opts);
      if (holder.firstChild) img.replaceWith(holder.firstChild);
    }, true);
    // A product image that fails to load (product cards, the PDP gallery) is
    // swapped for the product's generated artwork once — never a broken-image
    // icon on the card. `data-fallback` is removed first so a failing fallback
    // cannot loop.
    document.addEventListener('error', (e) => {
      const el = e.target;
      if (!el || el.tagName !== 'IMG' || !el.getAttribute) return;
      const fallback = el.getAttribute('data-fallback');
      if (!fallback) return;
      el.removeAttribute('data-fallback');
      if (el.getAttribute('src') !== fallback) el.src = fallback;
    }, true);
    setLang(localStorage.getItem(LANG_KEY) || 'en');
    loadCart();
    const savedFit = localStorage.getItem(FIT_KEY); if (savedFit) { try { state.fitment = JSON.parse(savedFit); } catch (e) {} }
    state.fitStep = fitDeep();
    normalizeCleanUrl();
    $('#app').innerHTML = `<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;color:var(--muted)">VELOCE …</div>`;
    fetch('/api/data').then(r => r.json()).then(data => {
      state.data = data;
      renderSite();
    }).catch(err => { $('#app').innerHTML = '<div style="padding:40px;text-align:center">Failed to load. Please restart the server.</div>'; console.error(err); });
  }

  // hash query helpers
  window.addEventListener('DOMContentLoaded', init);
})();
