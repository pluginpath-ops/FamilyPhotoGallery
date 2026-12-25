# Performance and waste survey (client, server, database, storage)

Status: **findings 1 to 12 are done** (see the next section). Finding 13 (storage) is open. The survey itself, below, is as written on 2026-12-11 and describes the code of that day.
Code surveyed: `main` at `a2f2159`, plus the open alerts PRs (#41 hourly sweep, #42 follows) at `fbcad4d`, which is what the dog site ran.
Tools and raw numbers: `docs/plans/perf-survey-tools/`.

## Where each finding stands (checked again 2026-12-24, `main` at `e54b1e0`)

Every finding was measured again on 50,000 seeded photos, 2,000 people and 200 browsers, through the real request handlers. Findings 1 to 12 had been fixed in December without this file being updated. What was left over is in the PRs in the third column, which are **open, not merged**, as this is written.

| # | Fixed in | What was left, and the PR for it |
|---|---|---|
| 1 | [48](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/48), [122](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/122) | The whole list is kept in the browser and catches up, but a *filtered* list came down again after any edit: [205](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/205) |
| 2 | [50](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/50) | Holds: 56 ms to first paint, at most 217 elements while scrolling. Every new grid was drawn twice: [190](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/190) |
| 3 | [48](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/48) | The race is gone. A reload after someone's change asked for the chips, albums and people twice: [204](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/204) |
| 4 | [49](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/49) | Filters use their indexes. The list was still sorted on the server for no reason: [205](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/205) |
| 5 | [49](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/49), [122](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/122) | Kept until an edit, but any edit cleared all of them: [198](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/198) |
| 6 | [47](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/47), [122](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/122) | Nothing: paged |
| 7 | [47](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/47) | One full look (90,177 rows) after a burst of uploads, then 4 rows. Not worth more |
| 8 | [53](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/53) | 33 pictures on opening the Map (was 561). It still builds about 13,000 elements at 2,000 people, see below |
| 9 | [53](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/53) | Nothing: one call, 3 trips to the database, 223 rows |
| 10 | [55](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/55) | Nothing: versioned addresses, pages loaded on first use |
| 11 | [54](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/54) | Nothing found |
| 12 | [54](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/54) | Nothing: fingerprints and upload batches answer a repeat from a few rows |
| 13 | | **Open.** No sweep for stored files that nothing uses |

The numbers that matter most now, at 50,000 photos:

| | 2026-12-24, `main` | with the open PRs |
|---|---|---|
| Next visit after someone corrects a caption: rows read | 862,570 | 621 |
| … after a place or tag | 862,570 | about 206,000 |
| … after a date or a person | 862,570 | about 417,000 |
| … what `/api/boot` sends a phone that was here before (caption) | 27 KB | 0.8 KB |
| An answer on Needs info: the list again | 2.9 MB of JSON, 132,982 rows | 0.1 KB, 59,557 rows |
| The whole list, first visit: rows read | 99,509 | 50,003 |
| Tiles built to show the first screen | twice each | once each |

The people list costs more than in the table under finding 5 (571,000 rows, not 352,000) because it gained a column since. The monthly estimates further down were not worked out again: they assume a rebuild every 5 minutes, which no longer happens.

**Still worth doing, none of it urgent:**

- The Map builds about 13,000 SVG elements at 2,000 people (two long tasks, 175 and 154 ms on a fast Mac). At 300 people it is 2,700, with no long task.
- The leaderboard reads about 120,000 rows each time it is worked out, at most every 5 minutes while someone looks at it.
- The counts on Needs info's choices read every photo (about 60,000 rows) with each answer.
- Not speed, but found on the way: after a plain reload, names at birth and other names were missing from search, the people pickers and Edit person, and saving there wiped them. Fixed in [208](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/208); [210](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/210) closes the other ways Edit person could blank something (open, below 198 in the stack).

## Summary

Nothing here is close to a Cloudflare bill. At 50 people and 50,000 photos my estimate is **about 2.7 billion D1 rows read a month (roughly 11% of the 25 billion included in Workers Paid)** and well under 1 million rows written. The real costs are **phone time and phone data**, and they grow with the photo count:

- every page load can download the **whole photo list**: 1.3 MB compressed at 50k photos;
- the gallery builds **one element per row of photos for the whole archive**: 25,000 at 50k, about 0.4 s on a fast Mac, so an estimated 1.5–2.5 s on a mid-range phone, repeated on every sort or filter change;
- the people **Map draws every avatar at once**.

Two items are **hard limits**, not just slowness:

- the faces "learn" endpoint runs out of memory at about 45,000 faces;
- quiet alert groups re-read the same events every hour, so that cost keeps growing.

Several filters read the whole photos table when an index would do. Two cached lists are rebuilt every 5 minutes, and that is the largest item in D1 reads.

## Ranked findings

Impact is for a 50-person, 50k-photo family. Effort: S = an hour or two, M = a day, L = several days. Rows are D1 `rows_read` measured on a seeded local D1 (see Method).

| # | Finding | Impact | Effort |
|---|---|---|---|
| 1 | Whole photo list per load; any edit invalidates it for everyone | High | M |
| 2 | Gallery builds every row of the archive; tiles never released | High | M–L |
| 3 | Boot race: an extra `/api/changes?since=0`, a second list and a second full render | Medium | S |
| 4 | Person, tag, album, group, star and branch filters scan every photo | Medium | S |
| 5 | People and facets lists rebuilt every 5 minutes (largest D1 read item) | Medium | S |
| 6 | `/api/faces/learn?after=0` runs out of memory at about 45k faces | High (failure) | M |
| 7 | Face recrop check counts every face on every uploader's visit | Medium | S |
| 8 | Map/Family view loads every avatar at once, often full thumbnails | Medium–High | S–M |
| 9 | Opening a photo makes 3 full detail calls (~36 queries, 6 R2 HEADs) | Medium | S–M |
| 10 | 52 JS modules loaded eagerly and revalidated on every load | Low–Medium | M |
| 11 | Alert sweep: quiet groups re-read events; admin scan; sequential | Low now, grows | S–M |
| 12 | Smaller items (fingerprints, upload-batches, login prune, event dedupe, device counts) | Low | S |
| 13 | Storage: derived copies, HEIC doubles, no orphan sweep | Low | S |

### 1. The whole photo list on every gallery load, invalidated by any edit anywhere

- **Evidence:**
  - `GET /api/photos` returns every matching photo in one JSON array: 135 B per photo on the dog site, 131–142 B in the seeded data.
  - At 50k photos it is **6.5 MB of JSON**: 1.59 MB gzip, 0.92 MB brotli (measured with `gzip -9` and `brotli`). In the browser it arrived as 1.31 MB over the wire.
  - It reads **99,506 rows** for the default date order: a full scan plus a temp B-tree sort. The `sort=added` order reads 50,000.
  - The ETag is `r3-<global rev>-…`, so a single edit, star or upload by anyone makes every browser's next gallery load re-download the full list for every filter.
  - Only the tab that made the change patches itself through `/api/changes`.
- **Where:** `src/photos.js` `listPhotos`; `public/js/app.js` `loadList`.
- **Scale:** 5k photos: about 160 KB brotli. 50k: 0.9–1.6 MB. Every visit after any family activity pays it again.
- **Suggested fix:** keep the unfiltered list in the browser (IndexedDB), keyed by rev. On boot, ask `/api/changes?since=<held rev>`, an endpoint that already exists and uses `photos_rev` (5 rows read). Fetch the full list only when the gap is large. Filtered views could filter that local copy, or keep using the server for search and rules.

### 2. The gallery builds one row element for the whole archive, and tiles are never released

- **Evidence (Chrome, 375×812 viewport, 50k-photo seed, Apple-silicon Mac, no CPU throttling):**
  - A re-render after a sort change takes **365–391 ms** and makes **24,756 `.row` divs** (25,010 elements).
  - Each row is observed by an IntersectionObserver.
  - The same full rebuild runs on every sort or filter change and on every width change (the ResizeObserver fires on phone rotation).
  - After scrolling 148 screens, **1,722 tiles** (each with its own `<img>` and four listeners) were still in the DOM: filled rows are never emptied.
  - Phone estimate: a mid-range Android is typically 4–6× slower than this Mac, so about **1.5–2.5 s of blocked main thread per gallery render at 50k** (estimate, not measured on a phone).
  - At 5k photos it is about a tenth of that.
- **Where:** `public/js/grid.js` `render`, `fill`, `tile`.
- **Suggested fix:** virtualize. The row layout (`layout()`) is already computed in JS, so keep only the sections and rows within a few screens of the viewport and use spacers for the rest. Empty rows that leave the IO margin. A cheaper first step is `content-visibility: auto` with `contain-intrinsic-size` per section.

### 3. Boot race: an extra changes call, a second list and a second full render

- **Evidence:**
  - On a cold first load at 50k, `poll()` ran at 431 ms, while `/api/photos` was still downloading, with `state.rev = 0`.
  - That fetched `/api/changes?since=0`: 500 rows, 65 KB.
  - Because 500 is not under 500, the app cleared `listKey` and loaded the list again (a 304 this time), then rendered the whole grid a second time.
  - It also refreshed facets, collections and people (three 304s).
  - It happens whenever the list is slower than `/api/boot` plus `/api/rev`, which is the normal case on a phone with a big archive.
- **Where:** `public/js/app.js` `boot()`, which calls `poll()`, and `loadList()`, which is the only place that sets `state.rev`.
- **Suggested fix:** return `rev` in `/api/boot` and set `state.rev` from it, or have `poll()` wait for the first list.

### 4. Filters that read every photo instead of using the index

- **Evidence:** `rows_read` at 5k / 50k photos:

  | Filter | 5k | 50k | Plan |
  |---|---|---|---|
  | `person=1` | 5,060 | 50,001 | `SCAN p` + `EXISTS` |
  | `tag=dog` | 5,028 | 50,196 | `SCAN p` |
  | `starred=any` | 5,001 | 50,001 | `SCAN p` |
  | `/api/photos/count?person=1` | 5,030 | 50,000 | `SCAN p` |
  | FTS search, for comparison | 44 | 396 | index |
  | `place=`, for comparison | 23 | 199 | index |

  - The correlated `EXISTS (… WHERE pp.photo_id = p.id AND pp.person_id = ?)` form makes SQLite walk photos and probe `photo_people`. It never uses `photo_people_person`.
  - The same applies to `album`, `group`, the rule branches (`json_each`), `starred=me`, `down=me` and `asked=answered`.
  - The Family page calls `/api/photos/count?<rule>` per branch it shows (`family-page.js` `countOf`), and each of those is a full scan.
- **Where:** `src/photos.js` `filters()`.
- **Suggested fix:** use `p.id IN (SELECT photo_id FROM photo_people WHERE person_id = ?)`, and the same pattern with `photo_tags.tag`, `album_photos` and `stars.who`. For an AND of persons, use `INTERSECT` or one `IN` per person. Check each with `EXPLAIN QUERY PLAN`. Column flags (`stars > 0`, `downs > 0`, `requests > 0`) could get partial indexes if those views get used.

### 5. People and facets lists rebuilt every 5 minutes: the largest D1 read item

- **Evidence:**

  | List | 5k | 50k (2,000 people) |
  |---|---|---|
  | `computePeople` | 27,881 rows | **352,522 rows**, 150 KB |
  | `computeFacets` (4 queries) | ~27,600 rows | ~274,000 rows |
  | `computeCollections` | 15,000 rows | 15,000 rows |

  - `/api/boot` recomputes any list older than its TTL: 5 minutes for people and facets, 10 for collections.
  - In a family where visits are minutes apart, nearly every boot pays it.
  - Photo edits forget `facets` but **not `people`**, so photo counts per person rely on the TTL (`src/edits.js:263`).
- **Estimate (50 people, 50k):** roughly 3,600 recomputes a month × 0.64 M rows ≈ **2.3 B rows/month**, about 85% of my total estimate.
- **Suggested fix:** forget `people` in the same batch as photo people-edits, uploads, deletes and restores (facets already works this way), then raise the TTLs to hours. Separately, `computePeople`'s three correlated cover subqueries per person could become a stored `cover` that is updated on change.

### 6. `/api/faces/learn?after=0` runs out of memory at about 45k faces

- **Evidence:**
  - One `json_group_array` of every face with its 128-float embedding as hex: **4.7 MB at 9k faces**. At 45k faces the local D1 returned `SQLITE_NOMEM`.
  - Even with `after=max` (no descriptors) it reads 90k rows and returns 2 MB.
  - Any browser without the descriptors cached (a new device, cleared storage) asks with `after=0`.
- **Where:** `src/faces.js` `learnData`.
- **Suggested fix:** page it by face id (for example 2,000 per page), and send descriptors as base64 (25% smaller than hex) or binary. Production D1 has its own result-size limits, so test the real limit on the dog site with a generated face set before the family reaches it.

### 7. Face recrop check on every visit by every uploader

- **Evidence:**
  - `fixCrops()` runs 5 s after every boot for upload-capable browsers.
  - `GET /api/faces/recrop` does a `COUNT(DISTINCT f.photo_id)` over every face: **9,004 rows at 5k, 90,172 at 50k**.
  - This runs even when nothing needs recropping, because `remaining` is computed unconditionally.
- **Where:** `public/js/app.js:753`, `src/faces.js` `recropTodo`.
- **Suggested fix:**
  - Drop the count when the list query returns nothing (the client only loops on `photos.length`).
  - Or keep a "recrop needed" counter in `cached`, bumped on rotate.
  - Or call it only after this browser rotated something.

### 8. Map/Family view loads every avatar at once, often a full thumbnail

- **Evidence:**
  - SVG `<image loading="lazy">` is not a thing: `loading` only works on HTML `<img>`. Every person with a cover loads immediately.
  - At 2,000 people: **561 image requests on opening Map**, 14,201 SVG nodes, 1.56 s to draw on the Mac.
  - On the dog site **all 26 covers are full 640×480 thumbnails (avg 35 KB)**, about 0.9 MB for 30-px circles, because no face is named yet.
  - At 2,000 people with roughly half using thumbnails, that would be roughly 5–12 MB per Map visit on a phone (estimate).
  - `/api/family` is 255 KB decoded, 38 KB gzip, at 2,000 people.
- **Where:** `public/js/family-page.js:158` and `:267`; covers come from `computePeople` (falls back to `thumb_key`).
- **Suggested fix:**
  - Draw avatars only for nodes in view and above a zoom threshold.
  - Prefer face crops (`f/`, small).
  - For people with only a thumbnail, cut and store a small square avatar once (the face-crop pipeline already does this) instead of the 640-px thumb.

### 9. Opening one photo costs 3 detail calls, ~36 queries and 6 R2 HEADs

- **Evidence:**
  - Opening a photo fetched `/api/photos/<id>` for it and both neighbours (`lightbox.js:353` preloads neighbours' details and their mid image).
  - Each call runs **12 D1 queries in `Promise.all`** (separate round trips, not one `batch`) and **2 R2 `head()`** calls to show download sizes.
  - Measured: 3 × ~5.3 KB JSON, 3 mid images (~110 KB each on the dog site), plus 7–13 strip thumbnails (~46 KB each).
  - Rows read per photo are small (≈140 at 5k, ≈200 at 50k; all indexed). The cost is round trips and R2 Class B operations.
  - Phone data for the first open is about **0.6–0.9 MB**.
- **Where:** `src/photos.js` `getPhoto`; `public/js/lightbox.js`.
- **Suggested fix:**
  - Store `display_bytes` and `mid_bytes` columns at upload (no HEADs).
  - Run the 10 SQL statements as one `db.batch`.
  - Preload only the neighbours' mid image (the list row already has the thumb hash; the mid key would need to be in the row or a light endpoint), and load their details on arrival.
  - Load the strip thumbnails lazily.

### 10. 52 JS modules loaded eagerly and revalidated on every load

- **Evidence:**
  - 52 modules, 670 KB raw, about 190 KB compressed, in a 4-deep import waterfall (html → app.js → 27 → 22 → 2).
  - This includes `upload.js` (745 lines), the editor, admin pages, family import with `gedcom.js` (26 KB) and the alerts pages, loaded for every visitor including view-only ones.
  - All static files are `cache-control: public, max-age=0, must-revalidate`, so each page load sends **~54 conditional requests**.
  - They are edge HITs, free and not Worker invocations. On a phone at 100–300 ms RTT the waterfall still costs several round trips.
  - `face-api` (1.3 MB + 12 MB of models) and `client-zip` are already dynamically imported (good).
- **Suggested fix:**
  - `import()` the pages not needed for the first screen (upload, admin, family import, alerts, editor until first edit).
  - Later, versioned file names with a long `max-age`, or let the service worker serve a versioned shell.

### 11. Alert sweep (PR #41/#42): quiet groups re-read events, plus an admin scan

- **Evidence (per hourly run, alerts on):**
  - Cursors move **only when a message is sent** (`sweep.js`). A group that has nothing to hear re-reads every tag, ask and answer event since its cursor on every run, up to 2,000 per query and up to ~4 queries per group. Rows read grow with family activity until a mail goes out or the 60-day prune.
  - Measured: tag events from cursor 0 over 5k events read 4,000 rows; from the end of the cursor, 6–10 rows.
  - Groups with nothing new are evaluated every hour, because a never-alerted group skips the debounce.
  - `linkIndex` reads all relations once per run: 2,073 rows at 300 people, 13,971 at 2,000. That is fine.
  - Each admin group runs `COUNT(*) FROM photos WHERE delete_flagged_by IS NOT NULL … AND updated_at > ?`, a **full photos scan** (5,000 / 50,000 rows).
  - About 10–15 sequential D1 round trips per group, so ~500–750 per run at 50 groups (wall time maybe 5–15 s; not measured).
  - With alerts off a run costs one settings read.
- **Estimate:** 5 groups / 5k photos ≈ 8k rows per run ≈ 6 M a month. 50 groups / 50k ≈ 120k–500k per run ≈ 90–360 M a month. Writes: `alerts_last_run` once per run (720 a month) plus `alert_state` on sends.
- **Suggested fix:**
  - Keep a separate "examined up to" cursor that advances on "nothing" runs. Careful with tags that are skipped only because they are still provisional; keep those or re-check them.
  - Add a partial index `photos(updated_at) WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL`, or reuse the `flagged` cached count.
  - Batch each group's reads.

### 12. Smaller items

- **`/api/dupes/fingerprints`** runs the full scan (50,000 rows, 1.4 MB) *before* comparing the ETag, so a 304 costs as much as a 200. Only the dupes page calls it. `src/dupes.js:40`.
- **`/api/upload-batches`** does a `GROUP BY` over every photo with a batch: about 2×N rows (100k at 50k) and up to MBs if there are many batches. It only runs on the two upload orders and the ETag is checked first (good). It could live in `cached`.
- **Failed login:** `DELETE FROM login_attempts WHERE at < ?` scans the whole table on every wrong password (the index is `(ip, at)`). The table is kept to one day by that same prune, so this is bounded. `src/auth.js`.
- **`recordEvent` dedupe** (`alertevents.js`) reads all events of that kind (2,500 rows at 5k events) to find one in the last minute. Bounded by the 60-day prune. Searching from the newest id down would read a handful.
- **`adminWaiting`** counts devices by status without an index: 400 rows at 200 devices. Fine.
- **`/api/boot` for an admin** adds `adminWaiting`, and every `poll()` (after any own change) calls `/api/admin/access/count` too. Both are cheap.

### 13. Storage

- **R2 on the dog site (39 photos):** originals 94.9 MB (2.4 MB average); derived copies 23.6 MB (**+25%**):
  - display 2048-px: 17.1 MB (440 KB average);
  - mid: 4.65 MB (119 KB);
  - thumbnails: 1.81 MB (46 KB).

  The display copy is 3.7× the mid copy but is only used for zoom, large screens and HD. It is still worth keeping (needed for zoom).
- **HEIC uploads** keep the HEIC source *and* the converted JPEG original (`source_key`), roughly double for iPhone photos.
- **Old copies kept on purpose:** rotations and replacements keep the old copies (for undo) until the photo is purged. That is the intended design.
- **No orphan sweep.** Blobs PUT by an upload that never reaches `POST /api/photos` (closed tab, failed register) stay in R2 forever. I did not list the bucket, so the count is unknown. A read-only audit script would settle it: list R2 keys and diff against all `*_key` columns, edit-history keys and face crops.
- **D1 at 50k photos:** the database is 114 MB.
  - Largest table: `faces` at 31 MB (512-byte embeddings).
  - `edits`: 15.6 MB plus 18.6 MB for its four indexes.
  - `photos`: 24.5 MB with 11 indexes.

  All far below the 10 GB D1 limit. A typical single-field edit writes **12–20 rows** across the edit row, photo row, indexes, FTS and rev (measured).
- **Unbounded but expected:** `edits` (the audit log) and `devices` (one row per browser, including smoke tests; each sign-in without a cookie adds one).
- **Pruned:**
  - `alert_events`: 60 days.
  - `login_attempts`: one day, pruned on the next wrong password; `alertsent:*` rows daily.
  - `share_claims`, pairing codes and email links: daily.
  - `device_visits`: one row per device.

## Looks fine (checked)

- **Images** (`/img/*`) are checked by cookie signature only (no D1). They are sent with `private, max-age=31536000, immutable` and an ETag, and a repeat answers 304 without touching R2 (measured 31 ms). Thumbnails are 480 px tall at quality 0.7 (~46 KB), about right for 3× phone tiles. Tiles use `loading="lazy"` plus an IntersectionObserver 1,200 px margin, which works out to **~11.6 tiles and ~530 KB of thumbnails per phone screen** scrolled.
- **The lightbox shows the ~110 KB mid copy first**, not the 440 KB display copy.
- **`/api/photos` and `/api/upload-batches` check the ETag before querying**, so a 304 is 2 rows. On the dog site: list 77 ms, 304 in 69 ms.
- **`/api/boot` is one request.** Lists the browser already holds come back as `null`: 472–581 B instead of 4.7 KB on the dog site, and 23.5 KB transfer / 158 KB decoded at 2,000 people when fresh.
- **No background polling.** `/api/rev` is checked only after a change made in this tab. The visit ping is at most once per 5 minutes and only on a real foreground. `devices.last_seen` is written at most once per 10 minutes per device, and `share_links.last_used` likewise. The access-request screen polls every 15 s only while it is open.
- **Indexed paths:** `/api/changes` (5 rows), FTS search (396 rows at 50k), `place=`, the "uploaded/taken around" strips (40 and 153 rows via the PK and the `photos_taken_order` partial index), `requireDevice` (2 rows), `checkRate` (5 rows), login rate check, boot's batch (3 + 1 rows), photo detail queries (1–7 rows each).
- **Static files** are brotli, edge cache HIT, and never reach the Worker except `/`. The service worker caches nothing and only handles the Share-Sheet POST: no overhead.
- **face-api and its 12 MB of models load only when scanning faces** (dynamic import).
- **Hourly cron with alerts off** costs one settings read per run. The daily cleanups are small.
- **Writes on hot paths** are modest: a visit upsert is 1 row (0 within 5 minutes), last_seen 1 row, an edit 12–20 rows.
- **Listeners:** the Grid disconnects its observers on `destroy()`, and the old grid is destroyed before a new one. The Lightbox is a singleton (its window listeners are added once). The family page and access screen remove their listeners. I found no listener leak in the code I read. I did not run a heap profile.

## Monthly estimates

Assumptions:

- **5-person family:** 5k photos, 300 people, ~10 browsers, 5 alert groups.
- **50-person family:** 50k photos, 2,000 people, ~100 browsers, 50 alert groups.
- Each person: 3 page loads, 2 gallery list loads (half of them 304s) and 10 photo opens a day.
- The family: 20 or 200 edits a day; 200 or 2,000 uploads a month.
- Cloudflare allowances are from memory; check the current pricing pages. Workers Paid includes 25 B D1 rows read, 50 M rows written and 10 M Worker requests a month. R2 free tier: 1 M Class A and 10 M Class B operations a month; egress is free.

| | 5-person, 5k photos | 50-person, 50k photos |
|---|---|---|
| D1 rows read: gallery lists | ~1.5 M | ~150 M |
| D1 rows read: recrop checks (#7) | ~1.6 M | ~160 M |
| D1 rows read: people/facets/collections rebuilds (#5) | ~30 M | ~2.3 B |
| D1 rows read: photo opens | ~0.6 M | ~10 M |
| D1 rows read: hourly sweep (alerts on) | ~6 M | ~90–360 M |
| **D1 rows read, total** | **~40 M (0.2% of included)** | **~2.7–3 B (~11–12%)** |
| D1 rows written | ~15–25 k | ~150–300 k |
| R2 Class B (thumbnail first views, 2 HEADs + mid per open) | ~20 k | ~0.5–1 M |
| R2 Class A (5 PUTs per upload) | ~1 k | ~10 k |
| Worker requests (API + every `/img`) | ~50 k | ~1 M |
| R2 storage per 1,000 photos | ~3 GB (originals 2.4 GB + 25%) | same |

What changes the picture:

- Fixing #5 and #7 removes about 90% of reads at the large size. Fixing #4 matters for filter-heavy use.
- Storage passes the 10 GB R2 free tier at about **3,500 photos**, at the dog site's 2.4 MB average original. Expect about $0.015 per GB-month after that. This is the one item that becomes a real (small) bill: about $2 a month at 50k photos (~150 GB).

## Method (to repeat)

All scripts are in `docs/plans/perf-survey-tools/`.

1. **Dog site, scripted** (`measure.mjs <out.json>`, Node 22):
   - Signs in once with the contributor password, read from the passwords file. **That adds one device row**, as any new browser does; there were two runs, so two rows. Everything else is GETs, plus HTTP Range-less image GETs whose bodies are cancelled after the headers.
   - Records status, decoded bytes, encoding, cache headers and timing for the static files, the boot sequence, the lists, one photo, its image copies and the content-length of every copy of every photo.
   - **Not done on the dog site:** `POST /api/visit`, any edit, upload or alerts call.
   - Note: the dog site serves the gallery to anyone without a password (view mode is public), so most GETs work signed out too.
2. **Seeded local D1:**
   - `gen-seed.mjs <photos> <people> <devices>` generates SQL: photos with dates, places, tags and people, `photo_people`, `photo_tags`, FTS rows, 0–2 faces per photo with 512-byte embeddings, 3 edits per photo, a random family tree (2 parents per person plus partners), albums, alert prefs and confirmed emails for a third of devices, one rule follow each, 5k alert events.
   - Applied with the PR #42 migrations (0001–0029) through `wrangler d1 migrations apply --local` and `d1 execute --local --file`, at 5k/300/30 and 50k/2,000/200.
3. **Rows read and plans:**
   - `qw.js` is a tiny Worker that runs posted SQL through the D1 binding and returns `meta.rows_read` / `rows_written` and `EXPLAIN QUERY PLAN`. Run it with `wrangler dev -c <config> --persist-to <dir>`.
   - `queries.mjs s|l` runs the hot SQL copied from `src/`. `w.mjs` and `r.mjs` cover the write paths, recrop, fingerprints and learn.
   - Raw output: `q-s.jsonl`, `q-l.jsonl`.
4. **Browser:**
   - The PR #42 code ran under `wrangler dev` against the 50k seed. It had local test secrets and an empty R2, so image bytes come from the dog site.
   - Chrome in the Claude app's browser pane at a 375×812 mobile viewport, measured with the Resource Timing, Long Animation Frame and DOM APIs. Call `performance.setResourceTimingBufferSize(10000)` first: the default 250 entries fill up while scrolling.

## What I could not measure

- **Real phones.** No phone was used and no CPU throttling was available. Phone timings are estimates of 4–6× the Mac's.
- **Production Cloudflare counters:** D1 analytics, Worker CPU ms and R2 operation counts. The **owner's dashboard for the real site** would confirm or replace the monthly estimates. Reading those numbers there changes nothing and is the best next measurement; whether to do it is the owner's call.
- **The real family site.** Not touched, so its photo count, people and tree shape, cover mix and batch count are unknown. My seed has one upload batch per ~200 photos by id, but random batch ids per photo. That makes `upload-batches` and the upload-order headings unrealistically large; I ignored those numbers.
- **The sweep's wall time and mail sending:** it was not run end to end.
- **R2 orphans:** the bucket was not listed.
- **Memory on phones and heap growth over a long session:** not profiled.
- **Production D1's result-size limit** for finding #6. Locally it was `SQLITE_NOMEM`; production may fail earlier or differently.
