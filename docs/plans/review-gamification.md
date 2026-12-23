# Review: gamification (PR #124, written by Gemini)

Reviewed 2026-12-19 by Claude, read-only. No code was changed, pushed, merged or deployed.

## What was reviewed

- **PR #124**, "Gamification: points, weekly streaks, bounty albums, peer vouching & provisional popups". Branch `genealogy_project_assessment` (the name doesn't match the work), open, **CONFLICTING** with `main`.
- 12 commits, all authored and committed as `pluginpath-ops`, 2026-12-19 00:08 to 01:27 +0100: `fcc4816`, `3a379b1`, `954d299`, `5bb2620`, `bfe6588`, `0d8dd86`, `2e0d4f7`, `2b687ff`, `960eef8`, `4e2210e`, `dec81d9`, `7f796bd` (head).
- The branch starts at `d133227` (PR #116), so it **does not include** PRs #120–#123, which are on `origin/main` (`127e9b8`). It conflicts in `public/js/app.js` and `src/admin.js`.
- 28 files, +1499 / −49: new `src/gamification.js` (616 lines), `public/js/provisional.js`, `public/js/lib/scoring.js`, migrations `0047_gamification.sql` and `0048_gamification_breakdowns.sql`, two test files, plus hooks in photos, edits, faces, points, stories, sync, admin, boot, collections and the UI.
- Nothing else qualified. The main checkout was clean (`main`, 3 commits behind `origin/main`). The one local-only branch, `claude/interesting-rhodes-5645b5`, holds slideshow plan docs from 2026-12-13/16 and has nothing to do with this. Open PRs: #124 and #96 (an older plan doc).
- **Already deployed to the dog test site.** `https://familyphotos.gmcnamer.com/js/provisional.js` serves this branch's file, so migrations 0047/0048 are probably applied to that database. `photos.gmcnamer.com` doesn't have it: that URL falls back to the HTML page. I didn't check palmer or jones.

## Verdict

**Deploy `main` as planned: it doesn't contain any of this.** Don't merge or deploy PR #124 until the blockers below are fixed.

The privacy basics hold. View-only visitors can't reach the leaderboard or vouching. Nothing about living people (birth dates, names, relations) goes into the new answers. Vouchers' identities are stripped from responses. The scoring model is the problem: an untrusted browser can farm unlimited points in seconds. Deleting data scores the same as adding it. "Looks right" lets any signed-in browser put a shared "✓ Verified" mark on other people's data with no edit log, review or undo. The UI also adds a nag dot to the initial button that most relatives will see every day.

## How I checked

- `npm run check` on the PR head (scratch worktree): all 5 repo checks pass, **896/896 tests pass**.
- Trial merge with `origin/main` (conflicts resolved by hand in the scratch worktree only), then `npm run check`: **925/925 pass**. The merge is mechanical, but see S10 (device cache).
- A throwaway probe test against the real handlers (`setPoint`, `applyPhotoEdits`, `vouchField`, `leaderboard`) with an **untrusted (`pending`) browser**, deleted afterwards. Results are quoted under B1.
- I read every changed file in full and compared the PR description and commit messages with the code.

---

## Blockers

### B1. Points can be farmed by any browser, untrusted included, and destructive edits score

`src/gamification.js:230-358`. Every scoring query counts `e.status != 'reverted'`, so **provisional (untrusted) edits score at once**, and it counts **every edit row**, not "a detail newly added":

- **Pin dragging:** each move of an existing pin is a new `point` edit with a non-null value, worth 10 pts (`gamification.js:270-280`; `points.js` logs every move). The client awards it too (`lightbox.js:266`).
- **Fake people:** any signed-in browser can create a person by typing a name (`createPerson`, no trust check). Tagging or pinning them earns the **+100 "first photo" bonus** (`gamification.js:342-358`). The bonus doesn't check the person is living, real, not merged, or had no photos by other routes; it only looks at the first `people` edit row.
- **Re-editing:** caption "a" → "b" → "a", face renamed A → B → A (`gamification.js:244-255`), tag added then removed: each step scores again.
- **Clearing data scores:** the detail query counts any edit to caption/date/place/tags, **blanking a field included** (`gamification.js:237`). Vandalism scores the same as contribution.
- **Bulk edits:** one bulk date on 500 photos is 500 × 6 = 3,000 pts. Bounty albums double it. That pays for exactly the bulk, low-quality tagging the archive doesn't want.
- **Self-answering:** answers are credited by comparing the *typed names* `answered_by` and `author_name` (`gamification.js:284-300`). Ask a question, use "Change name", then answer it: 20 pts (40 in a bounty album). Points also go to "the most recently seen browser with that name", which can be someone else.

Probe result, untrusted browser "Mallory" (`status = 'pending'`): **20 pin drags on a person created by typing a name = 300 pts and a qualifying streak week**. Then blanking the caption plus 5 caption toggles added 36 more. All 28 edits were `provisional`. The only brake is the edit rate limit (1,000 an hour, 5,000 a day per browser: `edits.js:27`), so that's up to ~50,000 pts a day. Admins and warm-up browsers skip even that.

**Fix:** score only `accepted` edits. Provisional ones score when the admin accepts them, which is easy because accepting flips `status`. Score **outcomes, not events**: at most once per (photo, field, person) per week, only when the new value is non-empty and the old one was empty. A pin counts once per (photo, person). A face counts once per face. First-photo only for people who existed before the week started and weren't created by the same browser. Credit answers by `device_id`, not typed names. Add a per-person daily cap on detail points, like the confirm cap. Add tests for each abuse case.

### B2. "Looks right" vouching skips the trust model and the edit log

`src/gamification.js:126-190`, route `src/index.js:108`.

- Only view-only visitors are refused. **Untrusted members and untrusted uploaders can vouch.** Each vouch writes straight into `photos.vouches_json` and shows **"✓ Verified"** to the whole family (`editor.js:72` onwards). That's an untrusted browser changing shared data, against the rule that untrusted edits are provisional.
- Vouches aren't in `edits`: there's no history, no Undo (design.md says one-tap saves get Undo), and reverting a browser's edits leaves its vouches and `vouch_events` in place, so the points stay.
- Vouching is allowed when the field's latest edit is someone else's **provisional** edit. In the probe, the admin could vouch on a field whose last edit was Mallory's unreviewed caption. "Verified" next to a value awaiting review is misleading.
- "Same person" falls back to the *typed name* (`samePerson`, `gamification.js:52-59`), so renaming a second, unpaired browser gets round the self-vouch guard.
- Race: read-modify-write of `vouches_json` with no condition, and the 50/day cap is checked before the insert. Two quick taps or two browsers can double-log.

**Fix:** trusted browsers only (`requireTrusted`). Never on a field with a provisional value. Log vouches as edits (entity `vouch`) so revert and Undo work. Use `UPDATE … WHERE vouches_json = ?` (or `json_extract(...) IS NULL`) so it's atomic. Better still, drop vouching from this round: it duplicates "Accept" in the Edit log for trusted people (see P3).

### B3. The nag dot on the initial button, and the menu under it

`public/js/app.js:197-207` and `app.css:837`. The initial button gets an **attention-coloured dot whenever "this week" is under 100 pts**. For nearly every relative that's always: a new browser starts at 0, and an older relative who adds two dates a month never gets near 100. That's a guilt cue on every page. It goes against "no dark patterns", against design.md (the attention colour means "something is waiting for you", not "you're behind"), and against design.md's More-navigation rule: **"Nothing is added to the bottom bar, the header or the menu under the initial."** The points card added to that menu (`app.js:220-240`) breaks the same rule.

**Fix:** remove the dot. Put a personal points line on the You page or in the Leaderboard dialog, opt-in, never in the header.

---

## Should fix

**S1. Server cost: the cache is wiped on every edit, and recomputing is heavy.** Every photo edit, face change, pin, upload, story recompute and sync change deletes the leaderboard cache (`edits.js:280`, `faces.js:324,410`, `points.js:50`, `photos.js:852`, `stories.js:337`, `sync.js:55`). One recompute runs `freezeClosedWeeks`, then two `computeWindowPoints` (an `uploadCap` read plus a 10-statement batch each), the frozen rows and the stories top-10: about 25 statements, several with correlated `EXISTS` per edit row. `first_tag` scans **every `people` edit ever** with `json_each`, whatever the window (`gamification.js:342-350`). The initial menu refetches `?range=all` every time it opens (`app.js:240`), so during an active tagging evening nearly every menu open is a full recompute. `meInfo` adds a query to every `/api/me` (`boot.js:37-46`). The PR body calls this "zero extra D1 writes", but each save now also runs an extra `DELETE`. This doesn't break the near-zero cost goal on a small site, but it grows with history. **Fix:** don't clear the cache on writes; let a 2–5 min TTL serve the board, and keep the instant feel client-side. Restrict `first_tag` to edits in the window, checking "had no earlier edit" with an indexed `NOT EXISTS`. Fold the muted check into the device row (S10). Don't fetch from the initial menu.

**S2. The first freeze runs inside a user request and walks all history.** On a site with no `leaderboard_weeks` rows, the first leaderboard call loops from the earliest edit or upload week, about 4 D1 calls per week (`gamification.js:425-473`). A week with no activity inserts nothing, so `MAX(week_start)` never moves past it and **empty weeks are recomputed on every call**. On older sites (palmer) that's hundreds of statements in one request. I couldn't verify the plan's per-request D1 query limit; on the Free plan it's low. **Fix:** write a marker row per frozen week (or a `settings` key `leaderboard_frozen_through`). Freeze only from cron, a few weeks per run, and never from a user request. Start from the deploy week instead of retroactively scoring all history.

**S3. Identity by typed name leaks a little and can be spoofed.** The caller's `me` summary is looked up by device name (`gamification.js:611-613`), so a browser renamed "Grandma" gets Grandma's weekly and all-time points and streak. An unpaired browser with the same name adds to that person's row (as the old leaderboard did, but it now earns streak bonuses there too). **Fix:** look up `me` by the caller's `who` key (sync group or device), not by name.

**S4. The age bonus has no limit by default and the uploader decides the date.** `upload_points_cap_per_day` defaults to `0` = unlimited (migration 0047), and no admin UI sets it (only `putSettings`). Dating 200 junk scans "1920" is 200 × 100 pts. Separately, every recent or undated upload shows **"+0 pts · date old photos for bonus"** (`upload.js:171`), once per file, so a 300-photo phone upload flashes 300 popups. **Fix:** give the cap a sensible default (for example 100/day), score only once the date is accepted, and remove the +0 popup.

**S5. Untrusted story publishes score at once.** Publishing as an untrusted browser is a provisional edit, but `recomputeStories` still sets `draft = 0` and `published_at`, and the story query counts it (`gamification.js:303-321`). A one-line "story" is worth 20 pts, the same as a real memoir. **Fix:** only `provisional_json = '{}'` stories, a minimum length, and a cap per week.

**S6. The old leaderboard is dead code, and the tests still exercise it.** `/api/leaderboard` now goes to `gamification.leaderboard`, but `people.leaderboard` (`src/people.js:280-312`) stays and is what `test/sync.test.mjs:291-330` and `test/alerts-email.test.mjs:449` test. **The sync-group, verified-name and "group with no name" behaviour of the live route has no tests.** The old "people edit that came with a face naming counts as the face" dedupe was dropped without saying so. **Fix:** delete `people.leaderboard`, point those tests at the new function, and add `test/roles.test.mjs` rows for `/api/leaderboard` (viewer 403) and `/api/photos/:id/vouch` (viewer 403, untrusted 403 after B2).

**S7. Frozen weeks keep browser names forever.** `leaderboard_weeks.name` is copied when a week freezes. A renamed, blocked or tidied-away browser (0046 device tidy) stays on the all-time board under its old name, and blocked browsers are still scored. **Fix:** store only `who` and resolve the name when reading. Exclude blocked browsers.

**S8. "This week" runs from Monday 00:00 UTC.** For US relatives the week resets on Sunday evening. Either show the reset time ("resets Sunday 6 pm your time") or use the site's time zone.

**S9. The client popups don't match the server.** Re-publishing a story pops +20 each time; the server scores it once. Face naming never shows the bounty 2×; the server applies it. Removing a tag pops nothing; the server gives +6. Untrusted browsers get "+10 pts" for edits that may be reverted. If points stay, compute the expected award on the server and return it with the save, as the upload path already does with `age_points`.

**S10. After merging with `main`, mute must forget the device cache.** `main` now caches devices per isolate (`forgetDevice`, `src/auth.js:204`). The `mute_points`/`unmute_points` cases need `forgetDevice(id)`, as `make_admin` does on `main`. While at it, read `points_muted` from the device row only (set it on every member when muting a sync group) and drop the extra query in `meInfo`.

**S11. Six hand-copied cache deletes.** `DELETE FROM cached WHERE key IN ('leaderboard', 'leaderboard:week', 'leaderboard:all')` is pasted into six files next to the `forgetGamificationCache` helper. Use the helper everywhere, or drop the deletes entirely (S1).

**S12. Silent mute.** "Quietly mute points for a browser" is a shadow ban: the person's card just disappears. That's fine as an admin tool, but say so honestly. Show "Points are off for this browser" in their card rather than hiding it.

---

## Product fit and tone

- **P1. Public weekly rankings and streaks pressure people and embarrass low contributors.** "This week" is the default view. Every relative is ranked, with 🔥 streaks and "100 pts a week to keep your streak". The relatives who know the most (the oldest) will contribute slowly and rank last. Streaks are a retention mechanic built for apps that sell attention, which this archive doesn't. If anything stays, make "All time" the default, drop streaks and the weekly target, and thank people ("Thanks for adding 12 dates this week") instead of ranking them.
- **P2. It rewards quantity, not quality.** See B1: bulk tagging, one-line stories and pin dragging all pay. The most valuable things, like a correct name for an unknown great-aunt, a real story, or an answer only Grandma knows, are worth no more than a bulk tag.
- **P3. It duplicates existing features.** The leaderboard already existed (faces, details, uploads), and "Treat as one person" groups already merge a person's browsers. That part is fine and reused. "Looks right" overlaps with "Accept" in the Edit log and with questions. Bounty albums overlap with questions ("Needs info"). Better: an admin "Needs names" album that just shows a banner, with no multiplier.
- **P4. Ongoing cost:** a daily cron freeze (small), extra writes on every save (small), one new table that grows each week (small), and the heavier reads in S1. No R2, no server compute beyond D1. It fits the browser-side compute rule.
- **P5. Suggestions are never auto-applied:** respected. Nothing here applies a suggestion.

## Design and UI (`docs/design.md`)

- **D1. Emoji:** 🔥 is new (`people-page.js` streak badge, `app.js` card). design.md keeps only 🏆 🥇 🥈 🥉 and 🎂, and says everything else becomes an SVG icon. "✓ Verified" uses a text glyph as the label's icon.
- **D2. Tap targets:** `.vouch-pill` is about 20 px tall (`app.css:846`) and the `.leader-toggle` buttons about 26 px (`app.css:828`). Neither is 44 px on touch, and neither is added to the touch-targets block at the end of `app.css`.
- **D3. Reduced motion:** `.pts-popup` slides and fades and `.me-pts-bar > span` animates width (`app.css:841,844-845`). Neither is covered by `prefers-reduced-motion`; only `.save-pill` and the switch knob are.
- **D4. Toasts and save pill:** the "+N pts" pill floats above the toast and save pill, giving two transient messages at once. Its `role="status" aria-live="polite"` makes a screen reader announce points after every keystroke-batch save. design.md puts one-tap feedback in the save pill.
- **D5. Colour roles:** the dot uses `--attention-fill` to mean "you're behind" (see B3). `.bounty-badge` and `.vouch-pill.verified` use `--action-tint` for status. Status should be coloured by role, so use the confirmed or neutral treatment, not the action colour.
- **D6. Unrelated restyle:** commit `2e0d4f7` turns the "Edit album" chip into a `button.tool` with a pencil. `main` has already restyled the same line (`button.chip-act`, plus "Print album"), and this is one of the merge conflicts.
- **D7. Not checked visually:** I didn't run the UI at 312 px or on desktop. The leaderboard row puts the name and streak badge in one ellipsised cell, so long names will hide the badge. Worth a look if any of this survives.

## Scope and quality

- **Q1. Voice:** "Streak secured!", "vouch", "Bounty", "Mute points", "2× bounty", "pts", and a three-sentence changelog entry with jargon ("unified points", "escalating +20 / +40 / +60 bonus", "provisional"). design.md's voice is plain and short, with no exclamation marks.
- **Q2. Docs:** no plan doc, design.md isn't updated (new header element, new emoji, new pill), and nothing tells admins about the hidden `upload_points_cap_per_day` setting. Changelog id 63 is free on `main`.
- **Q3. The PR description overstates things:** "low-friction", "zero extra D1 writes" (each save now adds a `DELETE`), "hidden on your own edits/uploads across sync groups" (bypassed by renaming, B2), and "17/17 smoke checks". The smoke checks aren't in the repo, so I couldn't verify them.
- **Q4. Tests** cover the happy paths (scoring maths, mute, freeze, bounty admin-only, vouch self-check, story counting). None cover untrusted or provisional edits, repeated edits, clearing a field, pin drags, renaming, routes and roles, or the cost of the first freeze.

## What's good

- **Migrations** `0047`/`0048` are additive only (new tables, `ADD COLUMN … DEFAULT`, `INSERT OR IGNORE`, `CREATE INDEX IF NOT EXISTS`), numbered straight after `0046`, and don't collide with `main`. The `edits_scoring` index is sensible.
- **View-only visitors:** `/api/leaderboard` isn't a `VIEW` route, so viewers get 403. `vouchField` refuses viewers. `computeVouchable` returns `{}` for viewers, and `publicVouches` strips who vouched. Vouch lookups in `getPhoto` are skipped for viewers.
- **No living-person data** reaches the new answers: no birth dates, other names or relations. The leaderboard carries only browser or group names and counts, and the first-photo bonus doesn't say which person.
- **Admin-only switches are enforced on the server**, not just hidden: the bounty flag (`collections.js`), the upload cap (`putSettings` → `requireAdmin`) and mute (`deviceAction`).
- Mute covers the whole sync group. Scoring rules are pure functions shared by Worker and browser, with unit tests (`public/js/lib/scoring.js`). Vouch data is folded into `getPhoto`'s single batch.
- It reuses the existing sync-group identity (`VERIFIED_NAMES`, `device_sync_members`) instead of inventing accounts.

## What I couldn't verify

- Screens at 312 px and desktop, keyboard focus and the focus ring on the new controls (no local run).
- The plan's D1 limits for the first freeze on palmer- or jones-sized history (S2).
- Whether palmer or jones already have this branch deployed (only the dog site and photos.gmcnamer.com checked).
- The PR's "17/17 smoke checks" and the "manual PC & mobile testing".

## If the owner wants to keep some of it

1. Close #124 as it stands. Keep `lib/scoring.js`'s week helpers and the migration ideas.
2. A smaller first round: "All time" contribution totals (the existing board) plus a private "your week" line on the You page, scoring **accepted** outcomes only (B1 fix). No streaks, no dot, no popups, no vouching.
3. Then decide about bounty albums as a banner without multipliers.
4. Before any live deploy: tests for each abuse case in B1 and B2, roles rows, and a freeze that runs only from cron.
