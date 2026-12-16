# FamilyPhotoGallery vs Immich (and its ecosystem): an honest comparison

Status: **research only.** No code, config, branch, PR, deploy or live-site change was made. Written 2026-12-14 against `main` at `9b9ad0e`.
Method: our side from the repo (README, `public/js/changelog.js`, `docs/`, the GitHub issue list (#1–#45), migrations, code). Immich's side from primary sources fetched on 2026-12-14: the GitHub README, the docs source in `docs/docs/` on `main`, the GitHub releases and repo API, `immich.app/roadmap`, and the READMEs of the companion projects. Third-party reviews are used only where marked. Numbered `[S#]` references point to the Sources list at the end.
Things I could not verify are in **§9**. Please read that before quoting any number from this document.

---

## 1. Verdict (short)

1. **Immich covers the *category* completely and is far ahead of us on almost every capability.** It has native mobile apps with background backup, video, RAW, CLIP smart search, OCR, a global map, memories, server-side ML face recognition, external libraries, partner/shared-person sharing, public links, OAuth, an API, a plugin/workflow system, ~120k GitHub stars and a paid ~10-person team [S1][S2][S3][S25]. If the question is "does a self-hosted Google Photos replacement already exist?", yes, and it is not close.
2. **We are not a worse Immich; we are a different thing.** What Immich cannot offer by design is: no server at all (Cloudflare Worker + D1 + R2), a no-accounts access model (cookie devices, owner approval, sync groups), a public-by-default site that grandparents can open from a link with no VPN or reverse proxy, and a workflow built around **curating old, scanned, undated photos together**: fuzzy dates ("c. 1965"), "Needs info" questions and better-copy requests, metadata written back into every download, and a family tree wired to the photo filters. I found nothing equivalent to those in Immich's docs or its extension list (see §9 for how hard I looked).
3. **That niche is real but small, and it is already being approached by others.** Two open-source projects sit on the *genealogy + photos* edge today: Treemich (a genealogy layer that optionally imports from Immich) and Parenthèse (a family tree with photos shared by link and password, with no accounts, written mostly with Claude Code) [S19][S20]. Neither is a photo archive with our workflow, but nobody should assume the family-tree angle is unoccupied.
4. **Our honest weak spots**: no video (issue #7 open), no native phone backup (Share Sheet only; the iOS Shortcut has never been run on a phone per the README), no content/OCR search, no geographic map, one maintainer with a ~2-week-old git history, a face stack (face-api in the browser) that is older tech than Immich's server models, and a hosting bill that is *not* zero once archives pass ~100 GB (and R2 storage is getting 23% dearer).
5. **Recommendation in one line:** keep investing, but stop describing it as "an Immich alternative". Position it as *"the family's shared notebook for old photos"*, borrow the cheap, delightful Immich ideas that use data we already hold (ages, birthdays, on-this-day, expiring links, slideshow), and do **not** chase server-ML features.

---

## 2. Who each one is for

| | FamilyPhotoGallery | Immich |
|---|---|---|
| Real target user | A **family archivist** digitising prints/slides (and adding phone photos) who wants the extended family to *help identify and caption* them, and who is comfortable running one `wrangler deploy` once. Readers: aunts, grandparents, cousins, on any browser, no installs, no accounts. | A **self-hoster** replacing Google/iCloud Photos for their own phone camera roll(s), with Docker, a ≥6 GB RAM box and a backup plan [S4]. Family members get accounts or links. |
| Core data | Scans + phone photos, dated loosely, curated by many people | Camera-roll photos and videos with reliable EXIF, one library per user |
| Core loop | Browse → "Who? When? Where?" → ask the family for help → answer → tree grows | Auto-backup → timeline → search/memories → share |
| Who it fails | Anyone with lots of video, anyone who wants phone auto-backup, anyone who wants "find the photo of the beach with a red umbrella" | Anyone without a server, anyone whose relatives won't make accounts, anyone whose photos are mostly undated scans needing collaborative annotation |

**Be honest about our "no-install" claim:** the *viewers* need nothing, but the *owner* still needs Node, `wrangler`, a Cloudflare account with a card on file (R2 asks for one), D1 migrations and secrets (README, "Set up your own site"). That is similar in difficulty to `docker compose up`. So the self-deploy audience is technical hobbyists, just like Immich's. The difference is what happens after setup (nothing to patch, no box to keep on), not how hard setup is.

---

## 3. Feature inventory of our app (from the repo)

Grouped as asked. "Open" means an open GitHub issue or a README "not done yet".

- **Upload and storage:** drag/drop/folder upload of JPEG, HEIC, PNG, GIF, WebP, AVIF; everything heavy (EXIF strip, 2048 px / 1024 px / 480 px-tall copies, perceptual fingerprints) is done **in the uploading browser**; originals kept untouched in R2; HEIC→JPEG is the one Worker-side conversion (Cloudflare Images binding). Content-hash and look-alike (pHash+dHash) duplicate detection at upload with side-by-side review. Camera date/GPS optional and editable; "replace with a better copy" keeps id/history. Lightroom-oriented (raw filename recorded). Videos/Live Photos not supported (issue #7); RAW attach is issue #8.
- **Browse/search/filter:** virtualised grid (50k-photo-tested per the perf survey), sort by shuffle/date/upload/place/people, decade jumps, FTS5 text search, fuzzy date parsing ("summer 1978", "late 70s") and when-filters ("Christmas in the 80s"), filters for person (any/all), group, album, place, stars, uploader, upload recency, "needs info", requests, thumbs-down. "Taken/uploaded around then". Albums, personal stars, "nobody needs this" votes.
- **Faces/people:** face-api (TensorFlow.js) in the browser, grouping + suggestions that learn from confirmed names (README: ~95% right on a 303-named-face test archive), "not this person", pin-a-person-without-a-face, merge duplicates, aliases, people groups, leaderboard. No server-side ML.
- **Family tree:** relations table (parent/partner/friend with kinds and dates), interactive Map and Family view (SVG), GEDCOM 5.5.1/7 import and 5.5.1 export, **select-by-branch** filters ("Jill and descendants") that resolve server-side and drive gallery filters, saved rules as people groups, and alerts that follow a rule. (Issue #20 still open for the line view.)
- **Maps:** the "Map" in the app is the **family-tree map**, not a geographic map. Place is free text plus optional city/state/country; lat/lng are stored when kept and written to downloads, but **there is no geographic map view** (I found no map library or tile source in `public/js`).
- **Sharing:** revocable view-only links (no password inside, no expiry), "site public/view only" mode, ZIP/individual downloads with EXIF+XMP (incl. MWG face regions) written in, `metadata.json/csv`.
- **Access model:** no accounts. Cookie-bound *devices*; family password or "Request access" with admin approval at View-only / Family / Contributor; admin by admin password on a browser; per-device trust, block, undo-everything-by-a-device, provisional edits awaiting approval; **device sync groups** (pairing code, ≤8 browsers) so one person's phone/laptop count as one; optional encrypted email for alerts.
- **Admin:** device management, access requests, trash (nothing deleted until emptied), full append-only edit log with per-edit/per-save/per-import undo, duplicates review, phone-copy regeneration, face re-check, library export, search reindex, GEDCOM import/export.
- **Alerts:** email digest (new photos, tags, follows, answers, asks) and quick admin security alerts, off by default, hourly cron sweep, debounce, unsubscribe, one-click headers, preview/dry-run.
- **Privacy model:** metadata stripped client-side before upload; face detection in the browser; no third-party services; view-only links see no names; Viewers don't get face scan (latest `viewer-face-lockdown`, #58).
- **Hosting/cost model:** Cloudflare only; README claims it "usually stays inside the free tier"; Workers Paid ($5/mo) needed to email family; R2 free 10 GB then per-GB.
- **Mobile/share-sheet:** Android PWA with Web Share Target; iOS signed Shortcut + share codes. No native app, no background backup, no auto-upload.
- **Slideshow/display:** nothing built. A viewer HD toggle exists. Decision 2026-12-13: only a token + kiosk slideshow page is wanted "someday"; casting maybe later; frames/Nest/Echo shelved (project memory).
- **Build/maturity:** MIT; ~15.9k lines of JS (src 7.1k + public 8.8k) plus tests; 35 migrations; git history starts 2026-12-02 (268 commits). Single owner built with Claude sessions. Open backlog: OAuth/OIDC (#5), push alerts (#6), HEIC videos (#7), RAW (#8), incremental off-site backup (#9), dark mode (#3), voice pass (#23), pledges (#16).

---

## 4. What Immich is (primary-source summary)

- **What:** "High performance self-hosted photo and video management solution", AGPL-3.0, created 2022-02-03, **121k stars, 7.9k forks, 646 open issues**, last push 2026-12-13 [S2]. Backed by FUTO with a paid team that grew to ~10 people; the team says there are no paywalled features and sells optional "product keys" [S11][S12 (secondary, matches team post)].
- **Release cadence:** v3.0.0 2026-07-02, 3.1 (07-29), 3.2 (09-10), 3.3 (10-07), 3.4.0 (11-10), 3.4.2 (11-18), **v4.0.0-rc.0/rc.1 2026-12-04/07** [S3]. Majors bring breaking changes (v3 dropped pgvecto.rs, raised ML CPU baseline to x86-64-v2, changed API endpoints that break third-party tools) [S3][S4]. That cadence is great for users, but it is the main compatibility risk for anything integrating with it.
- **Architecture/hosting:** Docker Compose: server, machine-learning container, Postgres (VectorChord for vector search); the docs also describe background job queues and workers. **Min 6 GB RAM (8 recommended), 2 cores (4 recommended)**, Postgres on local SSD (1–3 GB), Linux strongly preferred; 4 GB boxes must disable ML; thumbnails/transcodes add 10–20% to library size [S4]. Remote ML container can run on another machine [S9]. Never forward the port straight to the internet; use VPN/reverse proxy/tunnel [S10].
- **Features (README matrix and docs):** mobile + web upload, **auto/background backup**, selective album backup, checksum dedupe, multi-user, albums + shared albums, partner sharing (whole library one-way), **public links** (expiry, password, allow-upload option, random URL), OAuth, API keys, RAW, Live/Motion photos, 360°, user-defined storage structure, archive/favourites, **global map**, **facial recognition (DBSCAN-style clustering on server embeddings, merge, birth date → age shown in photo, hide, favourite)**, **memories (x years ago)**, offline (mobile), read-only gallery, stacks, tags (hierarchical, XMP/IPTC read-write), folder view, locked folder (PIN), Chromecast (experimental, web only) [S1][S5–S8][S13–S15].
- **Search:** metadata + **CLIP contextual search** + people + **OCR** + location + tags + camera + rating, in Postgres [S7].
- **Duplicates:** ML-based "Review duplicates" utility with metadata merge on keep [S8].
- **External libraries:** index existing folders in place; metadata added in Immich is not written back to the files and is lost if the file moves (their own caveat) [S6].
- **Recent roadmap (shipped):** v3.3.0 **shared people** between users in a "cluster group" (name + birth date editable by both) and **birthday memories**; ML v2 models; **v3.0.0 Workflows (preview)**: trigger→filter→action chains with a visual/JSON editor, built on a WebAssembly (Extism) plugin SDK (the SDK detail is from a secondary source, S18); v3.4 adds OCR-triggered workflows. **Planned ("Soon™"):** better sharing, **user groups**, chunked uploads, auto-stacking, smart memories, smart albums, iCloud import, reverse geocoding v2 [S3][S16][S17].
- **Maturity read:** hugely active, funded, large community. It has also had real data-affecting upgrade notes ("always follow 3-2-1", backup before upgrade, "release candidate" channels) [S1][S3].

### 4.1 Ecosystem (notable extensions and companions)

All stars/dates from the GitHub API on 2026-12-14 [S21]. These are **third-party**, not Immich-affiliated.

| Project | What it adds | Relevance to us |
|---|---|---|
| **immich-go** (7.3k★) | Bulk upload/migrate from Google Takeout, iCloud, folders, ZIPs, other Immich servers; archive-from-Immich; 100k+ photos [S22] | Shows what a migration story needs. We have **no bulk/CLI upload** (browser only). |
| **immich-public-proxy** (2.5k★) | Safe public sharing without exposing Immich; stateless; optional visitor uploads into a share [S23] | Evidence that Immich's biggest family-sharing pain is *public exposure*; we have it built in. |
| **immich-drop** (644★) | Zero-login "dead drop" invite links so anyone can upload into an album; password, expiry, QR, albums [S24] | The one feature in the ecosystem we could most cheaply copy (see §7). |
| **ImmichFrame** (2.5k★), **immich-kiosk** (1.8k★), magic-frame, Android TV/Apple TV apps, ESPHome frame, HA components | Slideshow/kiosk/photo-frame/TV displays [S21][S25b] | Matches our "token + slideshow page" idea. Demand is clearly real. |
| **immich-power-tools** (2.9k★) | Bulk people edits, merge suggestions, missing-location fill, potential albums, analytics, **bulk date offset** [S26] | Existence of this tool suggests Immich's native bulk curation is thin; our bulk-edit/"select then edit" model is a genuine strength. |
| **Face-to-album, folder-album-creator, stack, deduper, pet-tagger (CLIP+YOLO), swipe-to-cull, places GPS fixer, Lightroom plugin, Obsidian plugins, MCP server** | Automation and curation add-ons [S21] | Confirms the extension ecosystem is large and fed by an open API. We have no API for third parties. |
| **Treemich** (85★) | **Genealogy layer on Immich**: standalone family-tree service, 3D graph, GEDCOM in/out, natural-language relation search ("cousins of Mike"), password-protected tree shares, optional Immich face thumbnails and co-occurrence suggestions [S19] | Direct overlap with our family tree. Separate app, not integrated into Immich's filters. |
| **Parenthèse** (98★, PolyForm Noncommercial) | Family tree explored as a map with photos/videos/voices per person; share by **link + password with no account**; reviewed contributions; GEDCOM; "mostly written with Claude Code"; self-hosted Docker [S20] | Closest *concept* competitor on access model and build story. Not a photo archive with faces/albums/EXIF. |
| **grimmich, genealogy-tools, bifrost, familytree** (≤4★) | Experiments linking Immich/Gramps (e.g. dating scanned photos from AI age estimates + life dates) [S21] | Interesting idea (see §7). Tiny projects. |

No official "family tree" feature or genealogy plugin exists in Immich itself, as far as I found.

### 4.2 Other alternatives (short)

| Option | Note | Confidence |
|---|---|---|
| **PhotoPrism** (40.5k★, license shown as "NOASSERTION" by GitHub) | Server-side, browser UI, faces, maps. Sources disagree on whether face recognition is free or paid; I did not resolve it [S27][S28]. | Medium-low |
| **Ente** | Open-source, E2E-encrypted, **on-device** face/Magic Search, hosted free tier (vendor claims 10 GB). It is the one real precedent for our "ML in the client" stance, but it ships native apps. Vendor-side claims only [S28][S29]. | Low-medium |
| **Lychee** (4.3k★, MIT) | Self-hosted gallery for presenting albums, not a library manager [S21 API]. | Medium |
| **Memories (Nextcloud)**, **Google/Apple shared albums** | Not researched. Shared albums need a Google/Apple account per relative, which is exactly the thing our access model avoids. | Not verified |

---

## 5. Feature matrix

W = wins, T = tie/comparable, L = loses. "Ours" is us; "Immich" assumes stock Immich v3.x unless a plugin is named.

| Area | FamilyPhotoGallery | Immich (+ ecosystem) | Verdict |
|---|---|---|---|
| **Hosting** | Cloudflare Worker + D1 + R2, no server | Docker (server, ML, Postgres), ≥6 GB RAM, always-on host [S4] | **Ours** for "nothing to run"; Immich for "I already own a NAS" |
| **Running cost** | ~$0 under 10 GB; R2 $0.015→$0.0185/GB-mo after 2027-03-15 for existing subs [S30]; Workers Paid $5/mo for email | Hardware or VPS + electricity; no software fee [S11] | **Ours** at small scale; **Immich** at large (see §8) |
| **Patching/ops** | Redeploy a Worker; migrations by CLI | Docker upgrades, breaking majors, Postgres/vector migrations [S3][S4] | **Ours** |
| **Public/relatives access** | Public Cloudflare URL by design; no VPN/proxy | Needs VPN/reverse proxy/tunnel; people use immich-public-proxy for links [S10][S23] | **Ours** |
| **Access model** | Cookie devices + approval levels + sync groups; no accounts, no password reset, no email login | Real accounts, OAuth, API keys, quotas, user groups planned [S1][S3][S13] | **Different.** Ours is simpler for relatives; Immich is stronger for per-person privacy and recovery. A lost cookie is a lost identity here. |
| **Per-person privacy** | Stars personal per name; everything else shared in one library | Per-user libraries, partner sharing, locked folder | **Immich** |
| **Mobile backup** | None (Share Sheet only; iOS Shortcut untested) | Native apps, background auto-backup, album selection, dedupe [S5] | **Immich, decisively** |
| **Upload from desktop/bulk** | Browser drag/drop; heavy lifting client-side | CLI, immich-go, external libraries (index in place) [S6][S22] | **Immich** |
| **Video / Live Photo** | No (#7) | Yes, transcoding/HLS (v3) [S3][S14] | **Immich, decisively** |
| **RAW** | Not stored (left out; #8 open) | Supported formats list incl. RAW/TIFF/PSD/JXL [S15] | **Immich** |
| **HEIC/AVIF/etc.** | Yes (Worker conversion for HEIC) | Yes | T |
| **Dates for old/scanned photos** | Fuzzy ("c. 1965"), "use file dates…", range filters, decade navigation | Exact timestamps from EXIF; bulk date offset needs a plugin [S26] | **Ours** (Immich fuzzy support not verified, §9) |
| **Collaborative curation** | Questions, "Needs info", better-copy requests, leaderboard, provisional edits with approval, full edit log + undo | Shared albums; shared people (v3.3) edit name/birth date [S3] | **Ours** for archive curation; Immich for plain sharing |
| **Search** | FTS over names/places/captions/tags + fuzzy when-filters | CLIP, OCR, objects, camera, rating, path [S7] | **Immich, decisively** |
| **Faces: quality** | face-api (TensorFlow.js) in the browser; 95% on a 303-face test; 1–5 s/photo/laptop; misses profile/tiny/baby faces (pin workaround) | Server ML model with accelerators, clustering tunable (`min faces`, `max distance`) [S8 docs] | **Immich** (model name/accuracy not verified, §9) |
| **Faces: privacy/cost** | No server ML; nothing leaves the browser | Server-side; remote ML warning that previews are sent [S9] | **Ours** |
| **Faces: workflow** | Naming groups, "Not Bob", learns from confirmations, pins, leaderboard | Merge, hide, favourite, birth dates + age [S8] | T (Immich's age-in-photo is a nice touch we lack) |
| **Family tree** | First-class: relations, GEDCOM in/out, branch filters, tree-driven alerts | None native; Treemich/Gramps companions [S19] | **Ours** |
| **Geographic map** | None (text places; GPS optional, not shown) | Global map, map viewport timeline [S1][S16] | **Immich** |
| **Memories / on this day** | None | Memories page, birthday memories [S3][S16] | **Immich** |
| **Albums/tags/stacks** | Albums, people groups, tags; no stacks | Albums, shared albums, hierarchical tags, stacks, folder view | **Immich** (ours adequate) |
| **Sharing links** | Revocable view-only; no expiry/password/upload | Expiry, password, allow-upload (default off), per-link options [S13] | **Immich** (feature-wise); **ours** for no-exposure/zero setup |
| **Visitor upload** | Only via approved Contributor | Public links with upload; immich-drop [S24] | **Immich/ecosystem** |
| **Duplicates** | Hash + pHash at upload, review UI, undoable | ML duplicates utility, metadata merge [S8] | T |
| **Metadata round-trip** | EXIF+XMP (incl. face regions) written into every download; archive script; GEDCOM | XMP sidecars read/write for description, rating, date, location, tags [S8 docs] | T / ours for face regions in downloads |
| **Edit/undo history** | Append-only edit log; undo per edit, save, browser or import | Trash, non-destructive edits (images) [S3] | **Ours** for metadata audit/undo |
| **Alerts** | Email digest, follows, quick admin alerts, one-click unsub | SMTP email notifications exist (admin doc exists; I did not read its detail) [S12] | **Ours** for the "follow Jill's descendants" idea |
| **Slideshow/display** | None yet; token+kiosk planned | Mobile slideshow; Chromecast (web, experimental); ImmichFrame/kiosk [S14][S21] | **Immich** |
| **Backup/DR** | `npm run archive` to disk, D1 Time Travel 7 days; off-site incremental is issue #9 | Documented backup/restore, but user-run; "3-2-1" warning [S1] | T |
| **API/automation** | None public | OpenAPI, API keys, Workflows + plugins [S3] | **Immich** |
| **Licence/openness** | MIT | AGPL-3.0, no CLA [S11] | T |
| **Maturity** | 2 weeks of git history, one maintainer, AI-built | 4.5 years, funded team, 121k★ [S2][S11] | **Immich, decisively** |
| **Build-in-public story** | Core to the project | Open-source, normal | Ours (marketing, not capability) |

---

## 6. What is genuinely unique (and what is not)

**Genuinely distinctive (in my reading of Immich's docs and extension list):**
1. **Zero-server operation with public reachability.** Immich cannot run on Workers/D1/R2; Cloudflare Tunnel/VPN setups exist but are the user's problem [S10]. The ecosystem's *most-starred sharing tool* exists to hide Immich from the internet [S23]. We are the opposite default.
2. **Accountless identities that still support moderation**: approval levels, per-device trust, "undo everything this browser did", provisional edits, sync groups. Parenthèse has link+password sharing and a review queue [S20], but not per-device approval or an edit-log undo as far as its README says.
3. **Tree-driven photo selection.** "All photos of Jill and her descendants" as a gallery filter, a saved rule and an alert follow. Treemich brings a tree to Immich but not into Immich's filters [S19].
4. **A curation workflow for undated scans**: fuzzy dates, asked-for details, requests for better copies, replace-with-better-copy keeping history, "uploaded around then".
5. **Client-side processing as a cost/privacy architecture**, not a feature gap: strip EXIF before upload, make thumbnails/fingerprints/faces in the browser so the Worker's CPU limit never bites.

**Not unique (and should not be claimed as such):**
- "Private, no third parties": Immich is self-hosted, so also private. Ours is private *if you trust Cloudflare*; Immich is private if you trust your own box. Neither is end-to-end encrypted (Ente is the one that is, per its own claims [S28]).
- "View-only share links": Immich has them with more options [S13].
- "Browser-side face detection": Ente does on-device ML at scale [S28].
- Duplicate detection, GEDCOM, EXIF/XMP writing: sound, but expected.
- "Build in public / AI-built": Parenthèse says the same of itself [S20]; it is a story, not a moat.

**Honest tension:** much of the uniqueness comes from a *deliberate constraint set* (no server, browser-only compute). That constraint is also why we cannot have video, CLIP search or phone backup cheaply. The positioning must own that trade-off rather than apologise for it.

---

## 7. Recommendations

### (a) Positioning (one sentence)

> **A private, near-free place for a whole family to sort, caption and name old photos together, with no server to run, no accounts to make, and the family tree built in.**

Avoid: "self-hosted Google Photos", "Immich alternative", "photo manager". Use: "family archive", "shared notebook for old photos", "scans and prints".

### (b) Worth borrowing, ranked by value ÷ effort

| # | Idea (from) | Why | Effort | Notes |
|---|---|---|---|---|
| 1 | **Age in the photo + birthday/"on this day" memories** (Immich birth-date age, birthday memories [S3][S8]) | Our tree already holds birth/death dates; this is pure UI on data we have. High emotional value for the target user. | Low | Fuzzy dates need care ("about 1890"): show only when both dates are precise enough. |
| 2 | **Expiry (and optional password) on view-only links** (Immich link options [S13]) | Makes the link model look and feel safe; small change on a table we own. | Low | Keep "no password inside the link" principle; expiry is orthogonal. |
| 3 | **Upload-only invite link (immich-drop style)** [S24] | The most natural way for a cousin to contribute scans without becoming a "Contributor". Fits our approval/provisional-edit model well. | Low–medium | Land in a staging batch for review; must reuse the browser-side stripping so it keeps our privacy promise. |
| 4 | **Kiosk slideshow with a revocable token** (ImmichFrame/Kiosk demand [S21]) | Already planned and decided (token + page; Cast later). Ecosystem proves demand. | Low–medium | Keep to the existing decision (no frame/Nest/Echo). |
| 5 | **A thin geographic places view** (Immich global map [S1]) | Weak for scans (no GPS), moderate for phone photos. Lowest priority of the borrowed visuals. | Medium | Needs a tile provider; check licence/cost before choosing. |
| 6 | **Bulk-upload helper** (immich-go [S22]) | Biggest practical friction for a big scan archive is dragging thousands of files through a browser tab. | High | Hard because our processing is *in the browser*. Possibly a "Node + headless Chrome" uploader, which conflicts with "nothing on my laptop". Treat as a design question, not a todo. |
| 7 | **Video** (Immich [S3]) | The largest functional gap for a real family archive. | **High** | Needs Cloudflare Stream or Media Transformations; cost per minute stored/delivered not verified. Decide explicitly whether the product is photos-only. |
| 8 | **A small read API + API keys** (Immich [S3]) | Unlocks interop and the "ecosystem" effect cheaply. | Medium | Only if you want third-party tools. Not needed yet. |

### (c) Do NOT chase (Immich does it better, and it fights our constraints)

- **CLIP smart search, OCR, object detection.** Server ML is the thing you decided against; in-browser CLIP is possible but means hundreds of MB of model per browser. Not worth it for this audience.
- **Native-app background backup.** Requires a native app and background execution. Your honest answer is: *use Immich/Google/iCloud for camera-roll backup and send the keepers here.*
- **Video transcoding/HLS**, 360° images, hardware acceleration, external libraries, locked folder, user quotas, per-user libraries, partner sharing, storage templates.
- **A workflow/plugin engine.** Immich built one with a funded team [S3]; our edit log + follows already cover the family-sized version.
- **Matching ML face quality.** Improve UX and tolerate misses (we already have pins and "not a face") rather than swapping to heavier models.

### (d) Interoperability worth doing

1. **Exit/portability story (cheap, strategic):** our archive script writes decade folders with EXIF/XMP and `metadata.json/csv`. Immich reads XMP description, rating, date, location and tags (digiKam `TagsList`, `lr:HierarchicalSubject`, IPTC keywords) [S8 docs]. **Do a documented test import of an archive into Immich** (as an external library or via `immich-go upload from-folder` [S22]) and note what survives. I did *not* verify that Immich reads MWG face regions or our people names; if it does not, names would need to be written as keywords too. This lets you say "you can always leave", which is a stronger pitch than any feature.
2. **Import from Immich/Takeout (low priority):** families switching from Google/Immich could drop an `immich-go archive` folder onto our Upload page. Works today for images, minus people/albums. A people-name import is the missing piece. Only worth it if real users ask.
3. **Do not integrate at runtime with Immich's API.** Breaking changes every major (v3 changed endpoints for third-party tools [S3]) plus our hosting model make live coupling costly.
4. **Optional:** Treemich/Gramps GEDCOM round-trip already works through our import/export; worth a quick test against both to be able to claim it.

### (e) Risks

1. **Storage cost at scale.** R2 Standard storage goes **$0.015 → $0.0185/GB-month** (new subscriptions from 2027-01-01; existing ones from 2027-03-15), egress free [S30]. Rough totals (storage only, free 10 GB ignored for simplicity): 100 GB ≈ $1.85/mo, 500 GB ≈ $9, 1 TB ≈ $18.5/mo (~$220/yr), versus buying a disk for Immich. Our originals + three copies (≈550 KB/photo per README sizes) add roughly 5–15% over originals, comparable to Immich's 10–20% [S4]. **The README's Costs table still shows the old $0.015 rate** and needs updating.
2. **D1 limits.** Free plan 5 GB total and 5M rows read/day; Paid includes 25 B reads/month [S31]. Your own perf survey estimated ~11% of Paid read quota at 50 people/50k photos, with two hard limits flagged in that report (faces "learn" OOM near 45k faces, alert re-reads). Several perf fixes have shipped since (changelog 42–46), but I did not re-check those two. Treat >50k photos as untested territory.
3. **Face quality and browser compute.** 1–5 s per photo means 10,000 photos ≈ 3–14 hours of someone's browser being open; models are ~13 MB; misses on profile/small/baby faces. Immich's server batch is invisible to users. Our trade-off is deliberate, but the *time cost lands on a volunteer*.
4. **Mobile gap.** No background backup and an untested iOS Shortcut. Relatives with iPhones are likely a majority; a share path that fails silently loses trust.
5. **No-account fragility.** Cookie loss = lost identity (sync groups and email mitigate). A shared family password plus approval flow is only as strong as the weakest relative. Immich's accounts, OAuth and API keys are a better security posture for sensitive libraries. Issue #5 (OIDC) is open.
6. **Bus factor and AI-built code.** One owner, a git history of days, an ambitious feature surface (alerts, tree, sync groups) and strong test discipline (CI, 53 test files) but no outside users yet. If the plan is "others deploy their own", docs and upgrade paths (D1 migrations with Time Travel only 7 days) need the same care as the code.
7. **Platform risk.** The product is welded to one vendor's pricing and limits (R2 price rise just announced, Workers CPU limits that already shaped the design, Cloudflare Images pricing for HEIC [README], Cloudflare Email needing Paid). Immich's risk is different: breaking majors and the owner's own ops.
8. **Competitive drift.** Immich added shared people (v3.3) and a plugin/workflow system in 2026; the "Soon" list includes user groups and better sharing [S16]. Genealogy add-ons already exist. The curation workflow (fuzzy dates, asks, requests) is the part least likely to be copied; invest there.
9. **Naming/trademark**: none identified, but "Family Photo Gallery" is generic. Not researched.

---

## 8. Who is better served by what (blunt)

- **Use Immich if** you have a server or NAS, want phone auto-backup, videos, search by content, maps, memories, and are fine with accounts for family. It is better than we will ever be at that, and it is free.
- **Use this app if** the archive is mostly scans and old prints, many relatives need to *help* rather than just look, you don't want to run or patch anything, and you value that no photo ever goes to an ML service.
- **Use both** (my actual suggestion for the owner's own family): Immich (or Google/iCloud) for the camera roll and video; this app as the curated, shared "heritage archive" of the keepers and scans.

---

## 9. Unverified, uncertain or possibly outdated

- **Immich fuzzy dates:** I found no docs for approximate dates, "needs info" asks, better-copy requests or leaderboards in Immich, but I read the feature docs and release notes for v3.x, not the whole site or the issue tracker. Treat "Ours" in those rows as *probable*, not proven.
- **Immich's face model name and accuracy:** the docs I read describe the pipeline and tunables but I did not capture the default model name or any benchmark. "Immich better quality" is my judgment from the architecture and popular reviews, not a measured result.
- **MWG face-region / people-name import into Immich:** not verified (see §7d).
- **Immich plugin SDK details (Extism/WASM):** from a secondary, auto-generated wiki (DeepWiki) [S18]; official posts only confirm workflows exist and are growing. I did not find how third-party plugins are installed.
- **Immich/FUTO business details** come from Immich's own blog (self-report), not independent reporting [S11][S12].
- **Ente, PhotoPrism, Memories, Google/Apple shared albums:** only skimmed; vendor/third-party sources conflict (PhotoPrism face recognition free vs paid). The star counts for Ente and Memories could not be retrieved (GitHub redirect/404 under the names I tried).
- **Cloudflare prices** are from the pages fetched 2026-12-14 [S30][S31]; they change. Workers Paid $5/mo and "email needs Paid" are as stated in our README, not re-checked. I did **not** price Cloudflare Stream/Media Transformations for video.
- **Our numbers** (95% face accuracy on 303 faces, 1–5 s/photo, 50k-photo perf) are the repo's own claims from small, mostly synthetic/dog-test data; none were re-measured here.
- **Git history length:** the repo's first commit is 2026-12-02 with 268 commits; the project may have been imported, so don't present it as "two weeks old" externally without checking.
- **GitHub stars** change daily; the numbers here are for 2026-12-14.
- **Treemich, Parenthèse and similar** were assessed from their READMEs only; I did not run them.

---

## 10. Sources

Immich, primary:
- [S1] README (features table, 3-2-1 warning): https://github.com/immich-app/immich and https://raw.githubusercontent.com/immich-app/immich/main/README.md
- [S2] Repo metadata (stars, forks, issues, licence, dates) via https://api.github.com/repos/immich-app/immich
- [S3] Releases (v3.0.0, v3.3.0, v3.4.0, v4.0.0-rc.0/rc.1): https://github.com/immich-app/immich/releases (API: https://api.github.com/repos/immich-app/immich/releases)
- [S4] Requirements: https://docs.immich.app/install/requirements (source: https://raw.githubusercontent.com/immich-app/immich/main/docs/docs/install/requirements.md)
- [S5] Mobile backup: https://docs.immich.app/features/mobile-backup
- [S6] External libraries: https://docs.immich.app/features/libraries
- [S7] Searching (CLIP, OCR, filters): https://docs.immich.app/features/searching
- [S8] Facial recognition, duplicates utility, XMP sidecars, tags, system settings: https://docs.immich.app/features/facial-recognition · https://docs.immich.app/features/duplicates-utility · https://docs.immich.app/features/xmp-sidecars · https://docs.immich.app/features/tags · https://docs.immich.app/administration/system-settings
- [S9] Remote machine learning: https://docs.immich.app/guides/remote-machine-learning
- [S10] Remote access: https://docs.immich.app/guides/remote-access
- [S11] FUTO two years later (self-report; no paywalled features, product keys, ~10 staff): https://immich.app/blog/futo-two-years-later
- [S12] Secondary: https://immich.app/blog/immich-joins-futo · https://linuxiac.com/immich-team-goes-full-time/ ; user notifications: https://docs.immich.app/administration/email-notification
- [S13] Sharing and partner sharing: https://docs.immich.app/features/sharing · https://docs.immich.app/features/partner-sharing
- [S14] Locked folder, Chromecast: https://docs.immich.app/features/locked-folder · https://docs.immich.app/features/casting
- [S15] Supported formats: https://docs.immich.app/features/supported-formats
- [S16] Roadmap: https://immich.app/roadmap
- [S17] Comparison page (links to a third-party FOSS comparison): https://docs.immich.app/overview/comparison
- [S18] Workflow/plugin system, secondary and auto-generated: https://deepwiki.com/immich-app/immich/3.7-workflow-and-plugin-system ; official recaps: https://immich.app/blog/2026-may-recap · https://immich.app/blog/2026-march-recap

Ecosystem:
- [S19] Treemich: https://github.com/ShailChoksi/treemich
- [S20] Parenthèse: https://github.com/IliesAllali/parenthese
- [S21] GitHub search of Immich-related repositories (stars, dates, descriptions; run 2026-12-14): https://api.github.com/search/repositories?q=immich ; curated list https://github.com/tlwhittaker/awesome-immich (last updated 2026-01, so possibly stale)
- [S22] immich-go: https://github.com/simulot/immich-go
- [S23] immich-public-proxy: https://github.com/alangrainger/immich-public-proxy
- [S24] immich-drop: https://github.com/Nasogaa/immich-drop
- [S25] Immich Kiosk: https://github.com/damongolding/immich-kiosk · ImmichFrame: https://github.com/immichFrame/ImmichFrame ([S25b] also: Immich Home Assistant, magic-frame, Android/Apple TV clients, all via [S21])
- [S26] immich-power-tools: https://github.com/immich-power-tools/immich-power-tools

Alternatives and platform:
- [S27] PhotoPrism: https://github.com/photoprism/photoprism
- [S28] Ente vs Immich (vendor): https://ente.com/compare/ente-vs-immich/ · https://ente.com/compare/ente-vs-photoprism/ ; third-party: https://contabo.com/blog/immich-vs-photoprism-vs-ente/ (vendor blog, treat with caution)
- [S29] Lychee: https://github.com/LycheeOrg/Lychee
- [S30] Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- [S31] Cloudflare D1 pricing: https://developers.cloudflare.com/d1/platform/pricing/
- Internal: `README.md`, `public/js/changelog.js`, `docs/plans/perf-survey.md`, GitHub issues of pluginpath-ops/FamilyPhotoGallery (#1–#45 listed), project memory notes (display-devices-decision, browser-side-compute-decision).

---

## 11. Owner decisions after reading this (2026-12-14)

Recorded so a later reader does not re-propose what was ruled out.

- **Distinction worth keeping:** no-accounts access, fuzzy dates, private and cheap hosting. Not positioned as an Immich alternative (the owner never intended that; §7a's "avoid" list stands).
- **Scope of socialising:** not commercial. The question is only whether it is worth sharing with other families/hobbyists. Parenthese is the nearest concept but is also brand new and AI-written, so it is a peer, not a threat.
- **Cheap ideas:** yes in principle, but **no full birthdates of living people** on screen. Age-in-photo / birthday memories (§7b #1) should show at most an age or a year, only for people marked deceased or opted in, and never expose the date itself. Expiring links (§7b #2) fine.
- **Dropped:** upload-only invite link (§7b #3). Not useful for this family's use case.
- **Top priority besides easy no-account setup: batch export with the new metadata embedded in the images AND as a data file**, for everything or a selection. The README shows most of this exists (ZIP of a selection with EXIF/XMP written in plus `metadata.json/csv`; admin full-metadata export; the `npm run archive` script; GEDCOM export). Remaining questions are about reach, not the idea: non-Chrome browsers cap ZIPs at 500 photos; "everything" is the CLI script (needs Node and the admin password); the data file may not yet carry albums, groups, questions, family links or the edit log. To be checked in a separate, approved task.
- **Future formats:** audio, video and PDF, as *archive* items (store original, play/view it in the browser), not streaming. That avoids the transcoding that makes Immich's video heavy. Audio and PDF are cheap; video with originals only is plausible but untested (upload size limits per Worker request, HEVC playback differences, storage cost). Not priced here.
- **Real-world signal:** an aunt and uncle are uploading and tagging heavily. That is the best evidence the curation workflow works; invest there before features borrowed from Immich.

---

## 12. Update 2026-12-16: files, stories and biographies change the comparison

Based on `docs/plans/attachments-stories-bios.md` (PR #96, plan only; stories PRs #98/#99 and files #101 are in flight, nothing shipped yet) and issues #74 and #100 (print layouts). Extra sources checked today: Gramps Web README and features page, FamilySearch Memories help pages, GitHub API stats (all 2026-12-16).

**Reframing.** With stories, person biographies, attached files (PDF, documents, RAW) and print layouts, the product is no longer "a photo archive with curation tools". It is a **private family archive and memory book**: photos, people, the tree, the stories about them, the documents behind them. That moves it **further from Immich** (Immich has no stories, biographies or document attachments in anything I read, and no plan for them on its roadmap [S16]) and **into the territory of family-history tools**, which is a different set of neighbours.

| Neighbour | What it is | Overlap | Where we differ |
|---|---|---|---|
| **Gramps Web** (1.9k★, AGPL, since 2020) | Self-hosted collaborative genealogy: tree charts, maps, a **blog/stories** feature, media and notes, roles guest/member/editor/owner, OpenID, GEDCOM, Gramps desktop sync, AI chat [S32][S33] | Closest in *purpose*: stories + tree + media + collaboration | Genealogy-research depth (sources, citations, events, DNA) that we will not and should not match. It needs a server (Docker) and **accounts**. Photo curation (faces, fuzzy photo dating, EXIF written into downloads) is not its focus, as far as I could see (not verified). |
| **FamilySearch Memories** | Free hosted: photos, documents, stories and audio attached to ancestors in a shared world tree [S34] | Same idea of attaching memories to people | Needs a FamilySearch account; stories **public by default**; tied to its shared tree; not a private family-only archive; its own help says not to rely on it as backup [S34]. |
| **Parenthèse** (98★, created 2026-09-14, source-available non-commercial) | Tree with photos, videos, voices, documents per person; link + password, no account [S20] | Closest on *access model* and per-person memories | New, one author, non-commercial licence; no photo curation workflow (faces, fuzzy dates, EXIF export, edit log). |
| **Treemich** (85★, last push 2026-10-21) | Genealogy layer over Immich [S19] | Tree + photos | Needs Immich + accounts. |
| **Immich** | Photo library | Photos only | See §5. |
| *Storyworth-style book services, MyHeritage/Ancestry, memorial sites* | Not researched | Print books, hosted trees | Subscription/hosted/accounts. Flag as unverified. |

**Where the proposition is now strongest (honest ranking):**
1. **Photos, people, tree, stories and documents in one place with no accounts and near-zero hosting cost.** I did not find any tool that combines those four properties. Gramps Web has the content depth but needs a server and accounts; Parenthèse has no accounts but not the curation; Immich has photo depth but none of the rest.
2. **Privacy defaults for living people.** The plan hides a living person's biography from view-only visitors unless they opt in, and share links show nothing new unless the admin marks it. FamilySearch defaults stories to public [S34]. For a family this is a real selling point, if it is built as planned.
3. **Everything comes out again**: plan §11 puts stories and files in the ZIP/archive export (markdown files plus the data file), which aligns with your stated top priority. Gramps Web also offers data export [S32]; neither Immich nor Ente-like services offer it for stories because they have none.
4. **The family is already using it** (the aunt and uncle), which none of the neighbours can claim for you.

**Where I would be cautious:**
- **Scope creep is the main risk, not competition.** Each of files, stories, bios, albums-with-About, print layouts, alerts hooks and share-link visibility is reasonable; together they make a small product with one maintainer. Gramps Web has had years and a community. Keep every addition tied to "archive and remember", and refuse genealogy-research features (sources, citations, DNA, evidence) so you are not measured against Gramps.
- **Markdown for aunts and uncles.** The plan chose a markdown subset with no WYSIWYG. If the people who most love the app write the stories, a plain-text box with a few buttons may be as far as it should go; watch whether they use it.
- **Storage and privacy of documents.** PDFs and scans can carry sensitive data (IDs, addresses, medical notes). The plan's 90 MB cap, allow-list, trusted-only approval and download-only serving are sensible. Cost is the same R2 maths as §7e: documents are cheap, scans and RAW are not.
- **Still no video/audio.** Audio and video remain in issue #7, not in this plan. For an archive of stories the missing voice recording is the most visible gap versus FamilySearch and Parenthèse, both of which accept audio [S20][S34].
- **Two products in one UI.** Photo curation (fast, bulk, visual) and writing (slow, textual) are different moods. The plan keeps nothing new in the bottom bar, which is the right instinct; test it with the aunt and uncle before shipping widely.

**Socialising advice, updated.** The pitch is now stronger and clearer: *"a private family archive: photos, people, the tree, and the stories and documents that go with them, with no accounts and almost no hosting cost."* Lead with that, show the dog demo with a story and a bio linked to photos, and say plainly that it is not a genealogy-research tool and not a camera-roll backup. The honest audience is families with one willing technical person and several enthusiastic non-technical relatives. Worth sharing once stories are visible in the demo; before that it is still mainly a very good photo-curation tool.

Sources added: [S32] Gramps Web: https://github.com/gramps-project/gramps-web and https://www.grampsweb.org/features/ · [S33] Gramps Web API repo: https://github.com/gramps-project/gramps-web-api (hosting-vendor pages used only for roles/OIDC wording, treat as marketing) · [S34] FamilySearch Memories: https://www.familysearch.org/en/memories , https://www.familysearch.org/en/help/helpcenter/article/how-do-i-upload-photos-or-documents-to-memories , https://www.familysearch.org/en/blog/free-cloud-storage-familysearch-memories (the 15 MB file limit came from a third-party article and is not confirmed).
