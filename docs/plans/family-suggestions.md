# Family suggestions (issue #20, last item)

People who are tagged in photos but in no tree yet, shown with a question mark: "Related to Ann Palmer?" with why we think so. Someone who can tag either says how they are related (through the usual **Edit family…** editor) or taps **Not related**. Nothing is ever linked automatically.

## Who gets suggested

- **Candidates:** people in the map's "Not in a tree yet" pool: visible (`hidden = 0`), part of the family tree (`in_tree = 1`, so pets and places never show), no parent, partner or child link. A candidate with only friend links still counts (they are not in a tree).
- **Who they may be related to:** anyone else visible and in the tree, linked or not.
- **Not suggested:** a pair that was dismissed (either order), a pair already linked in any way, a pair where one is a hidden person. The app has no "deceased person" privacy rule (README, `docs/design.md`); the only person-level rules are `hidden` and `in_tree`, and both are honoured.

## Signals (all cheap, from data we already have)

| Signal | Source | Weight | Why |
|---|---|---|---|
| **Seen together**: photos where both are tagged | `photo_people`, one cached SQL aggregation (below) | main signal: `3·log2(1+n)` | Family turns up in the same photos. Photos with more than 10 people tagged (school classes, reunions) are left out: they say little about any one pair. |
| **Same surname** (last word of the name, or of any other name in `aliases`, so maiden names count) | `state.people` | +3 | Cheap and often right in a family archive. |
| **Birth years** (both known) | `state.family.people` | used to say *how* (below); a gap over 90 years drops the pair | Ages decide parent vs partner far better than they decide "related". |
| **A friend in common**: the candidate's friend is the other person or in their immediate family | `state.family.links` | +2 | The one cluster signal that fits people with no tree: a friend link already ties them to that household. |

A pair needs **at least 2 photos together or the same surname**; birth years and friends only rank and phrase it. Each candidate shows their best match only (the strongest question first), and the list shows the top 12 with **Show more**. Everything is computed in the browser from `/api/family`, `/api/people` and the new `/api/family/together`, in one pass over the pairs (tens of milliseconds for thousands of people).

**How the guess is worded** (never applied, only offered as the first button): partner or sibling if born within 12 years; parent or child if 16 to 55 years apart (older one the parent); otherwise no guess, just "Related?".

### The one server query

`GET /api/family/together` → `[[a, b, n]]`, pairs (a < b) seen together in at least 2 photos, where at least one of the two has no parent, partner or child link. One `GROUP BY` over `photo_people` (skipping deleted photos and photos with more than 10 people), the result kept in the `cached` table and dropped whenever tags or links change (with the other photo lists, `forgetPhotoLists`), with 6 hours as a safety net. (The first version kept it for 6 hours regardless; on the dog site a list worked out before Barley and Marzen were tagged together stayed empty, so their suggestion never showed.) Dismissals are filtered in the browser from `/api/family`. This is a database read, not Worker compute; it replaces fetching every photo's tags into the browser, which would cost far more. Capped at 5,000 pairs, strongest first.

## Data model

Migration `0036_family_dismissals.sql` (additive):

```sql
CREATE TABLE family_dismissals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  a INTEGER NOT NULL REFERENCES people(id), b INTEGER NOT NULL REFERENCES people(id),  -- a < b
  live INTEGER NOT NULL DEFAULT 1, created_by TEXT REFERENCES devices(id), created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (a, b)
);
```

Like `relations`: a row is never deleted; each change is an edit (entity `dismissal`, field `dismissed`, `true` / `null`), so the admin's Edit log shows "Greg: Ann Palmer & Bob Jones are not related" with **Revert**, and reverting a browser's edits brings its dismissed suggestions back. The live pairs ride along in `GET /api/family` as a new `dismissed: [[a, b]]` key (older pages ignore it), so no extra request and the family cache is dropped on every dismissal.

`POST /api/family/dismiss { a, b, undo? }`: anyone who can tag (same as links); rate-limited like other edits. `undo` is the toast's Undo (a new edit putting it back).

## UI

- **Desktop (Map view):** a **Suggestions** button with an amber count in the toolbar (attention colour: "look here", not a button colour). It fills the side panel with the list. Each row: the candidate's face (dashed "?" circle if no photo), "**Clara Example** · related to **Ann Palmer**?", one grey line of reasons ("14 photos together · same surname · born 24 years later"), then **How?** (neutral) and **Not related** (neutral, dismiss). **How?** opens a row of choices: *Ann's child*, *Ann's parent*, *Partner*, *Brother or sister* (only if Ann has parents), *Friend*; the guessed one first. Picking one opens **Edit family…** for the candidate with that link already staged, so the two-parent rule, loops, the label for friends and Save/Cancel all work as today and the save is one revertible batch.
- **Phone:** the same button, icon-only in the slim toolbar with its count badge; the list opens in the bottom sheet (opened fully). Rows stack: face and name line, reasons, then the two buttons at `--control-h` (44 px).
- **Family view:** when the focused person is a candidate, their panel shows their suggestions; otherwise the toolbar button still opens the full list.
- On the map, pool dots that have a suggestion get a small amber "?" badge.
- Viewers see none of it. No emoji; icons from `ui.js` (`help`/question icon added if missing).

## Tests

- `test/family-suggest.test.mjs`: the scorer (pure, `public/js/lib/suggest.js`): only pool people, never in_tree = 0 or hidden, dismissed pairs (both orders) never return, already-linked pairs never return, thresholds, surname via aliases, guess wording from birth years, ordering.
- Worker: `/api/family/together` counts, skips deleted photos and >10-people photos and pairs where both are linked; dismiss writes a row and an edit, shows in `/api/family`, is idempotent, undo works, the admin's revert brings it back, viewers can't.
- `npm run check` (syntax, tokens, migrations).

## Open questions (recommended answer first)

1. **One suggestion per person, or all their matches?** Recommend the best one, with "Someone else?" left for later; the list stays short and each card is one question.
2. **Should suggestions also cover people in small separate trees** (e.g. "is the Jones tree part of the Palmers?")? Recommend not yet: tree-to-tree joins are bigger decisions and better done in the focus view.
3. **Should dismissals be per browser?** Recommend per site (as asked): one "not related" answers it for everyone, and the Edit log can take it back.
