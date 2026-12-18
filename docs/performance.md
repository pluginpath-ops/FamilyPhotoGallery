# Performance guide & decision log

How this app stays fast — especially on phones — what is eagerly loaded vs. lazy-loaded, and which tradeoffs and open items remain. New features should follow these rules; when a rule needs to change, update this file and record why in the [decision log](#decision-log).

For historical background and raw numbers from the December 2026 audit, see [docs/plans/perf-survey.md](plans/perf-survey.md).

---

## General strategy

- **Priority: runtime responsiveness over initial boot speed.** A second or two on cold start is acceptable if scrolling, tapping a photo, swiping in the lightbox, and repeat visits feel snappy.
- **No build step / no bundler.** Native ES modules served via `src/assets.js` under `/api/v/<version>/...` with one-year `immutable` caching and `<link rel="modulepreload">` hints for the static startup chain. Every module in `public/js/` must remain reachable from `app.js` (statically or via `import()`), enforced by `test/assets.test.mjs`.
- **Browser-side compute by default.** Face detection, JPEG rotation/re-encoding, perceptual hashing, and ZIP assembly run in the browser rather than on the Worker. Never pull those heavy compute modules into the startup static import graph.
- **Mobile-first rendering.** Phones have slower single-core JS CPUs and tighter GPU budgets than desktop Macs. Avoid main-thread scroll blockers, stacked live GPU blurs, forced synchronous layouts, and unbounded DOM trees.

---

## Key architectural decisions

### 1. What is eagerly loaded vs. lazy-loaded

| Category | Modules | Strategy | Why |
|---|---|---|---|
| **Core viewing & gallery** | `app.js`, `api.js`, `grid.js`, `ui.js`, `viewport.js`, `news.js`, `lib/windowing.js`, `lib/listcache.js`, `lib/photocache.js`, `lib/dates.js`, `lib/changelog-meta.js` | **Eager (preloaded)** | First screen and navigation must be immediate. |
| **Lightbox & inline photo editing** | `lightbox.js`, `editor.js`, `saving.js`, `savepill.js`, `collections.js`, `questions.js`, `requests.js`, `files.js`, `share.js`, `lib/faces.js`, `lib/pending.js` | **Eager (preloaded)** | Owner decision (2026-12-18): tapping a photo to view or edit metadata must feel instant, with no loading pause. |
| **Secondary pages** | `family-page.js` (Map & Family tree), `people-page.js`, `stories-page.js`, `bio-page.js`, `album-about.js`, `print-page.js`, `upload.js`, `admin-page.js`, `manage-page.js`, `more-page.js`, `alerts-page.js`, `access.js` | **Lazy (`later` in `app.js`)** | Only fetched when the user navigates to that route. |
| **About & What's New prose** | `about.js`, `changelog.js` (35 KB) | **Lazy (`later.aboutDialog`)** | Only `LATEST_CHANGE` and `CHANGELOG_START` live in `lib/changelog-meta.js` (~100 B) for the unread dot; full changelog loads when clicking ⓘ. |
| **Heavy action-only tools** | `faces.js` (33 KB), `imaging.js` (8 KB), `lib/jpeg.js` (11 KB), `lib/phash.js` (11 KB), `download.js` (9 KB), `face-api` models (12 MB) | **Lazy (`import()` on action)** | Only needed when rotating, downloading, scanning/naming faces, or running the 5 s delayed `fixCrops()`. |
| **Per-photo edit history** | `GET /api/photos/:id/history` | **Lazy (on `<details>` expand or rotate)** | `GET /api/photos/:id` returns only `history_count`; full rows and DOM `<li>`s load only when the user opens History (or rotates a photo). |

**Rule for future agents:** Before adding a static `import` to `app.js`, `grid.js`, `lightbox.js`, or `editor.js`, check whether the imported code is needed to *view* the gallery or lightbox. If it is only used on a button click, dialog, or secondary route, load it via dynamic `import()` and verify `test/assets.test.mjs` still passes.

### 2. Asset caching & boot pipeline
- **Versioned immutable JS & CSS (`src/assets.js`):** Both `/js/*.js` and `/app.css` are hashed into `/api/v/<version>/...` and served with `public, max-age=31536000, immutable`. Only `/` (HTML shell) is revalidated (`max-age=0, must-revalidate`) with a custom ETag covering `<version>` and site colours.
- **Instant cached grid paint:** `localStorage` (`lib/listcache.js`) persists `site`, `me`, `people`, `facets`, `collections`, and `listFormat`. IndexedDB (`lib/photocache.js`) holds the unfiltered photo list as one JSON string. On repeat loads, the grid paints from IndexedDB immediately without blocking on `/api/boot`, then reconciles against `bootRev` once `/api/boot` settles (skipping redundant `/api/rev` and `/api/admin/access/count` calls when already current).
- **Images (`/img/*`):** Verified by HMAC cookie only (no D1 query for signed-in members), served with `private, max-age=31536000, immutable` and ETag.

### 3. Mobile rendering, scrolling & DOM rules
- **Windowed grid (`grid.js`, `lib/windowing.js`):** Only rows within the viewport buffer (`max(1000px, 1.5 × vh)`) are mounted; off-screen rows are removed from the DOM.
- **Never attach non-passive `touchmove` listeners to grid tiles.** Keep normal scrolling 100% compositor-driven. Non-passive `touchmove` is attached to `window` only inside `Grid.beginDrag()` after a 450 ms long-press, and removed in `endDrag()`.
- **No `backdrop-filter: blur(...)` on sticky bars over scrolling photo grids.** Use translucent `color-mix(in srgb, var(--bg) 95–96%, transparent)` opacity overlays instead (`.top` and `.photos-head` in `public/app.css`).
- **Avoid per-comparison `localeCompare` with options.** Reuse a module-level `Intl.Collator` (e.g., `placeCollator` in `grid.js`).
- **Avoid repeated layout probes.** Cache heading heights per container width in `Grid.measureHeads()`.
- **Above-the-fold thumbnails:** Omit `loading="lazy"` and set `fetchPriority = "high"` on the first visible screenful; keep off-screen buffered rows `loading="lazy"`.

### 4. Database & API rules
- **Single-batch reads on hot paths:** `/api/boot` and `GET /api/photos/:id` combine their D1 queries into a single `db.batch()`.
- **Indexed filters:** Photo list filters use `p.id IN (SELECT photo_id FROM ...)` (not correlated `EXISTS`), backed by partial/filter indexes (`0031_filter_indexes.sql`).
- **Cached aggregate lists:** `people`, `facets`, and `collections` are invalidated on relevant writes and cached up to 6 hours in the `cached` table.
- **Bounded pagination for large tables:** `/api/faces/learn` is cursor-paged (`src/faces.js`), and `recropTodo` short-circuits via `recrop_n` vs `recrop_clean_n` settings.

---

## Open items & decisions to revisit

Items below are intentionally deferred or open. Revisit them when the stated trigger is hit.

| Status | Item | Context / Tradeoff | Trigger to revisit |
|---|---|---|---|
| **Open** | **Split `public/app.css` (152 KB raw / 33 KB gz)** | Now `immutable`-cached on repeat visits, so the network cost is paid only on cold load or deploy. Still parsed in full (~1,540 rules) on every boot, including CSS for Print, Admin, Family Map/Tree, Stories, Bios, and Upload. | Revisit if `app.css` approaches ~200 KB+ or if cold mobile FCP becomes noticeable; splitting out print/admin/family/stories stylesheets is straightforward. |
| **Open** | **Eager `editor.js` sub-dependencies (`files.js` 19 KB, `requests.js` 10 KB, `questions.js` 7 KB, `collections.js` 11 KB)** | Kept eager so lightbox info & editing feel instant (368 KB raw / 132 KB gz total startup JS across 42 modules). | Revisit if mobile cold startup time regresses past ~2 s; `files.js` (RAW attachment) and bulk-edit dialogs are the easiest next cuts without hurting viewing. |
| **Open** | **Worker cold-start `GET /` crawl (`src/assets.js`)** | On a cold Worker isolate, `crawl()` fetches and SHA-256-hashes all ~88 JS/CSS files via `env.ASSETS.fetch` (~80 ms local). Warm isolates serve in ~4 ms. | Revisit if cold-start TTFB is noticeable in Cloudflare Analytics; could be replaced with a tiny pre-deploy hash manifest or build-time version string if the zero-build-step rule is ever relaxed. |
| **Open** | **Cached `listcache` `structuredClone()` + `localStorage` write on every boot** | `showStored()` and `bootRequest1()` each `structuredClone()` `people`, `facets`, and `collections` and synchronously `JSON.stringify` them to `localStorage` (`~30 KB` at 240 people; `~150–200 KB` at 2,000 people). | Revisit if an archive exceeds ~1,000 people and `boot()` shows a main-thread spike; avoid redundant `structuredClone` when lists came back `null` (unchanged) from `/api/boot`. |
| **Open** | **Lazy-load `Lightbox` DOM construction** | `new Lightbox()` is called in `startApp()`, appending hidden DOM + a `ResizeObserver` before a photo is opened. Currently tiny cost and keeps first-tap instant. | Only revisit if startup DOM/layout profiling shows measurable overhead. |
| **Open** | **Map/Family view at very large trees (1,000+ people)** | Avatars already load lazily by visibility and screen size (`lib/avatars.js`), and SVG hit-testing uses nearest-centre lookup (`lib/hit.js`). | Revisit if a family tree exceeds ~500–1,000 visible nodes and SVG pan/zoom drops frames on mobile. |
| **Open** | **R2 orphan cleanup & storage growth** | Derived copies (`display`, `mid`, `thumb`, face crops) and replaced/purged photos have no automated R2 orphan sweep (`perf-survey.md` #13). Free tier (10 GB) is passed around ~3,500 photos (~$0.015/GB-mo after). | Revisit when a real site's R2 bucket grows noticeably larger than active photo bytes. |
| **Open** | **`computePeople` cover subqueries at 50k+ photos** | `people` is cached for 6 hours and invalidated on edits, which keeps monthly D1 reads low, but each rebuild still runs correlated cover subqueries per person (`perf-survey.md` #5). | Revisit if `computePeople` latency becomes noticeable on a 20k–50k photo archive; store a materialized `cover` column on `people`. |
| **Open** | **Real-device & Cloudflare production telemetry** | Local benchmarks use desktop Mac / `wrangler dev`. Real phone CPU throttling and Cloudflare D1/Worker analytics have not been systematically logged. | Check Cloudflare Worker/D1 analytics periodically and re-run `docs/plans/perf-survey-tools/` before major scale jumps. |

---

## Decision log

- **2026-12-18 (PR #122 — Mobile responsiveness pass):**
  - **Responsiveness > boot speed:** Owner confirmed willingness to accept 1–2 s cold boot if scrolling, lightbox, and repeat visits are snappy.
  - **Keep view + lightbox eager:** `grid.js`, `lightbox.js`, and core `editor.js` stay statically preloaded.
  - **Defer prose, history, and action-only tools:** Split `changelog.js` (35 KB) metadata into `lib/changelog-meta.js` and lazy-load `about.js`/`changelog.js`; lazy-load per-photo edit history via `GET /api/photos/:id/history`; lazy-load `faces.js`, `imaging.js`, `lib/jpeg.js`, `lib/phash.js`, and `download.js`.
  - **Opacity overlays over GPU blur:** Replaced `backdrop-filter: blur(10px)` on `.top` and `.photos-head` with 95%/96% opacity overlays to avoid mobile GPU blur passes during scrolling.
  - **Version `/app.css`:** Added `/app.css` to `src/assets.js` versioned `immutable` serving so repeat visits skip render-blocking CSS revalidation.
  - **Instant cached grid:** Persisted `listFormat` in `localStorage` so IndexedDB photos paint immediately before `/api/boot` resolves.
- **2026-12-11 – 2026-12-16 (Perf survey & PRs A–D):**
  - Windowed photo grid (`lib/windowing.js`), IndexedDB photo list cache (`lib/photocache.js`), `localStorage` boot list cache (`lib/listcache.js`), versioned JS modules (`src/assets.js`), filter indexes (`0031`), alert scan indexes (`0032`), cached R2 `file_sizes` (`0034`), light `/api/photos/copies` preload, viewport-gated Map avatars (`lib/avatars.js`), cursor-paged `/api/faces/learn`, and `recrop_n` short-circuit.
