/*! Sharma Inventory — data layer + views (GitHub Pages port pattern).
 *
 * - The item seed ships only as inventory.enc.json (sharma-enc-v1:
 *   AES-GCM-256, PBKDF2-HMAC-SHA256 600k). The passcode is never stored;
 *   only the derived key is kept, in sessionStorage for this tab.
 * - Stock state (counts, reorder points, item edits, new items) and the
 *   movement history live in a localStorage overlay
 *   (sharma-inventory-overlay:v1) on this device until a publish folds
 *   them into a new envelope. "Export changes" on the More screen
 *   downloads the overlay JSON for that publish.
 * - Quantities are NEVER seeded: every item starts "not counted"
 *   (onHand = null) until someone counts it or moves stock.
 */
(function () {
  "use strict";

  var KEY_STORE = "sharma-inventory-key:v1";
  var OVERLAY_KEY = "sharma-inventory-overlay:v1";
  var ENVELOPE_URL = "inventory.enc.json";

  var base = [];              // decrypted seed items
  var overlay = loadOverlay(); // local changes
  var unlocked = false;

  /* ---------------- overlay ---------------- */
  function freshOverlay() { return { v: 1, created: [], updated: {}, stock: {}, movements: [] }; }
  function loadOverlay() {
    try {
      var o = JSON.parse(localStorage.getItem(OVERLAY_KEY) || "null");
      if (o && o.v === 1 && Array.isArray(o.movements)) return Object.assign(freshOverlay(), o);
    } catch (e) {}
    return freshOverlay();
  }
  function saveOverlay() {
    try { localStorage.setItem(OVERLAY_KEY, JSON.stringify(overlay)); } catch (e) {}
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    var h = [].map.call(a, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 20);
  }

  /* ---------------- envelope crypto (Bid Boards lock pattern) -------- */
  var subtle = window.crypto && window.crypto.subtle;
  var textEnc = new TextEncoder(), textDec = new TextDecoder();
  function b64(buf) { var s = "", a = new Uint8Array(buf); for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
  function unb64(s) { var b = atob(s), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
  function checkEnvelope(e) {
    if (!e || e.format !== "sharma-enc-v1" || e.kdf !== "PBKDF2-SHA256" || e.cipher !== "AES-GCM-256" ||
        typeof e.salt !== "string" || typeof e.iv !== "string" || typeof e.ciphertext !== "string" || !(e.iterations >= 600000)) {
      throw new Error("inventory.enc.json is not in the expected format");
    }
    return e;
  }
  var envelope = null;
  function fetchEnvelope() {
    return fetch(ENVELOPE_URL, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("envelope " + r.status);
      return r.json();
    }).then(checkEnvelope).then(function (e) { envelope = e; return e; });
  }
  function deriveKey(code, e) {
    return subtle.importKey("raw", textEnc.encode(code), "PBKDF2", false, ["deriveKey"]).then(function (k0) {
      return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(e.salt), iterations: e.iterations },
        k0, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
    });
  }
  function decryptWithKey(key, e) {
    return subtle.decrypt({ name: "AES-GCM", iv: unb64(e.iv) }, key, unb64(e.ciphertext))
      .then(function (pt) { return JSON.parse(textDec.decode(pt)); });
  }
  function savedKey(e) {
    try {
      var s = JSON.parse(sessionStorage.getItem(KEY_STORE) || "null");
      if (!s || s.salt !== e.salt || s.iterations !== e.iterations || !s.k) return Promise.resolve(null);
      return subtle.importKey("raw", unb64(s.k), { name: "AES-GCM" }, false, ["decrypt"])
        .then(function (k) { return k; }, function () { return null; });
    } catch (x) { return Promise.resolve(null); }
  }
  function rememberKey(key, e) {
    return subtle.exportKey("raw", key).then(function (raw) {
      try { sessionStorage.setItem(KEY_STORE, JSON.stringify({ salt: e.salt, iterations: e.iterations, k: b64(raw) })); } catch (x) {}
    });
  }

  /* ---------------- working data ---------------- */
  function stockOf(id) {
    return overlay.stock[id] || { onHand: null, counted: false, reorder: null };
  }
  function items() {
    var byId = {};
    base.concat(overlay.created).forEach(function (it) {
      var merged = Object.assign({}, it, overlay.updated[it.id] || {});
      merged._stock = stockOf(it.id);
      byId[it.id] = merged;
    });
    return Object.values(byId).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function itemById(id) {
    var all = items();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function isLow(it) {
    var s = it._stock;
    return s.counted && s.reorder != null && s.onHand != null && s.onHand <= s.reorder;
  }
  function onJobs(itemId) {
    var jobs = {};
    overlay.movements.forEach(function (m) {
      if (m.itemId !== itemId || !m.job) return;
      if (m.kind === "out") jobs[m.job] = (jobs[m.job] || 0) + m.qty;
      if (m.kind === "in") jobs[m.job] = (jobs[m.job] || 0) - m.qty;
    });
    return Object.keys(jobs).filter(function (j) { return jobs[j] > 0; })
      .map(function (j) { return { job: j, qty: jobs[j] }; })
      .sort(function (a, b) { return b.qty - a.qty; });
  }
  function allJobs() {
    var jobs = {};
    overlay.movements.forEach(function (m) {
      if (!m.job) return;
      if (!jobs[m.job]) jobs[m.job] = { job: m.job, out: 0, kinds: {} };
      if (m.kind === "out") { jobs[m.job].out += m.qty; jobs[m.job].kinds[m.itemId] = true; }
      if (m.kind === "in") jobs[m.job].out -= m.qty;
    });
    return Object.values(jobs).filter(function (j) { return j.out > 0; })
      .map(function (j) { return { job: j.job, out: j.out, items: Object.keys(j.kinds).length }; })
      .sort(function (a, b) { return a.job.localeCompare(b.job); });
  }
  function knownJobs() {
    var seen = {};
    overlay.movements.forEach(function (m) { if (m.job) seen[m.job] = true; });
    return Object.keys(seen).sort();
  }

  /* ---------------- rendering helpers ---------------- */
  var view = document.getElementById("view");
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function foot() {
    return '<div class="inv-foot"><img src="assets/sharma360-logo-reversed.png" alt="Powered by SHARMA360"></div>';
  }
  function stockPill(it) {
    var s = it._stock;
    if (!s.counted) return '<span class="sk-pill sk-pill--idle">Not counted</span>';
    if (isLow(it)) return '<span class="sk-pill sk-pill--need">Low · ' + s.onHand + '</span>';
    return '<span class="inv-count">' + s.onHand + ' ' + esc(it.unit || "ea") + '</span>';
  }
  function itemRow(it) {
    var sub = [it.sku, it.brand, it.supplier].filter(Boolean).join(" · ");
    return '<a class="sk-row" href="#/item/' + it.id + '"><div class="sk-row__body">' +
      '<div class="sk-row__title">' + esc(it.name) + '</div>' +
      (sub ? '<div class="sk-row__sub">' + esc(sub) + '</div>' : '') +
      '</div><div class="sk-row__value">' + stockPill(it) + '</div><div class="sk-row__chev">›</div></a>';
  }
  function emptyState(title, text) {
    return '<div class="sk-empty"><div class="sk-empty__title">' + esc(title) + '</div>' +
      '<div class="sk-empty__text">' + esc(text) + '</div></div>';
  }

  /* ---------------- views ---------------- */
  var itemFilter = "all";
  var itemQuery = "";
  function vItems() {
    var all = items();
    var list = all.filter(function (it) {
      if (itemFilter === "low" && !isLow(it)) return false;
      if (itemFilter === "notcounted" && it._stock.counted) return false;
      if (itemFilter === "onjobs" && onJobs(it.id).length === 0) return false;
      if (itemQuery) {
        var hay = (it.name + " " + (it.sku || "") + " " + (it.brand || "") + " " + (it.category || "")).toLowerCase();
        if (!hay.includes(itemQuery.toLowerCase())) return false;
      }
      return true;
    });
    var seg = [["all", "All"], ["low", "Low stock"], ["notcounted", "Not counted"], ["onjobs", "On jobs"]]
      .map(function (f) {
        return '<button type="button"' + (itemFilter === f[0] ? ' class="is-on"' : "") + ' data-filter="' + f[0] + '">' + f[1] + '</button>';
      }).join("");
    view.innerHTML = '<div class="sk-page">' +
      '<div class="sk-search-row"><div class="sk-search"><input id="inv-q" type="search" placeholder="Search items, SKU, brand…" value="' + esc(itemQuery) + '" aria-label="Search items"></div></div>' +
      '<div class="sk-seg" role="group" aria-label="Filter">' + seg + '</div>' +
      '<p class="sk-muted" style="margin:10px 4px">' + list.length + ' of ' + all.length + ' items</p>' +
      '<div class="sk-list">' + (list.map(itemRow).join("") || emptyState("Nothing here", "No items match this view yet.")) + '</div>' +
      '<div style="margin:16px 0"><a class="sk-btn sk-btn--secondary" href="#/edit/new">Add an item</a></div>' +
      foot() + '</div>';
    var q = document.getElementById("inv-q");
    q.addEventListener("input", function () { itemQuery = q.value; var pos = q.selectionStart; vItems(); var nq = document.getElementById("inv-q"); nq.focus(); nq.setSelectionRange(pos, pos); });
    view.querySelectorAll("[data-filter]").forEach(function (b) {
      b.addEventListener("click", function () { itemFilter = b.getAttribute("data-filter"); vItems(); });
    });
  }

  function vItem(id) {
    var it = itemById(id);
    if (!it) { view.innerHTML = '<div class="sk-page">' + emptyState("Item not found", "It may have been removed.") + '</div>'; return; }
    var s = it._stock;
    var jobs = onJobs(id);
    var hist = overlay.movements.filter(function (m) { return m.itemId === id; }).slice().reverse().slice(0, 30);
    function row(label, value) {
      return '<div class="sk-row"><div class="sk-row__body"><div class="sk-row__title">' + esc(label) + '</div></div><div class="sk-row__value">' + value + '</div></div>';
    }
    view.innerHTML = '<div class="sk-page">' +
      '<p style="margin:12px 0 0"><a href="#/">‹ All items</a></p>' +
      '<div class="inv-hero"><h1 class="inv-hero__name">' + esc(it.name) + '</h1>' +
      (it.spec ? '<p class="inv-hero__sub">' + esc(it.spec) + '</p>' : '') + '</div>' +
      (isLow(it) ? '<p class="inv-low">Low stock — at or under the reorder point.</p>' : '') +
      '<div class="sk-list">' +
      row("On hand", s.counted ? '<span class="inv-count">' + s.onHand + ' ' + esc(it.unit || "ea") + '</span>' : '<span class="sk-pill sk-pill--idle">Not counted</span>') +
      row("Out on jobs", '<span class="inv-count">' + jobs.reduce(function (a, j) { return a + j.qty; }, 0) + '</span>') +
      row("Reorder point", s.reorder != null ? '<span class="inv-count">' + s.reorder + '</span>' : '<span class="sk-muted">Not set</span>') +
      (it.sku ? row("SKU / model", esc(it.sku)) : '') +
      (it.brand ? row("Brand", esc(it.brand)) : '') +
      (it.trade ? row("Trade", esc(it.trade)) : '') +
      (it.category ? row("Category", esc(it.category)) : '') +
      (it.supplier ? row("Supplier", esc(it.supplier)) : '') +
      '</div>' +
      '<div class="inv-actions">' +
      '<a class="sk-btn" href="#/move/' + id + '/out">Check out</a>' +
      '<a class="sk-btn sk-btn--secondary" href="#/move/' + id + '/in">Check in</a>' +
      '<a class="sk-btn sk-btn--secondary" href="#/move/' + id + '/count">Count</a>' +
      '</div>' +
      '<h2 class="sk-section-title">On jobs</h2>' +
      '<div class="sk-list">' + (jobs.map(function (j) {
        return '<a class="sk-row" href="#/job/' + encodeURIComponent(j.job) + '"><div class="sk-row__body"><div class="sk-row__title">' + esc(j.job) + '</div></div><div class="sk-row__value"><span class="inv-count">' + j.qty + ' ' + esc(it.unit || "ea") + '</span></div><div class="sk-row__chev">›</div></a>';
      }).join("") || emptyState("Not out on any job", "Check stock out to a job and it will show here.")) + '</div>' +
      '<h2 class="sk-section-title">History</h2>' +
      '<div class="sk-list">' + (hist.map(function (m) {
        var label = m.kind === "out" ? "Out" : m.kind === "in" ? "In" : "Count";
        var detail = label + ' · ' + m.qty + ' ' + esc(it.unit || "ea") + (m.job ? ' · ' + esc(m.job) : '') + (m.note ? ' · ' + esc(m.note) : '');
        return '<div class="sk-row"><div class="sk-row__body"><div class="sk-row__title">' + esc(detail) + '</div><div class="sk-row__sub">' + new Date(m.ts).toLocaleString() + '</div></div></div>';
      }).join("") || emptyState("No movements yet", "Checks in, checks out and counts land here.")) + '</div>' +
      '<div style="margin:16px 0"><a class="sk-btn sk-btn--text" href="#/edit/' + id + '">Edit item details</a></div>' +
      foot() + '</div>';
  }

  function vMove(id, kind) {
    var it = itemById(id);
    if (!it) { location.hash = "#/"; return; }
    var titles = { out: "Check out", in: "Check in / return", count: "Count stock" };
    var jobs = knownJobs();
    view.innerHTML = '<div class="sk-page">' +
      '<p style="margin:12px 0 0"><a href="#/item/' + id + '">‹ ' + esc(it.name) + '</a></p>' +
      '<h1 class="inv-hero__name" style="margin-top:12px">' + titles[kind] + '</h1>' +
      '<form class="inv-form" id="inv-move-form">' +
      (kind === "count"
        ? '<div class="sk-field"><label for="mv-qty">Counted quantity on hand (' + esc(it.unit || "ea") + ')</label><input id="mv-qty" type="number" inputmode="decimal" min="0" step="any" required></div>'
        : '<div class="sk-field"><label for="mv-qty">Quantity (' + esc(it.unit || "ea") + ')</label><input id="mv-qty" type="number" inputmode="decimal" min="0" step="any" required></div>') +
      (kind !== "count"
        ? '<div class="sk-field"><label for="mv-job">' + (kind === "out" ? "Job (address)" : "From job (address, if a return)") + '</label><input id="mv-job" type="text" list="inv-jobs" placeholder="e.g. 212 Marion Oaks Golf Rd" ' + (kind === "out" ? "required" : "") + '><datalist id="inv-jobs">' + jobs.map(function (j) { return '<option value="' + esc(j) + '">'; }).join("") + '</datalist></div>'
        : '') +
      '<div class="sk-field"><label for="mv-note">Note (optional)</label><input id="mv-note" type="text"></div>' +
      '<button class="sk-btn" type="submit" style="width:100%;min-height:52px">Save</button>' +
      '</form>' + foot() + '</div>';
    document.getElementById("inv-move-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var qty = parseFloat(document.getElementById("mv-qty").value);
      if (isNaN(qty) || qty < 0) return;
      var jobEl = document.getElementById("mv-job");
      var job = jobEl ? jobEl.value.trim() : "";
      var note = document.getElementById("mv-note").value.trim();
      var st = Object.assign({}, stockOf(id));
      if (kind === "out") st.onHand = (st.counted && st.onHand != null ? st.onHand : 0) - qty;
      if (kind === "in") st.onHand = (st.counted && st.onHand != null ? st.onHand : 0) + qty;
      if (kind === "count") { st.onHand = qty; }
      st.counted = true;
      overlay.stock[id] = st;
      overlay.movements.push({ id: uuid(), ts: Date.now(), itemId: id, kind: kind, qty: qty, job: job || null, note: note || null });
      saveOverlay();
      location.hash = "#/item/" + id;
    });
  }

  function vEdit(id) {
    var isNew = id === "new";
    var it = isNew ? { name: "", sku: "", brand: "", trade: "electrical", category: "", unit: "ea", supplier: "", spec: "" } : itemById(id);
    if (!it) { location.hash = "#/"; return; }
    var s = isNew ? { reorder: null } : stockOf(id);
    function field(label, key, val, type) {
      return '<div class="sk-field"><label for="ef-' + key + '">' + label + '</label><input id="ef-' + key + '" type="' + (type || "text") + '" value="' + esc(val ?? "") + '"></div>';
    }
    view.innerHTML = '<div class="sk-page">' +
      '<p style="margin:12px 0 0"><a href="#/' + (isNew ? "" : "item/" + id) + '">‹ Back</a></p>' +
      '<h1 class="inv-hero__name" style="margin-top:12px">' + (isNew ? "Add an item" : "Edit item") + '</h1>' +
      '<form class="inv-form" id="inv-edit-form">' +
      field("Name", "name", it.name) +
      field("SKU / model", "sku", it.sku) +
      field("Brand", "brand", it.brand) +
      '<div class="sk-field"><label for="ef-trade">Trade</label><select id="ef-trade">' +
      ["electrical", "hvac", "both", "general"].map(function (t) { return '<option value="' + t + '"' + (it.trade === t ? " selected" : "") + '>' + t + '</option>'; }).join("") + '</select></div>' +
      field("Category", "category", it.category) +
      field("Unit (ea, ft, roll…)", "unit", it.unit) +
      field("Supplier", "supplier", it.supplier) +
      field("Reorder point (blank = none)", "reorder", s.reorder, "number") +
      '<div class="sk-field"><label for="ef-spec">Spec / notes</label><textarea id="ef-spec" rows="3">' + esc(it.spec ?? "") + '</textarea></div>' +
      '<button class="sk-btn" type="submit" style="width:100%;min-height:52px">Save item</button>' +
      '</form>' + foot() + '</div>';
    document.getElementById("inv-edit-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var get = function (k) { return document.getElementById("ef-" + k).value.trim(); };
      var fields = { name: get("name"), sku: get("sku") || null, brand: get("brand") || null, trade: get("trade"), category: get("category") || null, unit: get("unit") || "ea", supplier: get("supplier") || null, spec: get("spec") || null };
      if (!fields.name) return;
      var targetId = id;
      if (isNew) {
        targetId = "itm-" + uuid().slice(0, 8);
        overlay.created.push(Object.assign({ id: targetId, source: "manual" }, fields));
      } else {
        overlay.updated[id] = Object.assign({}, overlay.updated[id] || {}, fields);
      }
      var reorderRaw = get("reorder");
      var st = Object.assign({}, stockOf(targetId));
      st.reorder = reorderRaw === "" ? null : parseFloat(reorderRaw);
      overlay.stock[targetId] = st;
      saveOverlay();
      location.hash = "#/item/" + targetId;
    });
  }

  function vLow() {
    var lows = items().filter(isLow);
    view.innerHTML = '<div class="sk-page">' +
      '<h1 class="inv-hero__name" style="margin-top:16px">Low stock</h1>' +
      '<p class="sk-muted" style="margin:6px 4px">Counted items at or under their reorder point.</p>' +
      '<div class="sk-list">' + (lows.map(function (it) {
        var s = it._stock;
        return '<a class="sk-row" href="#/item/' + it.id + '"><div class="sk-row__body"><div class="sk-row__title">' + esc(it.name) + '</div><div class="sk-row__sub">Reorder point ' + s.reorder + (it.supplier ? ' · ' + esc(it.supplier) : '') + '</div></div><div class="sk-row__value"><span class="inv-low">' + s.onHand + ' left</span></div><div class="sk-row__chev">›</div></a>';
      }).join("") || emptyState("Nothing low", "No counted item is at its reorder point. Items need a count and a reorder point to appear here.")) + '</div>' +
      foot() + '</div>';
  }

  function vJobs() {
    var jobs = allJobs();
    view.innerHTML = '<div class="sk-page">' +
      '<h1 class="inv-hero__name" style="margin-top:16px">Jobs</h1>' +
      '<p class="sk-muted" style="margin:6px 4px">Material currently out, by job.</p>' +
      '<div class="sk-list">' + (jobs.map(function (j) {
        return '<a class="sk-row" href="#/job/' + encodeURIComponent(j.job) + '"><div class="sk-row__body"><div class="sk-row__title">' + esc(j.job) + '</div><div class="sk-row__sub">' + j.items + ' item' + (j.items === 1 ? "" : "s") + ' out</div></div><div class="sk-row__chev">›</div></a>';
      }).join("") || emptyState("Nothing out", "Check material out to a job and it will show here.")) + '</div>' +
      foot() + '</div>';
  }

  function vJob(name) {
    var job = decodeURIComponent(name);
    var rows = {};
    overlay.movements.forEach(function (m) {
      if (m.job !== job) return;
      if (!rows[m.itemId]) rows[m.itemId] = 0;
      if (m.kind === "out") rows[m.itemId] += m.qty;
      if (m.kind === "in") rows[m.itemId] -= m.qty;
    });
    var entries = Object.keys(rows).filter(function (k) { return rows[k] > 0; });
    view.innerHTML = '<div class="sk-page">' +
      '<p style="margin:12px 0 0"><a href="#/jobs">‹ All jobs</a></p>' +
      '<h1 class="inv-hero__name" style="margin-top:12px">' + esc(job) + '</h1>' +
      '<div class="sk-list">' + (entries.map(function (itemId) {
        var it = itemById(itemId);
        if (!it) return "";
        return '<a class="sk-row" href="#/item/' + itemId + '"><div class="sk-row__body"><div class="sk-row__title">' + esc(it.name) + '</div></div><div class="sk-row__value"><span class="inv-count">' + rows[itemId] + ' ' + esc(it.unit || "ea") + '</span></div><div class="sk-row__chev">›</div></a>';
      }).join("") || emptyState("Nothing out here", "Everything checked out to this job has come back.")) + '</div>' +
      foot() + '</div>';
  }

  function vMore() {
    var pending = overlay.movements.length + overlay.created.length + Object.keys(overlay.updated).length + Object.keys(overlay.stock).length;
    view.innerHTML = '<div class="sk-page">' +
      '<h1 class="inv-hero__name" style="margin-top:16px">More</h1>' +
      '<h2 class="sk-section-title">Appearance</h2><div id="appearance"></div>' +
      '<h2 class="sk-section-title">This device</h2>' +
      '<div class="sk-list">' +
      '<div class="sk-row"><div class="sk-row__body"><div class="sk-row__title">Items</div></div><div class="sk-row__value">' + items().length + '</div></div>' +
      '<div class="sk-row"><div class="sk-row__body"><div class="sk-row__title">Movements recorded</div></div><div class="sk-row__value">' + overlay.movements.length + '</div></div>' +
      '<div class="sk-row"><div class="sk-row__body"><div class="sk-row__title">Unpublished changes</div><div class="sk-row__sub">Counts, movements and edits live on this device until a publish folds them into the shared data.</div></div><div class="sk-row__value">' + pending + '</div></div>' +
      '</div>' +
      '<div class="inv-actions"><button class="sk-btn" type="button" id="inv-export">Export changes</button>' +
      '<button class="sk-btn sk-btn--secondary" type="button" data-refresh>Refresh app</button></div>' +
      '<p class="sk-muted" style="margin:10px 4px">Export downloads this device\'s changes as a file — send it to Jarvis to publish for everyone.</p>' +
      foot() + '</div>';
    if (window.SK && SK.scheme && SK.scheme.mountToggle) SK.scheme.mountToggle(document.getElementById("appearance"));
    document.getElementById("inv-export").addEventListener("click", function () {
      var blob = new Blob([JSON.stringify(overlay, null, 1)], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "inventory-changes.json";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    });
  }

  /* ---------------- router ---------------- */
  function route() {
    if (!unlocked) return;
    var hash = location.hash || "#/";
    var parts = hash.replace(/^#\//, "").split("/");
    if (hash === "#/" || hash === "#" || hash === "") return vItems();
    if (parts[0] === "item") return vItem(parts[1]);
    if (parts[0] === "move") return vMove(parts[1], parts[2]);
    if (parts[0] === "edit") return vEdit(parts[1]);
    if (parts[0] === "low") return vLow();
    if (parts[0] === "jobs") return vJobs();
    if (parts[0] === "job") return vJob(parts.slice(1).join("/"));
    if (parts[0] === "more") return vMore();
    return vItems();
  }
  window.addEventListener("hashchange", route);

  /* ---------------- lock / boot ---------------- */
  function unlock(data) {
    base = (data && data.items) || [];
    unlocked = true;
    document.documentElement.classList.remove("inv-locked");
    route();
  }
  document.documentElement.classList.add("inv-locked");
  var lockForm = document.getElementById("inv-lock");
  var lockErr = document.getElementById("lock-err");
  lockForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var code = document.getElementById("lock-code").value;
    lockErr.textContent = "";
    fetchEnvelope().then(function (e) { return deriveKey(code, e); }).then(function (key) {
      return decryptWithKey(key, envelope).then(function (data) {
        return rememberKey(key, envelope).then(function () { unlock(data); });
      });
    }).catch(function () { lockErr.textContent = "Wrong passcode — try again."; });
  });
  document.getElementById("inv-lockbtn").addEventListener("click", function () {
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) {}
    location.reload();
  });
  fetchEnvelope().then(function (e) {
    return savedKey(e);
  }).then(function (key) {
    if (!key) return;
    return decryptWithKey(key, envelope).then(unlock, function () {});
  }).catch(function () {});
  if (window.SK && SK.registerSW) SK.registerSW("sharma-sw.js");
})();
