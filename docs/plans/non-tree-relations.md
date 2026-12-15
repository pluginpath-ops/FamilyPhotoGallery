# Plan: non-tree relations ("circles") for the family tree (#20)

The owner said: *"we need non-tree relations, and they should allow multiple people to be friends/neighbors/etc. Don't preclude building friend family trees in the future, but for now, perhaps a grouped family."*

## What exists today

- **`relations` kind `friend`** (`migrations/0020_family.sql`, `src/family.js`) is a pair (a < b) with a free-text `label`. It is edit-logged as entity `relation` field `link`, and a removed friend link stays as a row with `live = 0`.
- **Map** (`tree.js` `overview()`, `family-page.js` `drawMap()`): every tree other than the biggest is drawn as a bubble. A bubble is "tied" to a bigger tree by the first friend link between them, drawn as a curve labelled "neighbor of Grandpa". This is the old "friends' families" design: Big John's own tree hangs off Grandpa.
- **Focus view** (`focusLayout`): friends are listed one by one under the partners.
- **Editor** (`family-edit.js`): friends are edited pair by pair, and one Save is one `fam-…` batch.
- **People groups** (`person_groups`, `0010` and `0021`) are something else: saved filters for photos and alerts. They are not edit-logged and are deleted for good, so they are not reused here (see Q1).

The gap: three Smiths who are all "our neighbours" need three to nine pair links, the group has no name, and a friend link says nothing about a household.

## Data model: migration `0037_circles.sql` (additive)

PR #82 takes `0036`, so this uses `0037`. If #82 changes its number, re-check before merging.

```sql
-- A named set of people who aren't blood or marriage family: "The Smiths" · neighbours, "St Mary's" · church.
CREATE TABLE circles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, label TEXT,              -- name optional ("Grandpa's hunting buddies" can be the label alone)
  live INTEGER NOT NULL DEFAULT 1, created_by TEXT REFERENCES devices(id), created_at TEXT NOT NULL DEFAULT (datetime('now')));
-- Who is in it. role: free text for one member ("babysitter"), else null.
CREATE TABLE circle_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  circle_id INTEGER NOT NULL REFERENCES circles(id), person_id INTEGER NOT NULL REFERENCES people(id),
  role TEXT, live INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (circle_id, person_id));
CREATE INDEX circle_members_person ON circle_members(person_id);
-- Whom it is tied to in the family. member NULL = the whole circle; household 1 = that person's household.
CREATE TABLE circle_ties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  circle_id INTEGER NOT NULL REFERENCES circles(id), member_id INTEGER REFERENCES people(id),
  person_id INTEGER NOT NULL REFERENCES people(id), household INTEGER NOT NULL DEFAULT 0,
  live INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
-- NULLs are distinct in a plain UNIQUE, so the whole-circle tie needs the expression index to stay one row.
CREATE UNIQUE INDEX circle_ties_key ON circle_ties(circle_id, IFNULL(member_id, 0), person_id);
CREATE INDEX circle_ties_person ON circle_ties(person_id);
```

- **Rows are never deleted.** Removing something sets `live = 0`, exactly as `relations` does. Edits:
  - entity `circle`, field `circle`, value `{ n, l }` or null
  - entity `circle_member`, field `member`, value `{ r }` or null
  - entity `circle_tie`, field `tie`, value `{ h }` or null

  `recomputeCircles(env, {circles, members, ties})` rebuilds the rows from the log, like `recomputeRelations`.
- **"Household"** is not stored. It is worked out in the browser from the links: the person, their live partners who are not `former`, and their children. That way a household tracks the tree as it changes. A tie can point at one member ("Mrs Smith babysat Ann") or at the whole circle ("the Smiths are neighbours of Grandpa's household").
- **Friend family trees later:** circle members are ordinary `people`, so their parent and partner links are ordinary `relations` rows, and nothing new is needed to store them. Drawing a circle's members with `treeDots` over that subset is exactly a "friend family tree". The schema adds nothing that would block this, and a person can be in the main tree, in one circle and in another circle at once.

## API (`src/family.js`, `src/index.js`)

- `GET /api/family` gains three arrays under the same cache key and the same `hidden = 0` joins:
  - `circles: [[id, name, label]]`
  - `members: [[id, circle, person, role]]`
  - `ties: [[id, circle, member|null, person, household]]`
- `POST /api/family/circle { circle: { id? , name, label, remove? }, members: [{ person, role?, remove? }], ties: [{ member?, person, household?, remove? }] }` saves the editor's whole set as one `fam-…` batch, all or none, in a single `db.batch`. It is rate-limited with `checkRate`. A new circle needs a name or a label and at least one member.
- **Permissions** follow links: anyone who can tag (non-viewer, via the router's default guard). Undo is the same as for links: the Edit log (single edit, or a whole device), plus `undoImport` for a batch.
- **Revert wiring:**
  - `admin.js` (device revert, single revert, and the edit-log join that names what changed)
  - `undoImport` (extend it to the three new entities)
  - `moveLinks`' caller on merge, which also moves memberships and ties. A merge where both people are in the circle drops the duplicate.
  - Hiding a person filters them out, as with links.

## How existing friend links carry over

- **Nothing is migrated automatically**, because suggestions and changes are never applied on their own. Friend links keep working exactly as now: in the focus view, on Map bubble ties, in the editor, and as GEDCOM `ASSO`/`RELA`.
- **The editor offers "Make a group…"** on a person's friends section. It prefills a new circle with the selected friends and their shared label, and ties it to this person. Saving it can also remove those pair links in the same batch (a ticked option, on by default), so the whole change is one Undo.
- **Later**, the Map can show a soft prompt ("3 people are all 'neighbor' of Grandpa · Make a group?"), as a question only.

## UI (following `docs/design.md`)

**Map (desktop and phone, same SVG, pan and zoom):**
- Each circle is a **bubble** beside the tree bubbles: "The Smiths · neighbours · 4 people". It uses the neutral fill with the friend line colour, and is collapsed by default.
- The tie curve runs from the tied person, or from the middle of the household's dots, and is labelled "neighbours of Grandpa's household".
- When opened, members who have parent or partner links among themselves are drawn with `treeDots` (the start of friend family trees). Everyone else is drawn as a row of dots.
- A member who is also in a tree is drawn faded in the circle, with the sub-line "also in Palmer family".
- Circle members leave the "Not in a tree yet" pool, because `overview()`'s `linked()` counts a live membership.
- **Select mode** gets **"Group…"** on the selection, which opens the circle editor prefilled.

**Family (focus) view:**
- A **"Groups" block** sits under Friends: one compact card per circle the person is in or is tied to (directly or through their household). Each card shows the name, the label, and up to four member faces.
- Tap a card to open that circle's sheet: members (tap one to focus on them), ties, and "Edit group…".
- On a phone, cards show faces and the name only, and the details go in the bottom sheet, as the design.md rule for the Family view says.

**Editor:**
- "Edit family…" gets a **Groups** section: the circles this person is in, each with ✕ (leave the group), and **"+ Add to a group"**, which lets you pick an existing circle or make a new one.
- On the person's side the ✕ reads **"Remove from group"**. In the group dialog, **"Remove group"** sits at the bottom in danger colour, with a confirm that says "The people, their photos and their tags stay as they are" (decision 7).
- An **"Edit group…" dialog** has:
  - Name and Label fields, each with its own visible label. Label chips suggest friends, neighbours, church, school, work and babysitter, and free text is allowed.
  - Members, each with an optional role and ✕, plus "+ Add someone" (existing person or a new one with no photo).
  - **Tied to:** a person, with a segmented choice **Just them / Their household**.
  - One action button, Save, which saves everything or nothing.
- On a phone the dialog is full-screen with 44 px targets, and instructions hide while the keyboard is up. Wording stays plain: "group", not "circle". "Circle" is only the code's name for it (see Q2).

## Family suggestions (PR #82, `public/js/lib/suggest.js`)

This is done after #82 merges, in the circles PR and not here. `suggestions()` takes one more input, `circles: Map personId -> Set circleId`, built from `/api/family`.

PR #82 (commit 55cdc68) treats anyone with a friend link as **placed**: `placed(ix, id) = inATree(ix, id) || friendsOf(ix, id).length > 0`. Placed people get no suggestions, and the "friend in common" signal is gone. This hook relies on neither.

- **A circle member is placed too.** `placed()` also checks `circles.has(id)`, so a member is never a candidate for "related to X?" about anyone outside their circles. A member can still be the *other* side of a question to someone unplaced, exactly as a friend-linked person can today.
- **The one difference from friend links: within a circle, questions are still asked.** Two Smiths in the "neighbours" circle who share a surname or appear in photos together, and have no parent or partner link to each other, can be asked "Is Bob Smith related to Jane Smith?". Saying How? builds the Smiths' own tree, which is how friend family trees grow. It is always a question and never applied automatically. A one-person "circle" is a pair, so a friend link would never trigger this.
- It is about 8 lines and pure. `test/suggest.test.mjs` gets three cases: a member is not asked about the main family, two members are asked about each other, and a friend-linked person is still not asked (no regression of 55cdc68).

## Tests

- `test/family.test.mjs` (Worker, D1):
  - create, edit and remove a circle, its members and its ties
  - each change writes the right edits, all in one batch
  - an atomic failure writes nothing
  - reverting a single edit, a device's edits and a batch recomputes the rows
  - merging people moves memberships and ties
  - hidden people are filtered out
  - viewers get 403
  - `GET /api/family` shape
- `test/tree.test.mjs` (pure):
  - `overview()` returns `circles` with their tie
  - members leave the pool
  - the `household()` helper (partners that aren't `former`, plus children)
  - a member with parent links inside the circle gets `treeDots`
- `test/suggest.test.mjs`: the two cases above.
- `npm run check` (tokens and lint) and the existing family, tree and GEDCOM tests stay green.

## Size: not small, so build in three PRs

1. **Data and API:** migration `0037`, `family.js` save, recompute and merge, `admin.js` revert and the edit-log line, and Worker tests.
2. **Editor and focus view:** "Edit group…" dialog, the Groups section and "Make a group…" from friends, the focus-view Groups block, and the phone sheet.
3. **Map and suggestions:** circle bubbles and tie curves, Select → Group…, `overview()`, and the `suggest.js` hook once #82 is merged.

## Decisions (owner, 2026-12-15)

The owner accepted the recommendations, except that question 5 was narrowed and question 7 was confirmed in plainer words. **Nothing is to be built until the owner says go.**

1. **Don't reuse `person_groups`.** People groups are photo and alert filters: they are deleted for good and not edit-logged. Later, circles can be listed in the people filter as a read-only source ("Photos with the Smiths").
2. **On screen it is called a "group"**, as in "The Smiths · neighbours". "Circle" is only the code's name for it.
3. **Households are not stored.** A household is worked out from the links each time it is needed. Revisit only if people want to name a household ("the farm house, 1950–1972").
4. **Existing friend links are not converted automatically.** The editor offers "Make a group…", and friend links stay as the one-to-one case.
5. **GEDCOM: only the cheapest thing that keeps basic awareness.** The exporter (`toGedcom` in `public/js/lib/gedcom.js`) already writes friend links as `ASSO` + `RELA`. Each group tie (member → tied person, with the group's label) is passed into it as one more friend row, so nothing new is written. If that turns out to need more than appending those rows, skip it. Nothing is imported, and no other GEDCOM work is done.
6. **A group can exist with no tie.** "Church friends" may not hang off anyone in particular. Its Map bubble then sits in its own row with no curve.
7. **Removing never touches people.**
   - **"Remove group"** ends the group itself.
   - **"Remove from group"** ends one person's membership.

   Both can be reverted from History or the Edit log. Neither ever deletes or changes the people, their photos or their tags. In the data, removing just sets `live = 0` on the group row or on that membership row, and every other row stays.
