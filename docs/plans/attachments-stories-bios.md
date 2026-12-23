# Plan: attachments, stories, biographies and albums (#8, #74)

Status: plan only, no code. Written 2026-12-16 against `main` at `fcbc3ac`. The owner has answered the open questions in section 15 (status marked on each); the PR list in section 14 is written so each PR can start as its own session.

## 0. Summary
- **Four features, three new things:** *files* (anything that isn't a photo: RAW, PDF, documents, archives), *stories* (a title plus a markdown body, with links), and *biographies*, which are **a property of the person** (owner decision: `people.bio`, a markdown field edited like any other person field). Albums stay as they are and gain an optional **"About this album" story**.
- **One link model:** a story, or a person's biography, links to photos, people, files, albums and stories (`text_links`, whose source is a story or a person). A file links to photos, people and stories (`file_links`); a biography's files are simply the person's files. A story with no links is fine (the owner's example story), and links can be added later.
- **One renderer:** a small markdown subset written for this app (`public/js/lib/markdown.js`), parsed into a plain tree and drawn with `h()`. It never uses `innerHTML` and never allows raw HTML. The Worker uses the same module for search text and links.
- **Everything is in the edit log.** Story text, titles, links, a file's name and its links are all edits: revertible, provisional for untrusted browsers, and covered by My edits and Undo.
- **Share links show nothing new by default.** The admin marks each story, biography or file as "Show on view-only links". A living person's biography is never shown to viewers unless that person has opted in.
- **Files sit in the same R2 bucket under `a/<sha256>.<ext>`**, content-addressed. They are served only through a route that checks the database, always as a download (PDFs may open in a sandboxed tab). Types come from an allow-list; the cap is 90 MB a file. Untrusted uploaders' files wait for the admin.
- **Order:** markdown, then stories, then stories in the gallery, then files, then RAW, then biographies (a person field), then albums, then share-link visibility, then export, then alerts (section 12).

## 1. What exists today (and is reused)
| Need | Existing piece |
|---|---|
| Edit log, provisional edits, revert, Undo, My edits | `edits` table, `applyPhotoEdits`/`applyPersonEdit`, `editStatus` (`src/edits.js`), `revertEdit`, `undoOwnEdits`, `listOwnEdits` (`src/admin.js`) |
| Roles | `requireMember`, `requireUploader`, `requireTrustedUploader`, `requireAdmin` (`src/auth.js`); pinned by `test/roles.test.mjs` |
| Uploads into R2 | `uploadBlob` (`src/photos.js`): hash checked by R2, 90 MB cap, content type from a fixed table, `nosniff` |
| Downloads | `download` in `src/photos.js` (`content-disposition`, `private, no-store`) |
| Search | `photos_fts` (FTS5, `unicode61 remove_diacritics 2`), `buildFtsQuery`; search box suggestions for albums (`public/js/app.js` ~158) |
| Cached lists | `cachedResponse`/`forgetCachedJson` (`/api/collections`) |
| Fuzzy dates | `public/js/lib/dates.js` ("summer 1978", "about 1890") |
| Saving | the save pill and `public/js/saving.js` (10 s countdown, one pill per pane) |
| Export | `exportRecord`, `exportMetadata` (`src/photos.js`), ZIP in `public/js/download.js`, `scripts/archive.mjs`, `lib/names.js` (`toCsv`, `EXPORT_COLUMNS`) |
| Alerts | `alert_events` and the sweep (`docs/plans/alerts-plan.md` §4) |
| "This is me" | `alert_prefs.me_person_id` (per sync group) |

## 2. The big choice: albums and stories
The owner suspects albums and stories belong together: a story may belong to an album, and an album may carry a story.

| Option | What it is | For | Against |
|---|---|---|---|
| **A. Separate, linked** | Stories are their own table. A story can link to an album; an album page lists "Stories that mention this album" | Smallest. No change to albums | An album has no voice of its own; finding "the" story of an album is guesswork when several link to it |
| **B. Separate, plus an album's own story (recommended)** | As A, plus `albums.story_id`: one story is the album's **About** text, shown above its photos. "Write about this album" makes it, already linked to the album. A story that links to an album shows its photos as a strip | One extra nullable column. Albums keep their quick, unlogged nature, and the description is a story, so it gets markdown, history, search and share-link rules for free. Works in both directions | Two ideas to explain ("album" and "story"), but each has a clear use |
| **C. Unify: an album is a story** | Albums become stories that hold a photo list; `albums` migrates into `stories` | One concept | A large migration. Albums are deliberately quick and unlogged (adding 300 photos would become 300 log entries or a special case). The gallery filters, Upload page, Move and the cache all change. High risk for small gain |

**Recommendation: B.** Keep albums for "these photos belong together" and stories for "this is what happened". Link them both ways, and give an album at most one About story. The owner's example story fits as it stands: a story with no photos. Later, **Link photos…**, or **Make an album from this story's photos**, attaches photos.

## 3. Biographies: a property of the person (owner decision)
A biography is a field on the person, `people.bio` (markdown, at most 100,000 characters), saved through `applyPersonEdit` as entity `person`, field `bio`, exactly like a name or a life date. So it has the person's history, revert, Undo and provisional rules, and it lives where the person lives (People sheet, Family view). It shares the parts that cost real work with stories:
- the **same markdown renderer and editor** (`lib/markdown.js`, the same toolbar and preview);
- the **same link table**: inline mentions in a biography (`[the farm](photo:345)`) and links added in the editor are `text_links` rows with `src_kind = 'person'`, `src_id = <person id>`;
- **files**: a biography's documents are the person's files (`file_links` target `person`), listed under the biography;
- its own search table (`bios_fts`, rowid = person id) and its own share-link flag (`people.bio_viewers`).

No title (the person's name is the heading) and no draft state: an empty biography is simply empty. An obituary is a heading inside the biography, or an ordinary story linked to the person.

## 4. Data model (additive migrations only)
Numbers assume nothing else lands first; renumber at merge time if needed (`scripts/check-migrations.mjs`).

### 0038_stories.sql (PR 2)
```sql
-- Stories and biographies (#74). A story is its own item; it links out to photos, people, files, albums and other
-- stories. Biographies are not stories: they are people.bio (0040). Current values always come from `edits`
-- (entity 'story'), as for photos.
CREATE TABLE stories (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  title            TEXT NOT NULL,                   -- one headline, up to 120 characters
  body             TEXT NOT NULL DEFAULT '',        -- markdown subset, at most 100,000 characters
  date_text        TEXT,                            -- optional "when it happened" ("summer 1978"), for ordering
  date_from        TEXT,
  date_to          TEXT,
  draft            INTEGER NOT NULL DEFAULT 0,      -- 1 = only its author's browsers (sync group) and the admin see it
  viewers          INTEGER NOT NULL DEFAULT 0,      -- 1 = shown on view-only links (admin only; see section 7)
  provisional_json TEXT NOT NULL DEFAULT '{}',      -- field -> author name, as for photos
  deleted_at       TEXT,
  delete_flagged_by TEXT,
  created_by       TEXT REFERENCES devices(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  rev              INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX stories_list ON stories(deleted_at, date_from);

-- What a story or a person's biography links to. src_kind 'story': src_id = story id; 'person': src_id = person id
-- (links from that person's biography). Never deleted: removing sets live = 0, so the edit (entity 'text_link',
-- field 'link') can bring it back, as for relations. inline = 1: added because the text mentions it ([Ann](person:12)).
CREATE TABLE text_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  src_kind    TEXT NOT NULL CHECK (src_kind IN ('story', 'person')),
  src_id      INTEGER NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('photo', 'person', 'file', 'album', 'story')),
  target_id   INTEGER NOT NULL,
  pos         INTEGER NOT NULL DEFAULT 0,      -- order of the photo strip
  inline      INTEGER NOT NULL DEFAULT 0,
  live        INTEGER NOT NULL DEFAULT 1,
  added_by    TEXT REFERENCES devices(id),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (src_kind, src_id, target_kind, target_id)
);
CREATE INDEX text_links_target ON text_links(target_kind, target_id);

-- Search: one document per story (rowid = story id): title, plain text of the body, linked people's names.
CREATE VIRTUAL TABLE stories_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
```

### 0040_bios.sql (PR 6)
```sql
-- Biographies (#74) are a property of the person: a markdown field saved through applyPersonEdit (entity 'person',
-- field 'bio'), with its links in text_links (src_kind 'person') and its documents in file_links (target 'person').
ALTER TABLE people ADD COLUMN bio TEXT;                               -- markdown subset, at most 100,000 characters
ALTER TABLE people ADD COLUMN bio_viewers INTEGER NOT NULL DEFAULT 0; -- 1 = shown on view-only links (admin only; section 8)
-- Search: one document per person with a biography (rowid = person id): plain text of the biography.
CREATE VIRTUAL TABLE bios_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
```

### 0039_files.sql (PR 4)
```sql
-- Files that aren't photos (#8): RAW files next to a photo, PDFs, documents, archives. Stored as uploaded, never
-- processed on the server. One row per distinct file (sha256); the same file in two places is one row, two links.
CREATE TABLE files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256      TEXT NOT NULL UNIQUE,
  key         TEXT NOT NULL,                     -- a/<sha256>.<ext>
  bytes       INTEGER NOT NULL,
  ext         TEXT NOT NULL,                     -- from the allow-list (section 5.2)
  kind        TEXT NOT NULL CHECK (kind IN ('raw', 'pdf', 'document', 'sheet', 'text', 'archive', 'image')),
  name        TEXT NOT NULL,                     -- shown and downloaded name (editable; an edit)
  note        TEXT,                              -- one line ("Grandpa's discharge papers, 1946")
  status      TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('pending', 'live')),  -- pending: untrusted uploader, waits for the admin
  viewers     INTEGER NOT NULL DEFAULT 0,        -- 1 = downloadable from view-only links (admin only)
  uploaded_by TEXT REFERENCES devices(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at  TEXT,
  delete_flagged_by TEXT,
  purge_marked_at TEXT,                          -- set when a file is replaced or removed for good: queued for permanent deletion (section 5.2)
  rev         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX files_status ON files(status, deleted_at);
CREATE INDEX files_bytes ON files(bytes);        -- "biggest files first" (backlog issue, section 16)

-- Where a file belongs. role 'raw' (only with target 'photo'): the photo's RAW, offered beside Original.
-- Never deleted: live = 0, edits entity 'file_link' field 'link'.
CREATE TABLE file_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id     INTEGER NOT NULL REFERENCES files(id),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('photo', 'person', 'story')),
  target_id   INTEGER NOT NULL,
  role        TEXT NOT NULL DEFAULT 'attachment' CHECK (role IN ('attachment', 'raw')),
  live        INTEGER NOT NULL DEFAULT 1,
  added_by    TEXT REFERENCES devices(id),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (file_id, target_kind, target_id)
);
CREATE INDEX file_links_target ON file_links(target_kind, target_id);
```
A file attached to a story or a person goes in `file_links` (target `story` or `person`). A `text_links` row with target `file` is used only when the **text** mentions the file inline. The plan keeps one direction for each meaning: a file "belongs" to a story or person through `file_links`, and a story or biography "mentions" a file through `text_links`.

### 0041_album_story.sql (PR 7)
```sql
ALTER TABLE albums ADD COLUMN story_id INTEGER REFERENCES stories(id);  -- the album's About story, or NULL
```

### Edit log entities (no schema change)
| entity | field | value |
|---|---|---|
| `story` | `title`, `body`, `when` (`{ text, from, to }`), `draft`, `viewers`, `deleted`, `created` | JSON, like photo fields |
| `person` | `bio`, `bio_viewers` | JSON, through `applyPersonEdit` like the other person fields |
| `text_link` | `link` | `{ sk, s, k, t }` or `null` (removed) |
| `file` | `name`, `note`, `viewers`, `status`, `deleted`, `purge`, `created` | JSON |
| `file_link` | `link` | `{ f, k, t, r }` or `null` |

`revertEdit`, browser "Revert all" (`src/admin.js` ~44–72), `undoOwnEdits` and `listOwnEdits` gain these entities, following the `relation`/`circle` pattern (the `person` entity is already handled, so `bio` needs only the new field in `applyPersonEdit` and `recomputePeople`). A story or biography body edit stores the whole old and new text. With the 100,000-character cap and the 10 s save countdown, that is a few hundred KB per heavily edited story, which is acceptable (the perf survey measured `edits` at 16 MB for 50k photos). Typing produces one edit per save, not one per keystroke.

## 5. Files (attachments)
### 5.1 Where files are stored: options
| Option | For | Against |
|---|---|---|
| **A. Same bucket, prefix `a/` (recommended)** | No new setup per site; the archive script, costs and orphan audit already cover one bucket; content-addressed names deduplicate | Mixed with photos in one bucket (only a naming matter) |
| B. A second R2 bucket per site | Separate lifecycle rules, quota and backup | A new binding in every site's `wrangler.jsonc`, `wrangler.example.jsonc`, README setup and `seed-site.mjs`; little real gain at family scale |
| C. Links only (a Google Drive or Dropbox URL stored as a "file") | No storage cost | Links rot; access is in someone else's account; not a backup. Could be added later as a `kind = 'link'` row if asked for |

### 5.2 Types, size and safety
- **Allow-list, not deny-list.** v1: RAW (`cr2 cr3 crw nef nrw arw srf sr2 dng raf orf rw2 pef srw x3f 3fr iiq`), `pdf`, documents (`doc docx odt rtf`), sheets (`xls xlsx ods csv`), text (`txt md`), images that are not gallery photos (`tif tiff psd`), archives (`zip`). Each extension has a fixed content type and a **magic-byte check** of the first 4 KB in the Worker (cheap; refuses a renamed `.exe`). **Never allowed:** executables and installers, scripts, HTML/SVG/XML, macro-enabled Office files (`docm xlsm pptm`), disk images. Audio and video wait for #7.
- **Size:** 90 MB a file, the current `MAX_UPLOAD`, which stays inside Cloudflare's 100 MB request body limit on the Free and Pro plans. Most RAWs are 20–80 MB. Bigger files would need R2 multipart uploads through the Worker (chunks of up to 90 MB, `createMultipartUpload`). Left for later unless the owner needs it (question 9).
- **Hashing** happens in the uploading browser (`crypto.subtle`, as for photos); R2 verifies it. Nothing is processed on the server.
- **No virus scanning** (no server compute, by decision). What reduces the risk instead: the allow-list plus magic bytes; always a download, never rendered on our origin; `x-content-type-options: nosniff`; a fixed content type per extension; files from **untrusted uploaders are `pending`**, seen only by their uploader and the admin, until the admin accepts them; blocked browsers' pending files go with "Revert all"; a file shows its type and size and who added it. `zip` shows "Archive: check its contents before opening".
- **Serving:** `GET /api/files/:id/download` checks the database on every request: the browser's role, the file's status, deletion and `viewers` flag, and for viewers, that it is linked only to things they may see. Never through `/img/`, whose hash-named addresses need no database check. Headers: `content-disposition: attachment; filename*=…` (name cleaned), `cache-control: private, no-store`, `nosniff`, `content-security-policy: sandbox; default-src 'none'`. **PDF "View"** opens `?inline=1` in a new tab with the same sandbox CSP, so a PDF's scripts can't reach the site.
- **Replace or remove (owner-confirmed):** no replacing in place (the file's name is its content). **Replace is a queue**: **Replace…** attaches the new file, unlinks the old one and **marks the old file for permanent deletion** (`purge_marked_at`), all as one batch of edits (`file_link` removed, `file_link` added, `file` field `purge` set). Until the admin empties the queue the old file stays in R2 and **Undo** (or revert, from My edits or the Edit log) puts everything back exactly: the old link returns, the mark is cleared, the new file is unlinked. Removing a file with no replacement is the same thing without the new file. Unlinking alone (the file stays for its other links) is an ordinary edit. An untrusted browser's removal only flags the file for the admin. **Delete forever is admin-only** and works from Manage → Files → **Marked for deletion** (list, with sizes and the total to be freed, **Delete these N files**); only then is the R2 object removed. The mark itself needs a trusted browser.

### 5.3 RAW next to a photo (#8)
- Upload page: instead of "Left out 20 .cr2", show **"20 RAW files: attach to their photos"** (on by default when the site allows files and this browser can upload). Pairing happens in the browser by the part of the name before the extension (`IMG_1234.CR2` ↔ `IMG_1234.JPG`), against this batch and against `uploadCheckNames` for photos already up, plus `photos.raw_filename` where Lightroom recorded it. Unpaired RAWs are listed and skipped (a RAW never becomes a photo).
- Later: in a photo's details, "This photo" → **Attach RAW…** (one file, role `raw`).
- The viewer's download menu gets **RAW (CR2, 32 MB)** under Original. A photo has at most one live RAW.
- The RAW is never used for display, thumbnails or faces.

### 5.4 Costs (R2 at $0.0185/GB-month after the free 10 GB)
| Library | Extra storage | Per month |
|---|---|---|
| 200 PDFs/letters (~1 MB each) | 0.2 GB | ~$0 |
| 1,000 RAWs (~30 MB each) | 30 GB | ~$0.37 above the free 10 GB, or ~$0.55 if the free tier is already used |
| 10,000 RAWs | 300 GB | ~$5.50 |
Writes: one class A operation per file (not a concern). Downloads are free. Manage shows **Files: N, X GB** so the cost is visible. A site setting `files_max_gb` (off by default) refuses new files once over it (question 9).

## 6. Stories and biographies
- **A story:** one headline, a body in markdown, an optional "When" (the fuzzy date parser from photos), links. Meant for family anecdotes; no comments, likes, tags or categories.
- **Drafts:** a new story starts as a draft (only that person's browsers, meaning its sync group, and the admin see it) until **Publish**. That keeps half-written text and alerts out of everyone's way. Drafts are still saved through the edit log.
- **Links:** chosen in the editor (**+ Photos**, **+ People**, **+ Files**, **+ Album**), or written inline: `[Grandpa Joe](person:12)`, `[the cabin](photo:345)`, `[discharge papers](file:7)`, `[Tahoe 1978](album:3)`, `[the sequel](story:9)`. On save, the Worker parses the body with the same `lib/markdown.js` and keeps the `inline = 1` rows in step. Manual links stay until someone removes them.
- **Biography:** the person's `bio` field. Written from the person (**+ Write about Ann** on their sheet, or **Edit → Biography**), with the same editor as a story but no title, When or draft (the person's name and life dates head it). Saved through `applyPersonEdit` with the person's save pill. Links work the same way (`text_links`, `src_kind = 'person'`), and **+ Files** attaches to the person. The person's sheet shows the first paragraph and **Read more**, which opens `#/people/<id>/about`.
- **People merge** (`src/people.js`, from #90): links to the merged person (as a target, and the merged person's own biography links as a source) move to the kept one. If only the merged person has a biography, it moves. If both do, the merged one is appended to the kept one under a heading "## From <merged name>" (one `bio` edit, revertible like the rest of the merge). `test/merge.test.mjs` gets a case.
- **Deleted targets:** a story linked to a deleted photo or file shows members "1 photo is in the Trash" and viewers nothing.

### 6.1 Markdown subset and sanitising
- Supported: `#`/`##`/`###` headings (drawn as h2–h4, since the title is the page's h1), paragraphs and line breaks, `**bold**`, `*italic*`/`_italic_`, `-`/`*`/`1.` lists (one level of nesting), `> quote` (cheap, and suits "Grandma always said…"), and links.
- **Links:** only `https:`, `http:`, `mailto:` and the five internal schemes. Everything else (`javascript:`, `data:`, `vbscript:`, entity-encoded or mixed-case variants) is shown as plain text. External links get `rel="noopener noreferrer nofollow"` and open in a new tab with an "opens in a new tab" label. **No images by URL** (they would fetch from outside and track readers); photos are shown through links.
- **Reserved for later (not v1):** a line holding only `{1}`, `{2}`… will show the story's first, second… linked photo (by `pos`) full width, as its own line, with no other formatting options (owner's idea). v1 parses such a line as plain text, so existing stories won't change meaning; the parser test pins that, and the editor's photo picker can show each photo's number now so it isn't a surprise later. A number with no matching photo shows nothing for viewers and "no photo {3}" for members.
- **No raw HTML:** `<` is just a character. The parser turns text into a tree of `{ type, children, text, href }`, and the browser draws it with `h()` and text nodes. `innerHTML` stays unused (a check in `scripts/check-repo.mjs` can enforce that).
- Written for this app (~200 lines, no dependency, no build step), so it runs in the Worker, Node tests and the browser. The parser is linear-time with no backtracking regexes, and caps nesting and length.
- Toolbar: **B**, *I*, Heading, • list, 1. list, Link. Each button inserts markdown around the selection, with Ctrl/⌘+B and +I. A visual (WYSIWYG) editor is for later.

## 7. Permissions (existing roles)
"Untrusted" = `status = 'untrusted'`: their edits are provisional (shown with an amber marker, accepted or reverted by the admin).

| Action | Viewer (link, public, view-only) | Member, untrusted | Member, trusted | Uploader, untrusted | Uploader, trusted | Admin |
|---|---|---|---|---|---|---|
| Read published stories and biographies | only those with `viewers = 1`, and biographies only of deceased or opted-in people | yes (provisional ones marked) | yes | yes | yes | yes |
| Write a story or biography | no | yes, provisional | yes | yes, provisional | yes | yes |
| Edit someone else's story | no | provisional | yes | provisional | yes | yes |
| Delete a story | no | flag only | to Trash | flag only | to Trash | to Trash; delete forever |
| Clear a biography (an ordinary `bio` edit to empty, revertible) | no | provisional | yes | provisional | yes | yes |
| Link photos, people, albums or existing files to a story | no | provisional | yes | provisional | yes | yes |
| Upload a file (costs storage) | no | no | no | yes, **pending** until the admin accepts | yes | yes |
| Download a file | only `viewers = 1` files, and never pending ones | yes (except others' pending files) | yes | yes | yes | yes |
| Unlink or delete a file | no | no | unlink | flag | unlink, to Trash | everything, incl. delete forever |
| "Show on view-only links" (stories, biographies, files) | no | no | no | no | no | **yes** |
| Accept pending files and provisional story edits | no | no | no | no | no | yes (Manage → Files, and the Edit log) |

Members may write without uploading because stories cost words, not storage (as captions already work). Server checks use the existing helpers; the UI hides what a role can't do (`TRUSTED_ONLY` wording on Manage rows). `test/roles.test.mjs` gets one row per new route.

## 8. Privacy and share links
- **Viewers see none of it unless it is marked.** The flags (`stories.viewers`, `people.bio_viewers`, `files.viewers`) are admin-only and off by default. Viewers' lists, search, photo details ("Stories" section), album About text and file downloads all filter on it, on the server.
- **A living person's biography** (no `died_*` date) is never shown to viewers, even when marked, unless the person has opted in: a sync group whose **This is me** is that person turns on "Show my biography on view-only links". This follows the rule in `immich-comparison.md` (only deceased or opted-in people). A biography shows no full birth date of a living person; it shows what its text says, and members are trusted with that.
- **A marked story** that links to unmarked items shows viewers only the marked ones (photos are already visible to viewers; files and other stories are filtered), so a share link never reveals an unmarked item's existence.
- Drafts and pending or provisional items never reach viewers or alerts.
- Separate cache tags for viewers, as `viewerPeopleTag` does for people.

## 9. Search, gallery filters and links
- `stories_fts` is rebuilt on each story edit (title, plain text of the body, linked people's names and aliases). The search box suggestions gain "Story: Summer at the cabin" (like albums). A search results page shows **Stories (2)** as one row above the photo grid. `bios_fts` is rebuilt on each `bio` edit; a match shows as "People: Ann Palmer (in her biography)" in the same row, so the photo search (`photos_fts`) is left alone.
- Gallery filters: `story=<id>` (photos linked to it: `p.id IN (SELECT target_id FROM text_links WHERE src_kind = 'story' AND src_id = ? AND target_kind = 'photo' AND live = 1)`; the unique index starts with `src_kind, src_id`, which follows the README's indexed-subquery rule), `has=raw`, `has=story`.
- Photo details: **Stories** (chips that open the story) after Albums; **Files** and **Attach…** under "This photo".
- Person: biography teaser, then "Stories about Ann (3)".
- Album: About story on top; "Stories that mention this album".

## 10. Alerts hooks
After the alerts PRs. Following `docs/plans/alerts-plan.md` §4: one `INSERT INTO alert_events (kind = 'story', person_id, device_id)` per linked person when a story is **published or accepted** (never for drafts or provisional edits). The story id goes in a new nullable column `ref_id` (additive, in the same migration as the hook). One new switch, off by default: **"New stories about people I follow"**. The message gives kind and count only ("2 new stories about people you follow"), with a link that works for members only. Admins' "other news" gains "N files waiting for review".

## 11. Export and backup
- **ZIP or separate files of a selection** (`public/js/download.js`): **RAW files never come along** (owner decision). Each photo's RAW is downloaded from its own page. `metadata.json`/`.csv` gain `raw_file` (the RAW's name, so a RAW's existence is recorded) and `stories` (ids and titles).
- **Export all metadata** (Manage): `stories` (all fields plus markdown source and links), `files` (name, kind, bytes, sha256, links) and `albums[].story_id`.
- **`npm run archive`:** `stories/<when or "undated">-<slug>.md` and `biographies/<Name>.md`, each with a small front-matter block (title, kind, person, when, links written as file paths inside the archive); `files/<kind>/<name>`; RAWs beside their photo (`1970s/<photo-name>.CR2`). Incremental by sha256 as today. **The admin chooses at archive time** (owner decision): the command takes `--with-raw` or `--no-raw` and, when neither is given, asks ("Include N RAW files, X GB? [y/N]", showing the size first); the in-browser Export row on Manage has two buttons, **Archive without RAW** and **Archive with RAW (X GB)**, which only list what the script would fetch (the archive itself still runs on the owner's computer). A later run with the other choice adds or leaves out only the RAWs.
- **GEDCOM export** (later, small): a biography's plain text as the person's `NOTE`.
- An orphan audit (the perf survey's §13 idea) covers `a/` keys too.

## 12. UI and navigation (phone and desktop, `docs/design.md`)
### 12.1 Where things live (nothing new in the bottom bar, header or menu)
- **The Albums tab becomes "Library"** (same slot, same icon) with a segmented switch **Albums · Stories** (question 1). Viewers see the Stories segment only if at least one story is visible to them.
- **People:** a person's sheet or card gets **About** (the biography teaser, or a dashed "+ Write about Ann" for members) and **Stories**. The Family view's bottom sheet gets "Read about Ann".
- **Photo viewer details:** Stories after Albums; Files (and RAW in the download menu) under "This photo".
- **Selection bar:** **Story** beside Album → "Add to a story…" / "New story with these".
- **Manage** (uploaders and admin): a new row **Files** ("N files · X GB", plus "N waiting" for the admin) opening `#/manage/files`: a list of every file with type, size, uploader, links, and the admin's Accept / Show on links / Delete forever.
- **Admin → Site:** "Files" settings (on/off, allowed kinds, `files_max_gb`, whether RAW downloads are offered on view-only links).
- Addresses: `#/stories`, `#/story/<id>`, `#/story/<id>/edit`, `#/story/new?photos=…`, `#/manage/files`.

### 12.2 Sketches
Story, phone:
```
‹ Stories                       Edit
Summer at the cabin              (h1)
Ann Palmer · summer 1978 · 3 people
──────────────────────────────────
Every August we drove up to …
## The bear
Dad swore it was a **black bear** …
• Uncle Joe's canoe
• the leaky roof
──────────────────────────────────
Photos (6)   [▢][▢][▢][▢] ›
People       (Ann) (Joe) (Rex)
Files        PDF  Cabin deed 1961 · 1.2 MB  ⤓
```
Editor, desktop (side-by-side preview at ≥ 900 px; a phone switches Write | Preview):
```
[Title______________________]  When [summer 1978]   (Saving in 7 · Undo · Save now)   [Done]
[B][I][H][•][1.][Link]
┌ Write ──────────────────┐ ┌ Preview ──────────────────┐
│ Every August we drove … │ │ Every August we drove …   │
│ ## The bear             │ │ The bear                  │
└─────────────────────────┘ └───────────────────────────┘
Links: + Photos  + People  + Files  + Album        Draft: only you see this   [Publish]
```
Library → Stories (both widths): one row per story, with title, when, author, a thumbnail of its first photo if it has one, and an amber "Draft" or "Waiting for review" chip. Filters: People, has photos / no photos (to find stories to link up later).

Photo details, "This photo":
```
Rotate ↺ ↻    Delete
Files   RAW  IMG_1234.CR2 · 32 MB  ⤓      + Attach…
```

### 12.3 Design rules applied
One action-coloured button per view (Edit when reading, Done when editing; Publish is a secondary button beside the Draft note). One save pill per pane. Amber for Draft, Waiting for review and pending files. Dashed "+ Write about Ann". Chips for people, albums and files are neutral. Text width about 65 characters. A phone gets one column, the photo strip scrolls sideways, file rows are cards with one download button.

### 12.4 Accessibility
Headings in order (h1 title, h2–h4 from markdown), real `ul`/`ol`/`blockquote`. Toolbar buttons have names and keyboard shortcuts. The textarea has a visible label. Preview is a labelled region. Links are underlined. Download buttons say name, type and size ("Download IMG_1234.CR2, RAW, 32 MB"). Status is never shown by colour alone ("Draft", "Waiting for review" in words). 44 px targets on touch screens. Text scaling respected (the touch 1.19× rule). Esc closes pickers. Focus returns to the button that opened a picker.

## 13. Tests
- `test/markdown.test.mjs`: every element; an XSS set (`<script>`, `<img onerror>`, `javascript:`/`JaVaScRiPt:`/`java&#x73;cript:`/`data:` links, `[x](javascript:alert(1))`, nested-emphasis bombs that finish in linear time, 100k-character input); internal links extracted correctly.
- `test/stories.test.mjs`: create, edit, publish, delete and restore through the edit log; revert and Undo; provisional for untrusted; `inline` links kept in step; FTS finds title, body and person names; deleted targets hidden.
- `test/files.test.mjs`: allow-list and magic bytes; 90 MB cap; pending visible only to the uploader and the admin; download headers (`attachment`, `nosniff`, sandbox CSP); `/img/a/...` refused; delete forever removes R2 only for the admin; RAW pairing (a pure function in `lib/`).
- **Leak tests** (in `share.test.mjs` and `viewer-faces.test.mjs` style): a viewer can't list, open, search or download unmarked items; a marked story hides unmarked links; a living person's biography stays hidden until opt-in; drafts never show.
- `test/roles.test.mjs`: a row per new route for all seven roles.
- `test/bios.test.mjs`: `bio` edits through `applyPersonEdit` (history, revert, Undo, provisional), inline links kept in step with `src_kind = 'person'`, `bios_fts`.
- `test/merge.test.mjs`: links moved; one biography moved; two biographies appended under a heading, and reverted with the merge.
- `test/manage-export.test.mjs` and archive: stories, files and RAW in the export and in the archive layout.
- Browser check on a throwaway `wrangler dev` (as in the design pass): story page and editor, Library, Manage → Files at phone and desktop sizes, light and dark, as viewer, member and admin.

## 14. PR breakdown (dependency order; S < ~100 lines, M < ~400, L more)
1. **S: Markdown subset.** `public/js/lib/markdown.js` (parse to a tree, plain text, links) and the DOM drawer in `public/js/lib/markdown-dom.js`, plus `test/markdown.test.mjs`. No UI. Everything else depends on it.
2. **L (keep near M): Stories.** `0038_stories.sql`; `src/stories.js` (list, get, create, edit, publish, delete, links through `edits`); revert, Undo and My edits support; FTS; Library → Stories; story page and editor with the save pill; links to photos and people. Viewers get nothing (`viewers` stays 0). **The owner's example story can be entered here.** Depends on 1.
3. **M: Stories in the gallery.** Photo details "Stories", selection "Story", `story=` filter, search suggestions and results row. Depends on 2.
4. **M: Files.** `0039_files.sql`; `PUT /api/upload/a/<sha>?ext=`; allow-list and magic bytes; download route and headers; pending and admin accept; Manage → Files; attach to stories and people; Admin → Site file settings. Can start in parallel with 2 and 3 if migration numbers are agreed (0039).
5. **M: RAW beside photos (#8).** Upload-page pairing, "Attach RAW…", RAW in the download menu, `has=raw`. Depends on 4.
6. **M: Biographies (person property).** `0040_bios.sql`; `bio` and `bio_viewers` in `applyPersonEdit`/`recomputePeople`; `bios_fts`; the person sheet's About with the shared editor; `text_links` with `src_kind = 'person'`; Family view link; the opt-in switch under You (needs This is me); merge handling. Depends on 1 and on `text_links` from 2 (files from 4 only for "+ Files").
7. **S: Album About story.** `0040_album_story.sql`, album header, "Write about this album", album links in stories (photo strip). Depends on 2.
8. **M: Share-link visibility.** Admin "Show on view-only links" for stories, biographies and files; viewer filters everywhere; the leak tests. Depends on 2, 4 and 6. Until this lands, viewers see none of the new things, which is safe.
9. **M: Export and backup.** metadata export, archive layout and the with/without-RAW choice (selection downloads never include RAW). Depends on 2 and 4 (5 for RAW).
10. **S: Alerts hook.** `ref_id` column, `story` events, the new switch, admin "files waiting". Depends on 2 and the alert PRs being live.
11. **S: Docs.** README sections (Stories, Files, Costs table with files), and the `docs/design.md` patterns (story page, Library switch). Can be folded into each PR instead.

Smallest valuable path: 1 → 2 gives the owner stories (including the example) in two PRs. 4 → 5 closes #8. 8 is the gate before anything is shown on share links.

## 15. Open questions for the owner (answered 2026-12-16)
"Confirmed" = the recommendation was accepted as written. "Changed" = the owner decided differently; the plan above already follows it.

1. **Rename the Albums tab to "Library", with Albums · Stories inside?** Confirmed: yes, when PR 2 lands. No new button, and "Albums" would no longer describe the page.
2. **Albums and stories: option B (separate, plus an album's own About story)?** Confirmed (section 2).
3. **Biography: a story or a person property?** Changed: **a property of the person** (`people.bio`), sharing the renderer, editor, link table and files with stories (section 3).
4. **Who may write stories? Members who can't upload too?** Confirmed: yes; untrusted browsers' stories and edits are provisional.
5. **May others edit my story?** Confirmed: trusted members yes, with full history and revert (like captions). An "only me and the admin" lock can come later if it causes trouble.
6. **Drafts?** Confirmed: yes, a simple draft flag until Publish.
7. **Who decides what view-only links show?** Confirmed: the admin only, item by item, off by default.
8. **A living person's biography on share links?** Confirmed: never, unless the person opts in through This is me. Deceased people's biographies follow the admin's mark.
9. **Files: who uploads, what size, a site cap?** Confirmed: uploaders only. Untrusted uploaders' files wait for the admin. 90 MB a file (multipart later only if needed). Site cap setting available but off; Manage shows usage.
10. **Allowed types: are ZIP archives OK?** Confirmed: the allow-list in 5.2 including ZIP, labelled as an archive. No executables, HTML/SVG or macro Office files. Audio and video stay with #7.
11. **Who can download RAWs?** Changed: **yes, people can download RAWs** (the first recommendation was "no by default"). The plan reads this as every signed-in member (and uploaders and the admin), as the Download menu on the photo. **To confirm:** whether view-only link visitors get it too. Until told otherwise the plan keeps it a site setting for viewers, off by default (Admin → Site → Files).
12. **Can a file be replaced or removed?** Confirmed, in the owner's words: **replace is an unlink, queue-for-permanent-deletion, relink process; undoable until the admin empties the queue** (section 5.2). Nothing is replaced in place.
13. **RAWs in ZIPs and the archive?** Changed: **selection downloads never include RAW.** For the admin archive the choice is made at archive time with two buttons (or a dropdown) / `--with-raw` and `--no-raw` (section 11).
14. **Obituaries: a heading, or a type field?** Open, with a recommendation: **a heading** for v1. A biography is one text per person, so an obituary is a section of it ("## Obituary", with a toolbar shortcut that inserts it). A **type field on stories** (`story`, `obituary`, `letter`, `recipe`…) is the cheap, additive way to filter the Stories list later (one nullable text column, a filter chip), but it would add a choice to every new story; add it only when the list has enough stories to need filtering.
15. **Inline photos inside the story text?** Confirmed not for v1. The owner's idea is recorded as the design: `{1}`, `{2}`… on a line of its own inserts the nth linked photo full width, with no other options (section 6.1, "Reserved for later").
16. **Story alerts?** Confirmed: one switch, "New stories about people I follow", off by default (PR 10).

### Follow-ups the owner asked for (outside this plan's PRs)
- **Backlog issue [#95](https://github.com/pluginpath-ops/FamilyPhotoGallery/issues/95): file size tracking.** Total storage used (photos and files, by kind) and a list of files by size, biggest first, so large files are easy to find. The plan only prepares for it: `files.bytes` and the `files_bytes` index, and Manage → Files showing "N files · X GB". The issue will also cover photos' originals and the R2 orphan audit from the perf survey.

## 16. Risks
- **Stored XSS** through markdown or files is the main security risk. It is handled by the no-HTML renderer, the scheme allow-list, the attachment-only download route with a sandbox CSP, and the tests. A site-wide CSP header is a worthwhile follow-up on its own.
- **Leaks to share links** if one list or route forgets the viewer filter. PR 8 adds the leak tests, and until then viewers get nothing.
- **Storage growth from RAWs.** Made visible on Manage, with an optional cap.
- **Edit log growth from long bodies.** Bounded by the length cap and the save countdown.
- **Migration number races** with other open PRs. Renumber at merge time; the CI check catches it.
