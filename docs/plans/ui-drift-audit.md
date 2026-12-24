# UI drift audit

2026-12-22, against `main` at `37b04c3`. Where the same piece of interface is built more than once and the copies behave differently, what a person notices, and what to do about it.

- **OBVIOUS**: a documented bug or a rule we already have in `docs/design.md`. Safe to fix without asking; most are in the PRs below.
- **QUESTION**: the copies disagree about what should happen, or the fix changes what people see. Nothing was changed; the numbered [questions](#questions-for-the-owner) need an answer.

"Seen" means it was reproduced in Chrome on a throwaway local site with made-up people and photos. "Read" means it is from the code only. Line numbers are for `37b04c3`.

## The worst of it

| What happens | Where | Verdict |
|---|---|---|
| **Enter in a dialog presses the first button, which is Cancel or Delete.** New album: type a name, press Enter, nothing is made. Edit person or Album: Enter in the name box asks "Delete Ann?" (seen) | `ui.js:179`, every dialog with a one-line text box | OBVIOUS |
| **Tapping the words "Who's in it" in a people group takes the first person out of it** (seen) | `collections.js:166` | OBVIOUS |
| **Saving a group with no name throws away the people you added**, and a group you were editing goes back to how it was saved (seen) | `collections.js:172` | OBVIOUS |
| **Back in the story or biography editor, within the 10 seconds before it saves, shows the old text** and the new text isn't saved yet (seen, both editors) | `stories-page.js:394`, `bio-page.js:205` | OBVIOUS |
| **Save, Create and Done turn into white text on light grey** when the pointer is on them, in the light theme (seen) | `app.css:119`, `:122` | OBVIOUS |
| **Restore in Admin → Trash fails without a word** when the server says no (seen) | `admin-page.js:511`, `:519`, `share-sheet.js:176` | OBVIOUS |
| **A half-typed name becomes a new person** when you leave the box (seen: "Zed") | `ui.js:373-381` | [Question 1](#q1) |

## Component families

### 1. Dialogs

**Shared:** `dialog()` and `confirmDialog()` in `ui.js:188-239`, used by all 40 or so dialogs. No page builds its own modal. The drift is in how callers use it.

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 1a | `actions()` `ui.js:178`; workarounds in `family-edit.js:71`, `circle-edit.js:48` | Every foot button is a submit button and Cancel or Delete comes first, so the browser gives Enter to it. Two dialogs swallow Enter to get round it | See the table above | `dialog()` gives Enter to the main (primary) button. With no main button, or a red one, Enter does nothing | Low | OBVIOUS |
| 1b | Stays open: `app.js:635` (Filters), `family-edit.js:188`, `circle-edit.js:106`. Closes, complains, opens again: `collections.js:43`, `collections.js:172`, `app.js:96`. Closes and complains: `questions.js:85`, `files.js:192`. Closes and says nothing: `collections.js:117`, `devices-page.js:19` | Four ways to handle a missing name, tick or file | What you typed is lost, or the dialog just goes away | A `check` option on `dialog()`: it returns what's missing, the dialog stays open and the box gets the focus | Low | OBVIOUS |
| 1c | `app.js:292` (Sign out), `admin-page.js:258` and `:281` (Remove browsers), `share-sheet.js:64` (Don't upload them) | The confirming button is blue; almost every other question that removes something has a red one | "Sign out" is red in the menu and blue in the question it leads to | Red, as `docs/design.md` says: "Delete, Revert all, Sign out" | Low | OBVIOUS (rule exists) |
| 1d | `setTimeout(…, 50)` in `app.js:562`, `faces.js:455`, `people-page.js:321`; `onOpen` focus in 9 others; none in the rest | Which box has the focus when it opens | Sometimes you can type at once, sometimes not | A `focus` option on `dialog()` | Low | OBVIOUS, not done yet |
| 1e | Tap outside closes: `app.js:276`, `:802`, `:915`, `collections.js:88`, `faces.js:455`, `:530`, `people-page.js:200`. All others: no | Two of the seven hold a text box | A stray tap can throw away typing | | Medium | [Question 2](#q2) |
| 1f | "Close" blue: `about.js:27`, `app.js:276`, `people-page.js:200`. "Close" grey: `faces.js:332`, `circle-edit.js:139`. "Done": `share.js:66`. "OK": `editor.js:703` | Four words and two colours for the same button | | | Low | [Question 3](#q3) |
| 1g | `download.js:64` closes "the first open dialog", not its own | If another dialog is open under it, the wrong one closes (read) | Keep the dialog from `onOpen` and close that | Low | OBVIOUS |

### 2. Text boxes and people pickers

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 2a | `chipInput` `ui.js:335`, `suggestText` `:414`, `combobox` `:482` | On leaving the box: the first takes the top suggestion (or makes a new person); the others change nothing | A person or tag you didn't choose | | Medium | [Question 1](#q1) |
| 2b | "Suggest people" written out 8 times: `editor.js:192`, `faces.js:380`, `app.js:559`, `:576`, `collections.js:158`, `people-page.js:312`, `stories-page.js:324`, `bio-page.js:165` | Two offer "Add … as a new person", six don't (on purpose). Search ignores accents but the "already exists" check doesn't, so typing "Jose" when José is there offers a second person | An offer to make someone who is already there | `personSuggestions(q, { without, create })` in `api.js` | Low | OBVIOUS |
| 2c | Pickers in a `<label>`: `collections.js:166`, `faces.js:454`, `:529`. In a `<div>`: all others | A label's click goes to the first button inside, which is a chip's ✕ | Tapping the words removes someone | Never put a chip input in a `<label>`; tie the words to its text box by id | Low | OBVIOUS |
| 2d | `personPicker` `family-edit.js:214`, `findPerson` `family-import.js:245`, Find `family-page.js:173` | A search box with buttons under it instead of the floating list. No arrow keys, no Escape | Different list, different keys | | Medium | [Question 10](#q10) |
| 2e | `family-edit.js:228` | "+ Add … as a new person" saves the person at once, even if the family dialog is then cancelled. Everywhere else it waits for Save | Stray people with no photos | | Medium | [Question 9](#q9) |
| 2f | Base style covers `text`, `search`, `password` only (`app.css:97`). `email` and `number` are styled only inside the admin frame (`app.css:1585`); two boxes have no type at all (`share-sheet.js:152`, `:159`) | In a dialog they get the browser's own look: 28 px tall with an inset border, against 42 px (seen: Points…, Make a Share code) | Boxes from another decade | One base rule for every kind of text box | Low | OBVIOUS |
| 2g | Top search `app.js:142-191` against `suggestText` | Its own list: no arrow keys, no roles for a screen reader (seen) | Arrow down does nothing | `markRow` and `stepRow`, shared with the Place field | Medium | OBVIOUS |

### 3. Text that saves by itself

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 3a | Story editor `stories-page.js:228-318`, biography editor `bio-page.js:95-161` | About 90 lines copied: countdown, one save at a time, conflict box, Undo, saving on leaving. Both have the Back bug. If someone else changed the text and their version can't be loaded, neither saves again until you type (read) | Back shows the old text | `lib/autosave.js` (no DOM, so it can be tested) used by both | Medium | OBVIOUS |
| 3b | Photo details `saving.js` + `savepill.js` against 3a | "Saving automatically" with a ring and a pill, against the line "Saving in 10 seconds". The number never counts down | Three looks for one idea | | Medium | [Question 6](#q6) |
| 3c | Alerts `alerts-page.js:64` ("Saving…", "Saved" beside the list), admin settings (a toast), `viewers-toggle.js` (a toast) | Where "Saved" appears | | | Low | [Question 6](#q6) |

### 4. Buttons and what they do while working

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 4a | About 100 `try { await api… } catch → toast` blocks. No catch at all: `admin-page.js:511`, `:519`, `share-sheet.js:176` | A failed request does nothing | You think it worked, or tap again | `attempt(fn, { done, button })` in `ui.js`: says why it failed, and holds the button meanwhile | Low | OBVIOUS |
| 4b | Button held while working: `share.js`, `editor.js:93`, `album-about.js:12`, `manage-page.js:214` and others. Not held: Approve and Deny `admin-page.js:330`, Accept and Revert `:454`, Publish `stories-page.js:125` | A double tap sends it twice | "Already answered" errors after a success | As 4a | Low | OBVIOUS |
| 4d | `<button class="primary">` against `<a class="button primary">`: `app.css:119`, `:122` | The grey hover for ordinary buttons wins over the first, not the second | The main button can't be read under the pointer | One rule for both | Low | OBVIOUS |
| 4c | ✕ to take something off: grey in chips `ui.js:350`; red outline in the family editor `app.css:1378`; a full grey button in More names `people-page.js:272` | | Three looks for one action | | Low | [Question 5](#q5) |

### 5. Menus and sheets

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 5a | `moreRow` `ui.js:128`, `row` in `meMenu` `app.js:246`, two more in the selection sheet `app.js:893` and `:905` | The selection sheet builds its list twice and throws the first one away (`void body; void row`) | Nothing yet; the next change will miss one | `menuDialog(title, rows)`, which closes and then runs the row picked | Low | OBVIOUS |
| 5b | "⋯" menu on a browser's card, `admin-page.js:209-305` | A real drop-down with its own Escape and tap-outside code; everywhere else a list in a dialog | | Leave it: one use, and it works | | No change |

### 6. Choices, switches and ticks

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 6a | `segmented()` `rows.js:33`; by hand in `people-page.js:166`, `family-page.js:763`, `circle-edit.js:58`, `stories-page.js:348`, `bio-page.js:185`, `files.js:272` | The leaderboard's "This week / All time" tells a screen reader nothing (seen). Arrow keys work only in `segmented()` | | `segmented()` for the leaderboard | Low | OBVIOUS |
| 6b | Same list | Selected is a white pill, a filled blue button (map, groups) or blue text (Library tabs) | Three looks | | Low | [Question 4](#q4) |
| 6c | `toggleSwitch` `rows.js:74`; saving tick boxes in `viewers-toggle.js`, `alerts-page.js:66` | Both save at once. `docs/design.md` says a switch is always written Off [switch] On | Tick boxes that behave like switches | | Medium | [Question 4](#q4) |
| 6d | Tick box with a label: `.tree-check`, `.opt-check`, `label.inline`, `.jpeg-only`, `.q-pick`, `.sync-opt` | Six classes, slightly different gaps | Barely visible | One `.check` class | Low | OBVIOUS, not done yet |

### 7. Lists you search

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 7a | `stories-page.js:32`, `:64`, `:171`, `files.js:151`, `:269` | The same "wait, ask, ignore old answers" five times: waits of 300 or 350 ms. The photo picker forgets to ignore an old error, so it can replace newer results. Errors are red in one, grey in four | A failed search looks like an empty one | `liveSearch(input, { ask, show })` in `ui.js`; errors in the danger colour | Low | OBVIOUS |

### 8. Pages, toasts and empty states

| # | Copies | How they differ | What a person sees | One shared way | Risk | Verdict |
|---|---|---|---|---|---|---|
| 8a | Back links: icon + words (9 places), "‹ Words" as text (`bio-page.js:192`, `stories-page.js:199`, 7 in `print-page.js`), "← Words" (`access.js`, `app.js:78`) | Three arrows | | `backLink(href, label)` | Low | OBVIOUS, not done yet |
| 8b | "Not found" pages: `stories-page.js:94`, `:199`, `bio-page.js:16`, four in `print-page.js`, `app.js:1118` | The reason is red in two and grey in six | | `notFoundPage(title, reason, back)` | Low | OBVIOUS, not done yet |
| 8c | Undo after a one-tap change: adding to an album offers it; taking out of an album or story doesn't (`editor.js:416`, `:426`) | | A slip on ✕ can't be taken back in one tap | | Low | [Question 7](#q7) |
| 8d | What's wrong with what you typed: under the box in Filters, sign-in, email, code; in a toast in the other dialogs | | | | Low | [Question 8](#q8) |
| 8e | Name tip in the leaderboard `people-page.js:133-145` against `data-tip` `ui.js:690` | Its own bubble, placed and removed by hand, because `data-tip` needs a mouse | | Let `data-tip` answer a tap | Medium | OBVIOUS, not done yet |

### 9. Small helpers written more than once

`cap` (3 copies and 2 written out), "3 Jan 2026" (`when`, `fmtDay` twice, `day`, and `created_at.slice(0, 10)` in `share-sheet.js:173`), "1 photo / 2 photos" (about 90 times), and a UTC fix before `timeAgo` that `timeAgo` already does itself (`manage-page.js`, `alerts-admin.js`). All OBVIOUS and low risk; not done, because they touch most files and would clash with the PRs below. Best done straight after those merge.

## Questions for the owner

**All answered on 2026-12-22.** As recommended, except 11 ("Not a face", not "Dismiss"); 8 and 10 from mock-ups. What was built:

| Question | Answer | PR |
|---|---|---|
| 1. Leaving a half-typed name | B: only an exact name or tag is taken | [#150](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/150) |
| 2. Tapping outside a dialog | A: closes it unless there is something to fill in | [#149](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/149) |
| 3. The button that only closes | A grey "Close" | [#149](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/149) |
| 4. Choices and switches | The white pill; a switch for what saves at once | [#161](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/161) |
| 5. The ✕ that takes something off | Grey everywhere | [#154](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/154) |
| 6. How saving looks | The pill for stories and biographies too | [#156](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/156) |
| 7. Undo when taking a photo out | Offered, for albums and stories | [#160](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/160) |
| 8. Where a dialog says what's missing | Under the box, in red | [#151](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/151) |
| 9. A new person in the family editor | Made by Save | [#152](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/152) |
| 10. One people picker | The chip box and the drop-down | [#153](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/153) |
| 11. The word for what isn't a face | "Not a face" everywhere | [#159](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/159) |

The questions as they were asked:

<a id="q1"></a>**1. Typing a name or tag and leaving the box without choosing.** Today the top suggestion is taken: "Ann" can become Anna, "bea" becomes "beach", and an unknown name makes a new person. This was added on purpose on 2026-12-19 (`ea5e9c8`) so that typing a name and tapping Done isn't lost.
 - A. Keep it. B. Take it only if it is exactly someone's name (or, for a tag, exactly what you typed). Otherwise leave the text in the box with "Tap a name, or press Enter to add". C. Never take anything.
 - **Recommended: B.** No more surprise people. Someone who types a new name and taps Done must do one more thing.

<a id="q2"></a>**2. Tapping outside a dialog.** It closes seven dialogs and does nothing in the rest.
 - A. Closes the ones you only read or pick from (menu, leaderboard, rotate); never one with a text box. B. Closes all, asking first if something was typed. C. Never closes.
 - **Recommended: A.** The Album and "Who is this?" dialogs would stop closing on a stray tap.

<a id="q3"></a>**3. The button that only closes.** Now Close, Done or OK, in blue or grey.
 - **Recommended:** "Close" in grey everywhere, "Cancel" when there is something to cancel, and "Done" only for the editing pane.

<a id="q4"></a>**4. One look for choices and switches.** (a) The selected choice is a white pill, a filled blue button or blue text. (b) Alerts and "Show on view-only links" are tick boxes that save at once; admin settings use Off [switch] On.
 - **Recommended:** (a) the white pill everywhere, because the design guide allows one blue control per view. (b) The switch for anything that saves at once; tick boxes only in a form with a Save button.

<a id="q5"></a>**5. The ✕ that takes something off.** Grey in chips, red outline in the family editor, a grey button in More names.
 - **Recommended:** the grey ✕ everywhere. Red stays for deleting.

<a id="q6"></a>**6. How "saving" looks.** Photo details use the pill with a ring; stories and biographies a line of text; settings a toast.
 - **Recommended:** the pill for stories and biographies too. Settings keep the toast.

<a id="q7"></a>**7. Undo when you take a photo out of an album or story.** Adding offers Undo for 10 seconds; taking out doesn't.
 - **Recommended:** offer it for both, in the same pill.

<a id="q8"></a>**8. Where a dialog says what's missing.** In a toast at the bottom, or under the box.
 - **Recommended:** under the box, in red. On a phone the toast covers the dialog's own buttons for a few seconds. The dialogs PR keeps the toast, so this is a small change in one place.

<a id="q9"></a>**9. A new person added in the family editor.** Saved at once, even if you then press Cancel.
 - **Recommended:** make them only when you press Save. This needs a small server change, so all of it is saved or none.

<a id="q10"></a>**10. One people picker.** Chips with a floating list (photos, filters, stories), a search box with buttons under it (family editor, import, map), and a drop-down (admin, alerts).
 - **Recommended:** chips for several people, the drop-down for one, and retire the third kind. The family editor would look a little different.

<a id="q11"></a>**11. The word for a face that isn't one.** "Remove Face", "Not a face", "Face dismissed", "See dismissed faces".
 - **Recommended:** "Dismiss" everywhere ("Dismiss face", "Dismissed faces").

## Deferred because of #137

Nothing: #137 merged before this started, so the Place field and dialog focus rings were in scope. The Place field (`suggestText`) turned out to be the best-behaved of the three suggestion boxes and is the model for the others.

## Input for the consistency rules

For the issue "Consistency tools and rules: vocabulary, reusable assets, style, modularity, performance".

### Words

| Idea | Words in use now | Suggested |
|---|---|---|
| Take a thing out of a set (its data stays) | Remove, Take out, Take off, Taken off, Untie, Leave out, Remove from album | **Take out** (of an album, story, group) |
| Destroy, or move to the trash | Delete, Delete forever, Delete permanently, Delete for good, Move to trash, Purge | **Delete**, and **Delete forever** when it can't come back |
| Change your mind about something you asked | Take back, Withdraw, Cancel the request | **Take back** |
| Stop a link working | Turn off, Revoke | **Turn off** |
| Set of people | Group (saved filter), Group (friends and neighbours), "Friends group…" | Two different things with one word: the second needs its own, e.g. **Circle**, as in the code |
| A phone or computer | Browser (admin), device (My devices, About) | **Device** for family; "browser" only in Admin |
| The person's own page | About, Biography, bio, "Dates and Names", "Edit About" | **About** |
| Someone's other names | Aliases, aka, Also known as, Other names, More names | **Other names** |
| Page behind the circle | Profile, Admin, More (addresses and code) | As decided in December; keep "more" out of anything people read |

Buttons use sentence case, except "Remove Face", "Dates and Names" and "Edit About". "…" at the end of a button should mean "asks you something first"; it is missing on "Replace" (files), "Merge" and most Delete buttons.

### The set of shared pieces

1. `dialog`, `confirmDialog`, `menuDialog`
2. `chipInput` (several), `combobox` (one), `suggestText` (free text)
3. `segmented`, `toggleSwitch`, one tick-box row
4. `settingRow`, `statusRow`, `statusChip`, `rowsCard`
5. `attempt` (a button that asks the server something), `toast`, the save pill
6. `liveSearch`, `backLink`, `notFoundPage`, an empty-state line

A check in `npm run check` could refuse the ways round them: `h("dialog"`, `.showModal(`, a `ul.suggest` outside `ui.js`, or a chip input in a `<label>`.

### Colour and shape

- `--r-sm` (6 px) is the rule for buttons and boxes, but the base rules say 8 px (`app.css:98`, `:116`). Pick one and use the token.
- Corners in use: 4, 6, 7, 8, 9, 10, 12, 14, 16 px and pill. Three tokens are enough.
- Three chips look alike but differ: `.chip` (grey), `.fchip` (blue tint), `.gchip` (outlined). `ul.chips` in Alerts shares its class name with the chip box and has to undo its style.
- Filter chips use the action tint even when they only show a state. The guide says chips are neutral.

### Modularity

- `app.js` is 1,263 lines: shell, routing, gallery, filters, selection bar, polling and dots. The selection bar (about 125 lines) and Filters (about 80) stand on their own.
- Two UI helpers live in pages: `markdownToolbar` and `pickPhotosDialog` in `stories-page.js`, imported by `bio-page.js`. `personPicker` lives in `family-edit.js`.
- `faces.js` and `people-page.js` import each other (`faces.js:473` works round it).
- Tests have no DOM, so `ui.js` is tested only by reading its text. Logic that matters should go in `lib/`, as `lib/combobox.js` and `lib/savequeue.js` do.

### Performance

- `savePill` and `onSaved` listeners are never removed. Harmless while there is one viewer; not if the pill is reused for stories ([question 6](#q6)).
- Each visit to a story or biography editor adds `pagehide` and `visibilitychange` listeners that stay for good, each holding the old page's text (fixed with 3a).
- Leaving the map keeps a `window` "blur" listener (`family-page.js:295`) each time it is opened.
- `.dlg-body` sets up a ResizeObserver, a MutationObserver and a window listener per dialog; the window listener is never removed (`ui.js:165`).

## Status

Two stacks (`gh stack`) and single PRs from `main`. All of it was also merged together locally: no conflicts, `npm run check` passes, and so do 245 checks in Chrome.

| PR | Covers |
|---|---|
| **Merge first:** [#158](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/158) a test that fails when the clock ticks | Can turn any PR red |
| **Dialogs and pickers, stack #155, bottom to top** | |
| [#140](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/140) Enter, and mistakes keep a dialog open | 1a, 1b, 1c, 1g |
| [#141](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/141) People pickers | 2b, 2c |
| [#149](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/149) Closing a dialog | 1e, 1f, questions 2 and 3 |
| [#150](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/150) Half-typed names | 2a, question 1 |
| [#151](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/151) What's missing, under the box | 8d, question 8 |
| [#152](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/152) New people are made by Save | 2e, question 9 |
| [#153](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/153) One people picker | 2d, question 10 |
| [#154](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/154) The grey ✕ | 4c, question 5 |
| **Editors, stack #157, bottom to top** | |
| [#142](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/142) Story and biography editors | 3a |
| [#156](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/156) The save pill | 3b, question 6 |
| **On their own** | |
| [#139](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/139) Main button under the pointer | 4d |
| [#143](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/143) Buttons say when something fails | 4a, 4b |
| [#144](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/144) Text boxes look the same | 2f |
| [#145](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/145) Searched lists | 7a |
| [#146](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/146) Menus and choices | 5a, 6a |
| [#147](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/147) Arrow keys in the top search | 2g |
| [#159](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/159) "Not a face" | Question 11 |
| [#160](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/160) Undo when taking a photo out | 8c, question 7 |
| [#161](https://github.com/pluginpath-ops/FamilyPhotoGallery/pull/161) One look for choices, and switches | 6b, 6c, question 4 |

**Found and fixed on the way:** "Read the full guide" in About and tapping a face to bring it back did nothing (#149); the family editor was cut off on the right on a phone (#153); printing had its own choice buttons without arrow keys (#161).

**After these merge** (they touch the same lines, so not before):

- Obvious, not done yet: 1d (which box has the focus), 6d (one tick-box row), 8a and 8b (back links and "not found" pages), 8e (name tip in the leaderboard), section 9 (small helpers).
- `docs/design.md`, "Undo": say "marking “Not a face”" and "adding to or taking out of an album or a story".
- What's New has an entry for #140 only. Worth adding: half-typed names, the family editor, Undo, the switches.
- `backdropClose: true` in a few calls to `dialog()` no longer does anything and can go.

**Done since (2026-12-24):** 1d, 6d, 8a, 8b, 8e, section 9 (all but the plurals and dates in `app.js`), the Undo wording and the dead `backdropClose` options. The rules are in [consistency.md](../consistency.md).

**Not checked:** a real phone (only phone-sized windows in Chrome), Safari and Firefox, finding faces (the test photos have made-up ones), approving an access request, and Alerts with a real email.
