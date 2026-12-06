# Before deploying to a site with real users

Run this for every change that goes to a live site (anything with real photos and people), not just big ones. Deploy to a throwaway test site first (its own D1 database, R2 bucket and domain; see `README.md`, "Set up your own site"). Never test a migration or a new upload path on a family site.

Mark each item done or "not applicable, because…" in the PR or commit notes.

## 1. Data loss

- [ ] **Migrations are additive.** Only `CREATE TABLE`, `ADD COLUMN` and new indexes. A `DROP`, a column rename, a `NOT NULL` without a default, or an `UPDATE`/`DELETE` over existing photos needs its own review and a backup (below).
- [ ] **Order: migrate, then deploy.** New code may expect new columns (`npx wrangler d1 migrations apply DB --remote` first). Migrating first is safe for the old code. Deploying first breaks uploads until the migration runs. Do it for **each** site, one at a time.
- [ ] **Back up before the first deploy of a data-touching change:** `npx wrangler d1 export DB --remote --output backup-<site>-<date>.sql`, and run `npm run archive` (downloads every photo and its metadata) at least when storage code changed. R2 has no versioning here: an overwritten or deleted object is gone.
- [ ] **Can it be rolled back?** Ask: after deploying the previous version again, can it still read everything the new version wrote? If not, say so in the change notes and keep the backup until the new version has run for a while. Known case: **photos whose file is a PNG, GIF, WebP or AVIF (added with `0018_source_files.sql`)**. An older Worker would treat that file as a JPEG and download a corrupted file. Don't roll back past that commit once such photos exist; fix forward instead.
- [ ] **Anything that deletes from R2 or D1** (`BUCKET.delete`, `DELETE FROM`, purge, discard, replace, undo): list every key or row it can touch. Check it can't remove a file another photo or the edit log still uses (a replaced picture's files stay so the admin can undo it), and that purge removes *everything* a photo owns (original, HEIC source, display, phone-size, thumbnail, face crops, the files in its edit log). Tests: `test/lifecycle.test.mjs` runs the real SQL for this.
- [ ] **Upload paths never overwrite.** A key is content-addressed (hash in its name) and `PUT` returns "existed" if it's there. New key shapes must keep that.
- [ ] **Existing photos still open:** after deploying to the test site, open a photo uploaded by the *old* version, download it, rotate it, replace it, and undo the replace.
- [ ] **Cloudflare plan limits:** D1 allows 100 bound parameters per statement (use `json_each(?)` for lists); Workers have 128 MB of memory (don't read a whole large upload into memory; cap it); Images binding input is about 20 MB.

## 2. Security and privacy

- [ ] **Who can call it:** every new or changed route in `src/index.js` goes through the same checks as its neighbours (`requireUploader`, `requireAdmin`, or `canView`). A new route with none is a bug. Add a test that an unauthorised device is refused (see `test/convert.test.mjs`).
- [ ] **Never trust the client's names or types.** Keys and file extensions come from a fixed list (`KEY_RE`, the extension allow-list), never from a client string put into a path. File types are checked by their bytes (`sniff`), not their name or `content-type`.
- [ ] **No scriptable files are ever served from the app's origin.** Allowed types are images only: JPEG, PNG, GIF, WebP, AVIF, HEIC. **Not SVG**, HTML or PDF. Served files get a fixed `content-type` and `x-content-type-options: nosniff`.
- [ ] **Metadata never leaks.** Stored originals have GPS, camera and Lightroom data removed or blanked before they leave the uploader's device, and the Worker re-checks it (`checkStripped`, `checkPhotoStripped`). Any new file type or copy must be added to both. Check with `exiftool -a -G1 <file>` on a stored file from the test site, with *Clear photo data* ticked. The server check only reads the first 256 KB of a PNG, GIF or WebP, so a client that doesn't strip could still store metadata later in the file (the family's own uploaders only).
- [ ] **No secrets in the repo or logs.** `wrangler.jsonc`, `.dev.vars` and any exported backups stay out of git (`git status` before every commit; never `git add -A` without looking). Passwords and `SESSION_SECRET` are set with `wrangler secret put`. Don't log request bodies, cookies or file names.
- [ ] **Output is escaped.** Anything a user typed that ends up in HTML, XMP or a file name goes through the existing escaping (`esc`, `h()` text nodes, `slugify`). No `innerHTML` with user text. Check with a name or "when" containing `<`, `&` and quotes.
- [ ] **Cost and abuse:** any path that spends money or storage (Cloudflare Images conversions, R2 writes) is behind the uploader check and has a size cap. Anyone with the family password can upload in warm-up mode, so check which sites have that on. After the first week on a live site, look at the Images usage in the Cloudflare dashboard.
- [ ] **Third-party code:** no new dependency, vendored file or CDN script without reading what it does and recording its licence in `README.md` ("Licence").
- [ ] **Run the review:** `/security-review` on the diff, and read the diff once yourself for the points above.

## 3. Before and after deploying

- [ ] `npm test` passes (run it, don't assume). Add a test for every bug you fix and every new rule above.
- [ ] Test site: sign in, upload a JPEG and each new format, download each, delete one to Trash and purge it, and check the site's R2 bucket has no leftover files for it.
- [ ] Deploy to one live site first; watch `wrangler tail --env <site>` (or Observability in the dashboard) for errors while you click through; then the next site.
- [ ] Keep the previous deploy's version ID (`npx wrangler deployments list`) in case you need to roll back the code (see rollback note above for data).

## Reviewed so far

**HEIC and photo formats (branch `claude/heic-support-be742d`).** Found and fixed in review: purge left a photo's HEIC source in storage after "permanent delete"; the upload-exists check could exceed D1's 100-parameter limit; HEIC conversion read up to 90 MB into memory (now capped at 20 MB); discarding an upload could remove a file the edit log still needed (undo of a replacement); stored PNG, GIF, WebP and AVIF originals had no `nosniff` header. Open: the 256 KB limit on the metadata check; conversion cost is unmeasured (Images pricing not confirmed); orientation of the Cloudflare output is assumed upright, to confirm on the test site.

**Share from the phone's Share Sheet (branch `share-sheet`, issue #10).** New: migration `0019_share_sheet.sql` (two new tables, additive). `POST /api/share-upload` is the one route without the `X-Requested-With` check (a share is a plain form post): it takes a Share code (hash only, per browser, follows that browser's block and upload rights) or the cookie only when `Sec-Fetch-Site` is `none`/`same-origin`. Shared files are checked by their bytes (images only, never SVG), capped (50 files, 40 MB, `Content-Length` required, 20 claims / 300 MB waiting per browser), kept untouched in R2 under `share/<128-bit id>/` for 24 h, and served back only to browsers that may upload, as attachments with `nosniff`. They still have their camera metadata while they wait (the browser strips it as usual when it uploads them). Public, no sign-in: the manifest, the icons and the signed Shortcut (`/api/share/shortcut`, from the site's own bucket). To check on the test site: install on an Android phone and share; add the Shortcut on an iPhone and share (one photo, then 10); that `share/` is empty after the Upload page has taken them; that an expired claim is deleted (cron, or the next share). **Before the first deploy to each family site, ask for that site's `SITE_SHORT_NAME`** (the name under the phone app's icon and in Android's Share Sheet; without it a long title becomes its first word, e.g. "Palmer") and decide its icon; then add the daily `triggers.crons` and run `npm run shortcut -- --env <site> --upload`.
