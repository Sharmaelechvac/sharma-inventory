# Sharma Inventory

SHARMA360 **Inventory** app for Sharma Electric & HVAC — shop/warehouse
material stock: what's on hand, what's out on each job, reorder points,
and a low-stock list. Internal app, passcode-locked like the other
internal apps. Built 2026-12-01 on Sanjay's order via Main.

Live: https://sharmaelechvac.github.io/sharma-inventory/ (repo
`Sharmaelechvac/sharma-inventory`, public — data ships only as a sealed
envelope).

## Data pattern (fleet standard)

- Item seed ships only as `inventory.enc.json` (sharma-enc-v1:
  AES-GCM-256, PBKDF2-HMAC-SHA256 600k, the shared app passcode — never
  stored; the derived key lives in sessionStorage for the tab).
- Seed sources: the CRM product catalog (878 records, plaintext via the
  CRM lane — the merge-work bundle is stale, never seal from it) merged
  with the Material Pricing app's 71 items. Builder:
  `tools/build-seed.mjs [catalog-plaintext.json]` → `tools/seed.json`
  (plaintext, workspace-only, never committed), then `tools/seal.py`
  with `SHARMA_PASSCODE` in the environment.
- **Quantities are never seeded.** Every item starts "not counted";
  counts, check-outs/ins, reorder points, edits and new items live in a
  per-device localStorage overlay until a publish folds them in. The
  More screen's "Export changes" downloads the overlay JSON — send it
  to Jarvis to publish for everyone.

## Publish rule

Every publish bumps `version.json` "v", `APP_VERSION` in
`assets/refresh.js`, and the SW `VERSION` in `sharma-sw.js` together.

## Flows (v1)

Searchable item list (filters: All / Low stock / Not counted / On jobs) ·
item page (on hand, on jobs, reorder point, history) · check out to a
job · check in / returns · count · add/edit item · low-stock view ·
per-job view of what's out.
