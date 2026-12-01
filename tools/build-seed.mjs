#!/usr/bin/env node
// Build the Inventory seed (plaintext, workspace-only) from:
//   1. The Material Pricing app's 71 priced items (names, trade, unit, supplier)
//   2. The CRM product catalog plaintext (878 records) when supplied:
//        node tools/build-seed.mjs /path/to/catalog-plaintext.json
//      Catalog records may be a bare array or {records|items|catalog: [...]}.
//      Field mapping is flexible: name|title|product, sku|model|partNumber|
//      part_number, brand|manufacturer, category|group|family, trade,
//      unit|uom, description|specs|spec.
//
// Dedupe key: normalized name (lowercase, alphanumerics only) + sku.
// Catalog records win field conflicts; pricing contributes supplier/unit.
// Stock quantities are NOT part of the seed — every item starts
// "not counted" by design (Sanjay's order: never invent a count).

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const idFor = (key) =>
  "itm-" + createHash("sha1").update(key).digest("hex").slice(0, 8);

const items = new Map();
function add(item) {
  const key = norm(item.name) + "|" + norm(item.sku ?? "");
  if (!item.name) return;
  const existing = items.get(key);
  if (existing) {
    for (const [k, v] of Object.entries(item)) {
      if (v && !existing[k]) existing[k] = v;
    }
    if (!existing.source.includes(item.source)) existing.source += "+" + item.source;
    return;
  }
  items.set(key, { id: idFor(key), ...item });
}

// --- Material Pricing (71) -------------------------------------------------
const pricing = JSON.parse(
  readFileSync(join(here, "../../sharma-material-pricing/prices.json"), "utf8"),
);
for (const e of pricing.entries ?? []) {
  add({
    name: e.item,
    sku: null,
    brand: null,
    trade: e.trade ?? null,
    category: null,
    unit: e.unit ?? "ea",
    supplier: e.supplier ?? null,
    spec: null,
    source: "pricing",
  });
}

// --- CRM catalog (optional, when the plaintext is available) ---------------
const catalogPath = process.argv[2];
if (catalogPath) {
  const raw = JSON.parse(readFileSync(catalogPath, "utf8"));
  const records = Array.isArray(raw) ? raw : raw.records ?? raw.items ?? raw.catalog ?? [];
  for (const r of records) {
    add({
      name: r.name ?? r.title ?? r.product ?? null,
      sku: r.sku ?? r.model ?? r.partNumber ?? r.part_number ?? null,
      brand: r.brand ?? r.manufacturer ?? null,
      trade: r.trade ?? null,
      category: r.category ?? r.group ?? r.family ?? null,
      unit: r.unit ?? r.uom ?? "ea",
      supplier: null,
      spec: r.description ?? r.specs ?? r.spec ?? null,
      catalogId: r.id ?? null,
      hasPhoto: r.has_photo ?? null,
      hasCutsheet: r.has_cutsheet ?? null,
      source: "catalog",
    });
  }
  console.log(`catalog records read: ${records.length}`);
}

const out = {
  generated: new Date().toISOString(),
  items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)),
};
writeFileSync(join(here, "seed.json"), JSON.stringify(out, null, 1));
console.log(`seed items: ${out.items.length} -> tools/seed.json`);
