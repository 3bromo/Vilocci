/* ==========================================================================
   VELOCE — Tracking helper (Meta Pixel + Google Analytics 4)
   --------------------------------------------------------------------------
   Implements the tracking guide (Jadwa Marketing Agency, v1.0):

     * Meta event tracking        — fbq('track', ...)
     * GA4 event tracking         — gtag('event', ...)
     * SPA page-view tracking     — page_view on first load + every hash change
     * Hash route change tracking — Meta PageView + GA4 page_view per route
     * Duplicate event prevention — vtrack.once('ic') for InitiateCheckout
     * Error handling             — every call is wrapped in try/catch so a
                                    blocked or failed tracker can NEVER break
                                    the store (the storefront keeps working with
                                    the tracker blocked by an ad blocker).

   Currency is EGP for every event. No customer personal data (name, phone,
   email, address) is ever placed in an event parameter.

   Loaded after js/app.js (see index.html). Exposes window.vtrack, which the
   storefront calls from js/app.js.
   ========================================================================== */
(function () {
  'use strict';
  var CUR = 'EGP';
  var seen = {};
  function fb(ev, data, eventId) {
    try {
      if (!window.fbq) return;
      if (eventId) fbq('track', ev, data || {}, { eventID: String(eventId) });
      else fbq('track', ev, data || {});
    } catch (e) {}
  }
  function ga(ev, data) {
    try { if (window.gtag) gtag('event', ev, data || {}); } catch (e) {}
  }
  function items(ids) {
    return ids.map(function (i) { return { item_id: String(i) }; });
  }
  window.vtrack = {
    once: function (key) { if (seen[key]) return false; seen[key] = 1; return true; },
    pageView: function () {
      // small delay so document.title / content reflect the new route
      setTimeout(function () {
        ga('page_view', { page_location: location.href, page_title: document.title });
      }, 300);
    },
    viewContent: function (id, name, price) {
      fb('ViewContent', { content_ids: [String(id)], content_name: name,
                          content_type: 'product', value: price, currency: CUR });
      ga('view_item', { page_location: location.href, currency: CUR, value: price,
                        items: [{ item_id: String(id), item_name: name, price: price }] });
    },
    addToCart: function (id, name, price, qty) {
      var value = price * qty;
      fb('AddToCart', { content_ids: [String(id)], content_name: name,
                        content_type: 'product', value: value, currency: CUR });
      ga('add_to_cart', { page_location: location.href, currency: CUR, value: value,
                          items: [{ item_id: String(id), item_name: name,
                                    price: price, quantity: qty }] });
    },
    initiateCheckout: function (ids, value, numItems) {
      fb('InitiateCheckout', { content_ids: ids.map(String), content_type: 'product',
                               num_items: numItems, value: value, currency: CUR });
      ga('begin_checkout', { page_location: location.href, currency: CUR, value: value, items: items(ids) });
    },
    purchase: function (orderId, ids, value, numItems) {
      // eventID = order id: used later to de-duplicate with server-side events
      fb('Purchase', { content_ids: ids.map(String), content_type: 'product',
                       num_items: numItems, value: value, currency: CUR }, orderId);
      ga('purchase', { page_location: location.href, transaction_id: String(orderId),
                       currency: CUR, value: value, items: items(ids) });
    },
    lead: function (requestId) {
      fb('Lead', { content_name: 'customize_request' }, requestId);
      ga('generate_lead', { page_location: location.href, currency: CUR });
    }
  };
  // SPA page views: first load + every hash route change
  window.vtrack.pageView();
  window.addEventListener('hashchange', function () {
    try { if (window.fbq) fbq('track', 'PageView'); } catch (e) {}
    if (location.hash.indexOf('#/checkout') !== 0) delete seen.ic;  // allow IC on next visit
    window.vtrack.pageView();
  });
})();
