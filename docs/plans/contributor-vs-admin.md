# Plan: move contributor functions out of the admin panel (issue #4)

Status: plan only. **Owner answers to the open questions are in section 9 and are folded into the plan below.** No code changes. Written 2026-12-15 against `main` at `551ee13`.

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
| 11 | Library tools → Export all metadata (`GET /api/export`) | `requireAdmin` | **Contributor** (owner decision, Q8) | Moves to Manage. Original file names and raw-file links are removed from the contributor's copy (see section 5); the admin keeps the full version |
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

**Result.** Move to the contributor UI: rows 3, 5, 8, 10, 11 and the restore half of 6; move to a trusted contributor: row 15. Row 11 (Export) opens to contributors without the file names. Everything else stays admin, for the reasons in the table.

## 4. Where the contributor functions live

### 4.1 A "Manage" page for anyone who can upload

New page `#/manage` ("Manage" on screen), built from the same `rowsCard` / `statusRow` pieces and following `docs/design.md` (tool and status rows: name, one line, status coloured by role, button on the right; a phone gets one row per tool with the button under it).

Rows, in this order: **Duplicates** (status "N to check"), **Copy requests** (N open), **Phone-size copies** (N of M done), **Re-check faces** (N to re-check), **Deleted photos** (N; restore, trusted only), **Export all metadata** (JSON and CSV buttons, as in Admin today). Six rows, no new controls beyond what each tool already has. Duplicates, Requests and Phone-size copies keep their own sub-pages: `#/manage/dupes`, `#/manage/requests`, `#/manage/copies`, with a "‹ Manage" back link exactly as Admin does today.

Reasoning for a new page rather than loading more into More: More's tabs are already seven wide on a phone (You, Alerts, My devices, Share links, Duplicates, Requests, Admin) and scroll sideways. One "Manage" tab replaces the two contributor tabs and has room to grow.

### 4.2 How people get there (no new buttons)

The owner is tight on space, so **nothing is added to the bottom bar, the header or the menu under the initial.** Navigation only gets *smaller*:

- **Phone and desktop:** More → one **Manage** tab, replacing the **Duplicates** and **Requests** tabs (seven tabs become six). Same tab strip, same place; shown when `can_upload || is_admin`.
- **Existing links are re-pointed, not added:** the grid chips ("N flagged", "N requests", `app.js:355`) and the Upload page's "Possible duplicates" link go to `#/manage/...` for everyone (today they fork on `is_admin`).
- **Admin:** the sidebar's Photos group keeps **Edit log**, **Trash** (review flagged photos, delete forever) and a shrunken **Library tools** (Search index only). The moved tools disappear from Admin at once, with no pointer (owner: migrate immediately). Admin's own link to Manage is the existing More button, as for any contributor.
- **Badges:** the count badge on Admin/More stays admin-only. Contributors get no new badge; Manage shows its own counts inside (owner decision, Q5).

### 4.3 Phone-size copies for a contributor

A contributor sees "N of M done" and **Make copies**, and the current spec as text ("1024 px at quality 0.75"). The "Try other settings" comparison and its Save are admin-only and show "Only the admin can change this" for others. `midTodo` already returns the spec, so no new endpoint.

## 5. Server permission changes

Most of the "move" costs no server change because the API already allows uploaders. What changes:

| Route | Today | Change |
|---|---|---|
| `GET /api/photos?trash=1` (`photos.js:78`) | `requireAdmin` | Admin sees all (deleted + flagged). A **trusted uploader** sees **only `deleted_at IS NOT NULL`** photos. Anyone else: 403 as today. Add `requireTrustedUploader` |
| `POST /api/admin/photos/:id/restore` (`admin.js:245`) | `requireAdmin` | Add `POST /api/photos/:id/restore`. Trusted uploader may restore a **deleted** photo; clearing a **flag** stays admin. Rename, no alias (owner: migrate immediately). The service worker version bump already reloads open pages |
| `POST /api/admin/people/merge` (`people.js:86`) | admin or `warmup` | If Q3 = yes: trusted uploader. Rename to `POST /api/people/merge`; no alias |
| `POST /api/admin/photos/:id/purge` | `requireAdmin` | **No change** |
| Dupes, requests, mid copies, faces recheck | `requireUploader` | **No change** (add tests that pin it) |
| `/api/admin/settings` (incl. `mid_*`) | `requireAdmin` | **No change** |
| `GET /api/export` (full) | `requireAdmin` | Open to uploaders (owner, Q8), but for a non-admin the `original_filename`, `raw_filename`, `scanned_at` and `source` fields are left out (the `%ADMIN%` part of the query in `photos.js`). Admin still gets everything |
| Everything in rows 1, 2, 4, 7, 12, 13, 16 to 22 | `requireAdmin` | **No change** |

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
- *Not widened:* settings, alerts, device control, family import. The full export is widened but cannot reveal file names or raw-file links.
- A blocked or untrusted browser gets nothing new, because the checks are on the device row at request time. Revoking uploads removes Manage access at once.
- Rate limits: the edit rate limiter already applies to non-warm-up contributors; restore and merge go through `applyPhotoEdits` so they are covered. Nothing new needs a limiter.

## 6. Old-URL redirects

All client-side in `lib/admin-tabs.js` (`adminRoute`) and the router in `app.js`; the existing `admin-tabs.test.mjs` pins them.

| Old address | New address (for anyone who can upload) | Notes |
|---|---|---|
| `#/admin/requests` | `#/manage/requests` | |
| `#/admin/tools/dupes`, `#/admin/dupes`, `#/admin/tools?open=dupes` | `#/manage/dupes` | already redirect inside admin; add the hop out |
| `#/admin/tools/copies`, `#/admin/tools?open=copies` | `#/manage/copies` | |
| `#/admin/tools?open=faces` | `#/manage` (row scrolled into view) | |
| `#/admin/tools/trash`, `#/admin/trash` | stays under Admin for admins; `#/manage` Deleted photos for others | |
| `#/more/dupes`, `#/more/requests` | `#/manage/dupes`, `#/manage/requests` | these already exist for non-admin uploaders |
| `#/admin/tools?open=export`, `?open=search` | unchanged | |
| A non-admin opening any `#/admin/...` | Today lands on More. Becomes: the mapped Manage page if one exists, else More | `app.js:769` already has a small map for this |

The whole table is dead code after one release for anyone who bookmarked, so these are hash routes, so no server redirects are needed. Owner decision (Q9): **migrate immediately**: no old API paths are kept alive and no "moved" pointer is shown in Admin. Only this small client table stays so bookmarks still land somewhere sensible; delete it whenever you like.

## 7. Tests to add

Follow existing `test/*.test.mjs` style (the in-memory D1 in `test/d1.mjs`, helpers in `test/helpers.mjs`).

1. **Role matrix test** (new, `test/roles.test.mjs`): for each route in section 3, call it as viewer, untrusted member, trusted member, uploader, trusted uploader, admin, and a warm-up browser, and assert allowed or 403. This is the guard that keeps "moving" from silently widening. Write it **first**, against today's behaviour, so the later PRs show only the intended diffs.
2. Trash: a trusted uploader lists only deleted photos, not flagged ones; restoring a flagged photo is 403 for them; admin restores both; an untrusted uploader gets 403 on all.
3. Restore is a logged edit and appears in the Edit log (and bumps `rev`, so other browsers refresh).
4. Merge (if Q3 yes): trusted uploader OK, untrusted 403, plain member 403, a warm-up browser still works.
5. `adminRoute` and the new `manageRoute`: every old address in section 6 maps as listed, junk goes to the Manage home; run in the existing `admin-tabs.test.mjs`.
6. Nav visibility: `Manage` appears for `can_upload` and `is_admin`, not for member or viewer; the Admin sidebar no longer lists the moved items (pure function test over `ADMIN_GROUPS`).
7. Phone-size copies: a contributor's `saveMid` works; `POST /api/admin/settings {mid_edge}` is 403 for them.
8. A browser run on a throwaway `wrangler dev` (as the design pass did): Manage at phone width and desktop, light and dark, with each role, checking tap-target sizes against `docs/design.md`.

## 8. PR breakdown (dependency order)

Sizes: S under about 100 lines, M under about 400, L more.

1. **S: Pin the role matrix.** `test/roles.test.mjs` against current behaviour, no source change. Everything below rebases on it.
2. **M: Manage page and routing (includes Export).** `public/js/manage-page.js`, `lib/manage-tabs.js`, router entry, More tab, re-pointed grid chips and Upload-page link (no new buttons). Duplicates, Requests, Phone-size copies and Re-check faces move; the admin pages stop listing them; redirects and `admin-tabs` tests. **No server change.** Depends on 1.
3. **S: Admin cleanup and docs.** Shrink admin Library tools to Search index (Trash review stays its own page); fix `LEADS`, `WAITING` and nav statuses; README and `docs/design.md` (Admin navigation pattern now says "Manage tools lives in More"). Can fold into 2 if the owner prefers one reviewable PR; keep apart if 2 grows past M.
4. **M: Deleted photos for trusted contributors.** `requireTrustedUploader`, trash list filtering, `POST /api/photos/:id/restore`, the Manage row, tests 2 and 3. Depends on 2.
5. **S: People merge for trusted contributors.** Only if Q3 = yes: `POST /api/people/merge`, guard, People-page buttons, test 4. Independent of 2 to 4; can land any time after 1.
6. **S (optional): My edits.** A "My edits" view on the Manage page with revert for this browser's own recent edits. Needs a new `GET /api/edits/mine` plus a revert-own route. Skipped unless the owner wants it (Q6).

Order: 1, 2, 3, then 4 and 5 in either order, 6 last. After 2 the owner already has the main answer to issue #4; 4 and 5 are the real permission changes and can be reviewed (and refused) one at a time.

## 9. Open questions: owner's answers

1. **Is a new page the right home? What is in it?** Yes, as long as it adds no buttons. It is the **Manage** tab inside More (replacing Duplicates and Requests). Contents: Duplicates, Copy requests, Phone-size copies, Re-check faces, Deleted photos, Export all metadata. See 4.1 and 4.2.
2. **Admins use it too, instead of Admin?** Yes. Admin keeps only admin-only things.
3. **Trusted contributors may merge people?** Yes (PR 5 is in).
4. **Trusted contributors may restore deleted (not flagged) photos?** Yes (PR 4 is in).
5. **Count badge for contributors?** No.
6. **"My edits" view?** Later (PR 6 stays parked).
7. **Phone-size copy settings admin-only?** Yes.
8. **Export all metadata admin-only?** No. It opens to contributors; my reading is that file names and raw-file links are still left out for non-admins (section 5). *Say so if you want them to see those too.*
9. **Keep old addresses and API paths for a transition?** No: migrate immediately (section 6).
10. **Name?** "Manage".

## 10. Risks

- Three API routes keep their `/api/admin/` names while no longer being admin-only. That is confusing for anyone reading the code; the alias PRs add the clean names, and the old ones can go after the transition.
- The Admin sidebar change touches `admin-page.js` and `admin-tabs.js`; the parallel tap-target pass (#61) works in the CSS. Different files, but **PR 2 and 3 should land after #61 (the tap-target PR is #78, still open when this was written)** to avoid rebasing `app.css` rules for `.admin-nav` and the new Manage page.
- The role matrix test depends on `device.status` and `device.can_upload` setup helpers that may need adding to `test/helpers.mjs`.
