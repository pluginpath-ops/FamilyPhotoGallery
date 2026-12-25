# Consistency rules

The words, the shared pieces, and the soft rules that keep new work looking like the old (#138). How things look and behave, and why, is [design.md](design.md). **✔** marks what `npm run check` enforces (`scripts/check-ui.mjs`, `check-tokens.mjs`, `check-css.mjs`, `check-edges.mjs`); the rest is for the writer and the reviewer.

## Words

Plain and short: one-line hints, shown once. No “tap” instructions ✔, no advice on how much to write.

| For | Say | Not |
|---|---|---|
| a detection that isn't a face, or nobody to name | **Not a face** ✔; the list is “See dismissed detections” | Dismiss face, Remove face |
| a photo with nobody to name | **No one to name** | |
| a photo out of an album or story | **Take out** | Remove, Delete |
| someone out of a group or connection, a name off a person, a browser off the list | **Remove** | Delete |
| destroy, or move to the trash | **Delete**; **Delete forever** when it can't come back | Purge |
| a link that should stop working | **Turn off** | Revoke |
| something you asked for, or voted | **Take back** | Withdraw |
| a saved set of people, to filter by | **Group** | |
| friends and neighbours under one name | **Connection** (the code says `circle`) | Group, Circle |
| what someone signs in with, to family | **device**; **browser** only in Admin, or meaning the program (Chrome, Safari) | |
| a person's own page | **About**; **Edit About**, **Edit dates and names** | Biography |
| what an admin does | **an admin** (a test checks it) | the admin's name |
| the button that only closes | **Close**; **Cancel** when there is something to cancel; **Done** in editing panes | OK, Dismiss |
| your face-circle's menu and pages | **Profile**, or **Admin** | More (only the code says `more`) |

Buttons use sentence case. A button that asks something before doing it ends in “…”.

## Shared pieces

Use these; if one doesn't fit, change it rather than writing a second.

| You need | Use | From |
|---|---|---|
| a dialog; a yes/no; a list of actions | `dialog()`, `confirmDialog()`, `menuDialog()` + `moreRow()` ✔ | `ui.js` |
| to pick several; exactly one; free text with suggestions | `chipInput`/`chipList`, `combobox`, `suggestText` ✔ (with `pickerField`, never a `<label>` ✔) | `ui.js` |
| two or three choices; something saved at once | `segmented()`, `toggleSwitch()`/`switchRow()` | `lib/rows.js` |
| a tick box or radio ✔ | `tickRow()` | `ui.js` |
| the way back ✔; a page with nothing to show | `backLink()`, `notFoundPage()` | `ui.js` |
| a button that asks the server; a message | `attempt()`, `toast()` | `ui.js` |
| text that saves itself; "saved, Undo" | `textEditor()`, the save pill | `text-editor.js`, `savepill.js` |
| a list searched on the server | `liveSearch()` | `ui.js` |
| “2 photos” ✔, a capital, “3 Jan 2026” ✔; “3 min ago” | `plural()`, `cap()`, `fmtDate()`; `timeAgo()` | `lib/words.js`, `ui.js` |
| an icon; ✕ to take a row out | `icon()`, `removeX()` | `ui.js` |

Never the browser's own `alert`, `confirm` or `prompt` ✔. Every `<input>` has a `type` ✔.

## Colour and shape

- Colours are tokens in `app.css` ✔, each with one job ([design.md](design.md)). No colour values in JavaScript ✔.
- Corners: `--r-sm` for buttons and boxes, `--r` for cards, `--r-pill` for chips. Use the token in new rules.
- Type: the six `--text-*` sizes; nothing under 12 px ✔.
- Space: the `--s*` steps. Page edges line up ✔.
- Emoji only as decoration, from the short list in design.md ✔.

## Modularity

- Logic worth testing goes in `public/js/lib/`, which has no page in it and imports only `lib/` and `ui.js` ✔. Tests have no DOM.
- A helper a second file needs moves to `ui.js` or `lib/`, not imported from a page.
- No new import cycles ✔.
- Don't split a large file for its own sake: split when a part stands on its own and is being worked on.

## Performance

- A page the first screen doesn't need is loaded with `import()` in `app.js`, and nothing imported at start may bring it in ✔.
- A list asks the server once for what it shows, not once per row. Think of 50,000 photos.
- A listener added to `window` or `document` by something that can go away is removed with it.

## The check's known exceptions

`KNOWN` in `scripts/check-ui.mjs` counts what already broke a rule when it was written. A count may go down, never up; the check says when one can.

## Open (the owner's call)

- The “Tap …” hints that are already there.
- The devices put together as one person are still called a “group” on My devices.
