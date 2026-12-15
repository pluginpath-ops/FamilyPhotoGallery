# Plan: move contributor functions out of the admin panel (issue #4)

Status: plan only, for the owner to review. No code changes. Written 2026-12-15 against `main` at `551ee13`.

## 1. The finding that shapes the plan

**The server already lets contributors do most of what sits in Admin → Library tools.** The routes behind Duplicates, Phone-size copies, Re-check faces and Copy requests use `requireUploader` (admin **or** `can_upload`), not `requireAdmin`. A non-admin contributor already reaches Duplicates and Requests through **More** (`public/js/more-page.js`, tabs shown when `!is_admin && can_upload`). So the gap is mostly **UI placement**, plus three real permission gaps (Trash restore, People merge, a read-only look at Phone-size copy settings). That keeps the work small and the risk low.

## 2. The real role model (from `src/auth.js` and friends)

There is no single "contributor password". Roles are per **browser (device)**, set by which password was typed and what the admin later allows:

| Role | How a browser gets it | What it is in code |
|---|---|---|
| **Viewer** | Open a view-only share link, a public site (`view_mode = public`), or be approved "View only" via Request access | `viewer` pseudo-device: `device.viewer`, no writes. `requireMember` refuses it |
| **Family member, untrusted** | Family password while `trust_mode = manual`, until the admin trusts it | `status = untrusted`. Edits are provisional; deleting only *flags* a photo for the admin |
| **Family member, trusted** | Family password (default `trust_mode = auto`) or approved "Family member" | `status = trusted`. Tags and edits count at once; may delete to trash and delete people |
| **Contributor (uploader)** | Admin ticks "Allow uploads" on a device; approved as "Contributor"; `upload_mode = everyone`; or warm-up mode | `can_upload = 1`. `requireUploader`: upload, rotate, find faces, Duplicates, Copy requests, make phone-size copies |
| **Admin** | Typing the admin password (`/api/login` or `/api/elevate`) | `is_admin = 1`, `can_upload = 1`, `status = trusted`. `requireAdmin` |
| **Warm-up** (temporary) | Site setting `warmup = on` | every *trusted* family browser gets `can_upload` plus `device.warmup`, which also unlocks People merge |

Notes that matter for the plan:
- Admin implies contributor (`can_upload` is forced on), so anything made contributor-level must still work for admins, in one place.
- "Contributor" in the UI means *can_upload*. "Trusted" is a separate axis and some actions (delete a person, regroup faces) already check it.
- The Share Sheet code (`src/share.js`) acts for the browser that made it, so it inherits that browser's role.
- Several routes are still named `/api/admin/...` even though they are not admin-only (the People merge, for one). Names are history, not permission.

## 3. Audit: every admin function, sorted

Admin today = 4 sidebar groups, 10 pages (`public/js/lib/admin-tabs.js`). "Server today" is what the route checks now.

| # | Function (Admin location) | Server today | Proposed owner | Reason |
|---|---|---|---|---|
| 1 | Browsers & devices: list, trust/untrust, block, allow uploads, revert all, group/separate (`/api/admin/devices`, `/api/admin/sync/*`) | `requireAdmin` | **Admin** | Grants and removes power over other people's browsers |
| 2 | Access requests: approve/deny (`/api/admin/access`) | `requireAdmin` | **Admin** | Decides who gets in |
| 3 | Copy requests page (`#/admin/requests`) | `requireUploader` (the API); page is in Admin | **Contributor** | Whoever can upload a better copy should see the asks. Already on More for non-admin uploaders |
| 4 | Edit log: everyone's edits and revert one (`/api/admin/edits`, `/revert`) | `requireAdmin` | **Admin** (all edits). Optional later: **Contributor** sees *own* browser's edits | Reverting other people's work is moderation. Own-edit undo already exists (`/api/edits/undo`, 10 min) |
| 5 | Library tools → Duplicates (`/api/dupes*`) | `requireUploader` | **Contributor** | Pure curation. Delete = to trash (trusted) or flag (untrusted), undoable. Original file names stay admin-only (`src/dupes.js:107`) |
| 6 | Library tools → Trash: list, restore a deleted photo (`?trash=1`, `/api/admin/photos/:id/restore`) | `requireAdmin` | **Split.** Restore of *deleted* photos: **trusted contributor**. Review of *flagged* photos, and the list of everything: **Admin** | See section 5. Flagged photos are an untrusted browser's delete request and the admin is the reviewer |
| 7 | Trash → Delete forever (`/api/admin/photos/:id/purge`) | `requireAdmin` | **Admin** | Irreversible, erases R2 files |
| 8 | Library tools → Phone-size copies: **make** the copies (`/api/mid/todo`, `saveMid`) | `requireUploader` | **Contributor** | Maintenance work that runs in the browser; API already open |
| 9 | Phone-size copies: **change** edge/quality (`/api/admin/settings` `mid_edge`, `mid_quality`; `/api/mid/sample`) | `requireAdmin` | **Admin** | A site-wide setting that makes every contributor's browser redo every photo's copy (R2 writes, battery, time) |
| 10 | Library tools → Re-check faces in turned photos (`/api/faces/recheck*`) | `requireUploader` | **Contributor** | Same as finding faces on a photo, in bulk; already client-side compute (matches the "browser-side compute" decision) |
| 11 | Library tools → Export all metadata (`GET /api/export`) | `requireAdmin` | **Admin** | Includes original file names and raw-file links, which are the admin's to see. A selection export (`POST`) is already open to everyone |
| 12 | Library tools → Search index rebuild (`/api/admin/reindex`) | `requireAdmin` | **Admin** | Heavy write loop, only after a backup restore. Nobody else needs it |
| 13 | Family tree: GEDCOM import, undo import (`/api/admin/family/import/*`, `refs`, `imports`) | `requireAdmin` | **Admin** | Bulk creation of people and links from a file. One typo creates hundreds of rows (undoable, but only by batch) |
| 14 | Family tree: export | reads `/api/family` (any member) | **Everyone** (already) | Check where the Export button lives; if only on the admin page, give it a place on the Family view too |
| 15 | People: merge (`POST /api/admin/people/merge`) | admin, or `warmup` | **Trusted contributor** (owner decision, Q3) | Day-to-day tidy-up ("Bob" and "Robert"). Each photo move is a normal revertible edit. The name is wrongly under `/api/admin` |
| 16 | General: warm-up, new browsers (trust mode), who can upload, camera date and place (`/api/admin/settings`) | `requireAdmin` | **Admin** | These *are* the permission system |
| 17 | General: Request access switch and limits | `requireAdmin` | **Admin** | Opens the front door |
| 18 | Sharing: who can view (private / public) | `requireAdmin` | **Admin** | Publishes the whole archive |
| 19 | Sharing: list of **everyone's** view-only links, turn off any (`/api/admin/shares`, revoke) | `requireAdmin` (list); revoke is by owner or admin | **Admin** for the all-links list | A contributor already makes and revokes *their own* links (`/api/shares`, More → Share links) |
| 20 | Alerts & email: master switch, mail status, dry-run, test, preview (`/api/admin/alerts*`) | `requireAdmin` | **Admin** | Sends mail on the site's behalf |
| 21 | Alerts & email: approve/deny "link me to this person" (`/api/admin/alerts/links`) | `requireAdmin` | **Admin** | Decides who is told about whom. Privacy-sensitive |
| 22 | Appearance (colours, via `/api/admin/settings`) | `requireAdmin` | **Admin** | Site-wide look |
| 23 | Admin password form (More → Admin) | n/a | **Everyone** (already) | Only the entry point |

**Result.** Move to the contributor UI: rows 3, 5, 8, 10, and the restore half of 6; move to a trusted contributor: row 15. Everything else stays admin, for the reasons in the table.

## 4. Where the contributor functions live

### 4.1 A "Library" page for anyone who can upload

New page `#/library` ("Library tools" on screen), built from the same `rowsCard` / `statusRow` pieces and following `docs/design.md` (tool and status rows: name, one line, status coloured by role, button on the right; a phone gets one row per tool with the button under it).

Rows, in this order: **Duplicates** (status "N to check"), **Copy requests** (N open), **Phone-size copies** (N of M done), **Re-check faces** (N to re-check), **Deleted photos** (N; restore, trusted only). Duplicates, Requests and Phone-size copies keep their own sub-pages: `#/library/dupes`, `#/library/requests`, `#/library/copies`, with a "‹ Library tools" back link exactly as Admin does today.

Reasoning for a new page rather than loading more into More: More's tabs are already seven wide on a phone (You, Alerts, My devices, Share links, Duplicates, Requests, Admin) and scroll sideways. One "Library" tab replaces the two contributor tabs and has room to grow.

### 4.2 How people get there

- **Phone:** More → **Library** tab (replaces Duplicates and Requests tabs). The bottom bar stays at six items; it must not gain a seventh. The existing "N flagged / N requests" chips on the photo grid link to `#/library/...` (today `#/admin/requests`, `app.js:355`).
- **Desktop:** same More page, plus a **Library tools…** button in the menu under the initial (`meMenu`, `app.js:195`) beside "Alerts…" and "My devices…", shown when `can_upload || is_admin`.
- **Upload page:** its existing "Possible duplicates" link becomes `#/library/dupes` for everyone (today it forks on `is_admin`, `upload.js:720`), and gains a "Library tools" link.
- **Admin:** the Photos group keeps **Edit log**, **Trash review**, and a shrunken **Library tools** (Export all metadata, Search index). It adds a one-line pointer "Duplicates, copy requests, phone-size copies and face re-check are now under Library tools in More" that disappears after one release.
- **Badges:** the count badge on Admin/More stays admin-only (it counts access requests, untrusted browsers, links, flagged). Contributors get no new badge; the Library page shows its own counts. (Open question Q5.)

### 4.3 Phone-size copies for a contributor

A contributor sees "N of M done" and **Make copies**, and the current spec as text ("1024 px at quality 0.75"). The "Try other settings" comparison and its Save are admin-only and show "Only the admin can change this" for others. `midTodo` already returns the spec, so no new endpoint.

## 5. Server permission changes

Most of the "move" costs no server change because the API already allows uploaders. What changes:

| Route | Today | Change |
|---|---|---|
| `GET /api/photos?trash=1` (`photos.js:78`) | `requireAdmin` | Admin sees all (deleted + flagged). A **trusted uploader** sees **only `deleted_at IS NOT NULL`** photos. Anyone else: 403 as today. Add `requireTrustedUploader` |
| `POST /api/admin/photos/:id/restore` (`admin.js:245`) | `requireAdmin` | Add `POST /api/photos/:id/restore`. Trusted uploader may restore a **deleted** photo; clearing a **flag** stays admin. Keep the old path for admin as an alias for one release (old pages in open tabs and the service worker cache) |
| `POST /api/admin/people/merge` (`people.js:86`) | admin or `warmup` | If Q3 = yes: trusted uploader. Add `POST /api/people/merge`, keep the old path |
| `POST /api/admin/photos/:id/purge` | `requireAdmin` | **No change** |
| Dupes, requests, mid copies, faces recheck | `requireUploader` | **No change** (add tests that pin it) |
| `/api/admin/settings` (incl. `mid_*`) | `requireAdmin` | **No change** |
| `GET /api/export` (full) | `requireAdmin` | **No change** |
| Everything in rows 1, 2, 4, 7, 11, 12, 13, 16 to 22 | `requireAdmin` | **No change** |

New helper in `src/auth.js`, next to the others:

```js
// Trusted contributors: can upload AND the admin has not made their edits provisional.
export const requireTrustedUploader = (device) => {
  requireUploader(device);
  if (!device.is_admin && device.status !== "trusted") throw new HttpError(403, "Only trusted browsers can do this.");
};
```

**Abuse and safety of widening access**
- *Restore* is low risk: it only un-hides a photo, and it is an edit in the log. Restricting contributors to deleted (not flagged) photos stops an untrusted browser from overriding the admin's review of its own flags, and stops a contributor from "un-doing" a flag the admin hasn't looked at.
- *Purge stays admin* because it erases R2 objects.
- *Merge* is the riskiest widening: a mistaken merge hides a person and moves faces, tags and points. Photo-tag moves are revertible edits, but un-hiding the person and un-moving faces is not one click. Mitigation: trusted uploaders only, a confirm dialog naming both people, and the merge is logged. If the owner is uneasy, leave it admin plus warm-up (the plan works either way).
- *Files not widened:* full export (file names), settings, alerts, device control, family import.
- A blocked or untrusted browser gets nothing new, because the checks are on the device row at request time. Revoking uploads removes Library access at once.
- Rate limits: the edit rate limiter already applies to non-warm-up contributors; restore and merge go through `applyPhotoEdits` so they are covered. Nothing new needs a limiter.

## 6. Old-URL redirects

All client-side in `lib/admin-tabs.js` (`adminRoute`) and the router in `app.js`; the existing `admin-tabs.test.mjs` pins them.

| Old address | New address (for anyone who can upload) | Notes |
|---|---|---|
| `#/admin/requests` | `#/library/requests` | |
| `#/admin/tools/dupes`, `#/admin/dupes`, `#/admin/tools?open=dupes` | `#/library/dupes` | already redirect inside admin; add the hop out |
| `#/admin/tools/copies`, `#/admin/tools?open=copies` | `#/library/copies` | |
| `#/admin/tools?open=faces` | `#/library` (row scrolled into view) | |
| `#/admin/tools/trash`, `#/admin/trash` | stays under Admin for admins; `#/library` Deleted photos for others | |
| `#/more/dupes`, `#/more/requests` | `#/library/dupes`, `#/library/requests` | these already exist for non-admin uploaders |
| `#/admin/tools?open=export`, `?open=search` | unchanged | |
| A non-admin opening any `#/admin/...` | Today lands on More. Becomes: the mapped Library page if one exists, else More | `app.js:769` already has a small map for this |

The whole table is dead code after one release for anyone who bookmarked, so keep it, small and tested, for at least a month; no server redirects are needed because these are hash routes. API aliases are in section 5.

## 7. Tests to add

Follow existing `test/*.test.mjs` style (the in-memory D1 in `test/d1.mjs`, helpers in `test/helpers.mjs`).

1. **Role matrix test** (new, `test/roles.test.mjs`): for each route in section 3, call it as viewer, untrusted member, trusted member, uploader, trusted uploader, admin, and a warm-up browser, and assert allowed or 403. This is the guard that keeps "moving" from silently widening. Write it **first**, against today's behaviour, so the later PRs show only the intended diffs.
2. Trash: a trusted uploader lists only deleted photos, not flagged ones; restoring a flagged photo is 403 for them; admin restores both; an untrusted uploader gets 403 on all.
3. Restore is a logged edit and appears in the Edit log (and bumps `rev`, so other browsers refresh).
4. Merge (if Q3 yes): trusted uploader OK, untrusted 403, plain member 403, old path still works, a warm-up browser still works.
5. `adminRoute` and the new `libraryRoute`: every old address in section 6 maps as listed, junk goes to the Library home; run in the existing `admin-tabs.test.mjs`.
6. Nav visibility: `Library` appears for `can_upload` and `is_admin`, not for member or viewer; the Admin sidebar no longer lists the moved items (pure function test over `ADMIN_GROUPS`).
7. Phone-size copies: a contributor's `saveMid` works; `POST /api/admin/settings {mid_edge}` is 403 for them.
8. A browser run on a throwaway `wrangler dev` (as the design pass did): Library at phone width and desktop, light and dark, with each role, checking tap-target sizes against `docs/design.md`.

## 8. PR breakdown (dependency order)

Sizes: S under about 100 lines, M under about 400, L more.

1. **S: Pin the role matrix.** `test/roles.test.mjs` against current behaviour, no source change. Everything below rebases on it.
2. **M: Library page and routing.** `public/js/library-page.js`, `lib/library-tabs.js`, router entry, More tab, menu button, Upload-page links. Duplicates, Requests, Phone-size copies and Re-check faces move; the admin pages stop listing them; redirects and `admin-tabs` tests. **No server change.** Depends on 1.
3. **S: Admin cleanup and docs.** Shrink admin Library tools to Export + Search index + Trash review; fix `LEADS`, `WAITING` and nav statuses; README and `docs/design.md` (Admin navigation pattern now says "Library tools lives in More"). Can fold into 2 if the owner prefers one reviewable PR; keep apart if 2 grows past M.
4. **M: Deleted photos for trusted contributors.** `requireTrustedUploader`, trash list filtering, `POST /api/photos/:id/restore`, the Library row, tests 2 and 3. Depends on 2.
5. **S: People merge for trusted contributors.** Only if Q3 = yes: `POST /api/people/merge`, guard, People-page buttons, test 4. Independent of 2 to 4; can land any time after 1.
6. **S (optional): My edits.** A "My edits" view on the Library page with revert for this browser's own recent edits. Needs a new `GET /api/edits/mine` plus a revert-own route. Skipped unless the owner wants it (Q6).

Order: 1, 2, 3, then 4 and 5 in either order, 6 last. After 2 the owner already has the main answer to issue #4; 4 and 5 are the real permission changes and can be reviewed (and refused) one at a time.

## 9. Open questions for the owner (recommended answers)

1. **Is a new Library page the right home, rather than leaving the tools in More?** *Recommend yes.* One tab replaces two, leaves room, and the same page works for admins and contributors, so there is one copy of each tool instead of two (today admin has one, More has another).
2. **Should admins also use the Library page instead of seeing the tools in Admin?** *Recommend yes.* Admin keeps only what is truly admin. Admins reach Library from More, the menu and the Upload page; the Admin sidebar shows a short pointer for the first release.
3. **Should trusted contributors be allowed to merge people?** *Recommend yes, with a confirm dialog naming both people,* since it is everyday tidy-up and the code already allows it in warm-up mode. If you would rather keep a human gate, say no and PR 5 is dropped.
4. **Should a trusted contributor be able to restore deleted photos (not flagged ones)?** *Recommend yes.* Someone who can delete to trash should be able to un-delete their own mistake without asking you. Flag review and "Delete forever" stay with you.
5. **Should contributors see a count badge (like your red dot) for things waiting in Library?** *Recommend no.* Counts like "5 to check" show inside the Library page. A badge on the bottom bar would nag people for work that is optional.
6. **Do you want a "My edits" view for contributors (PR 6)?** *Recommend later.* The 10-minute Undo pill already covers mistakes; a wider view mostly helps the admin reviewing others, which stays in the Edit log.
7. **Should Phone-size copies settings stay admin-only?** *Recommend yes.* Contributors can run the job; only you pick the size, because a change makes every browser redo every photo.
8. **Export all metadata includes original file names. Keep it admin-only?** *Recommend yes,* matching how Duplicates and Requests already hide file names from non-admins. Selection export stays open to all.
9. **How long to keep the old-address redirects and API path aliases?** *Recommend one month, then delete them.*
10. **Naming:** "Library tools" (matches Admin's current name and the README) or "Tidy up" (plainer for a family)? *Recommend "Library tools"* for continuity; the design guide asks for plain words, so happy to switch if you prefer.

## 10. Risks

- Three API routes keep their `/api/admin/` names while no longer being admin-only. That is confusing for anyone reading the code; the alias PRs add the clean names, and the old ones can go after the transition.
- The Admin sidebar change touches `admin-page.js` and `admin-tabs.js`; the parallel tap-target pass (#61) works in the CSS. Different files, but **PR 2 and 3 should land after #61** to avoid rebasing `app.css` rules for `.admin-nav` and the new Library page.
- The role matrix test depends on `device.status` and `device.can_upload` setup helpers that may need adding to `test/helpers.mjs`.
