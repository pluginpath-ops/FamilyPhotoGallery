# Design guide

How this app should look and behave, and why. The aim is **usable and consistent, not fancy**: every rule here answers can you read it, can you hit it, does the same thing look the same everywhere, and does each site's own colour carry through. New UI follows these rules; when a rule doesn't fit, change the rule here first.

Decided in the December 2026 design pass (#2, #3, #59, #60, #61). The tokens and the contrast rule landed first; the theme toggle, per-site colours, save pill, admin and editing-pane layouts and icons follow in their own PRs, so until those are merged parts of this guide describe where the app is heading.

## Colour: every colour has one job

| Role | Default hue | Means | Use for | Never for |
|---|---|---|---|---|
| **Action** | blue, or the site's icon colour | "You can do this" | the one main button per view, links, selection, active tab, focus ring, switches when on | decoration, headings, status |
| **Danger** | red | "This removes something" | Delete, Revert all, Sign out, errors, "Not saved" | counts and notifications |
| **Attention** | amber/yellow | "Look here" | notification dots and counts, "needs info" / "new since" chips, questions asked, provisional edits | buttons |
| **Success** | green | "Done, all good" | saved, uploaded, confirmed, answered | anything still to do |
| **Neutral** | grey | everything else | navigation, Cancel / Close / dismiss, secondary buttons, info text, status that needs no action, chips for people, tags and albums | |
| **Faded** | 45% opacity (`--faded`) | "Not available right now" | disabled controls, blocked browsers, reverted edits | hiding things that matter |
| **Dashed outline** | `--line-strong` | "Missing, fill me in" | empty fields, "+ When?" prompts, a person with no photo yet | decoration |

- **One action-coloured control per view.** In the editing pane that's Done; in the read-only viewer it's Download.
- **Counts are attention, not danger.** A red number says something is wrong; a waiting request isn't.
- **Over photos** (the viewer, tile badges, face boxes) colours are fixed: a dark translucent pill with white icons, the gold star, the yellow face outline. They must read on any photo, so they don't follow the theme or the site colour.
- **No colour literals in `app.css`** outside the token blocks and the photo-overlay allowlist; `npm run check` enforces it (`scripts/check-tokens.mjs`).

### Tokens

Each role has six tokens, e.g. `--action-text` (text and links, ≥ 4.5:1 on the page and on the grey `--bg-2` surface), `--action-fill` (button or badge background), `--action-on` (text on the fill, ≥ 4.5:1), `--action-tint` (a light wash for active and selected states), `--action-on-tint` (text on the tint, ≥ 4.5:1), `--action-line` (rings, outlines and other shapes with no text, ≥ 3:1 on both surfaces). Neutrals: `--bg`, `--bg-2`, `--bg-3`, `--fg`, `--fg-2`, `--line` (dividers), `--line-strong` (field borders, dashed "missing").

### Per-site colours, always readable

A site sets its **action** and **attention** colours (Admin → Site → Appearance; the action colour defaults to the site's icon colour, `SITE_COLOR`). The app never uses a picked colour as-is where it would be hard to read. `public/js/lib/colors.js` fits each one:

- Fit the colour against the harder of the two surfaces (`--bg-2`), moving its **OKLCH lightness** (darker for the light theme, lighter for dark), keeping hue and chroma, until it meets the ratio against the surface it sits on. Chroma drops only to stay in gamut.
- **Yellows lean toward amber as they darken.** A plain darkened yellow reads as olive, which looks sickly.
- A **fill** only has to carry its own text: pick white or near-black, whichever contrasts more, and adjust the fill only if neither reaches 4.5:1. That keeps a site's buttons its real colour.
- The same code runs in the Worker (to inline the site's colours into the page, so there's no flash of the default) and in the Appearance preview. A colour can't be saved unadjusted if it fails; the setting shows the adjusted swatch and says why. It also warns when the action and attention hues are less than 30° apart.

## Light and dark

- Three choices, **System / Light / Dark**, under your initial → My settings. Default System. Stored per browser (`localStorage`). An inline script in `<head>` sets `<html data-theme>` before the first paint.
- Every token has a light and a dark value; nothing else in the CSS knows which theme it's in.
- The photo viewer stays black in both themes.

## Type, space and size

- **Six text sizes:** `--text-xs` 12 (field labels, meta, badges), `--text-sm` 13 (hints, secondary lines), `--text-md` 15 (body, buttons, inputs), `--text-lg` 17 (section heads, dialog titles), `--text-xl` 20, `--text-2xl` 24 (page titles). Nothing smaller than 12 px.
- **Spacing** in steps of 4: `--s1`–`--s6` = 4, 8, 12, 16, 24, 32 px. Fields 16 px apart, groups separated by a rule.
- **Radius:** `--r-sm` 6 (buttons, fields), `--r` 10 (cards), `--r-pill` (chips, pills).
- **Control height:** `--control-h` 38 px and `--control-h-sm` 30 px with a mouse; **44 / 40 px on touch screens**. A text link on a phone gets a 44 px tall tap area even if it looks small.
- On touch screens the whole interface scales to about 1.19× (rem), and inputs stay at least 16 px so iPhones don't zoom.
- **Focus** is always visible: a 2 px `--action-line` outline (≥ 3:1).

## Icons and emoji

- Controls and status use the SVG icon set in `public/js/ui.js` (`icon(name)`). Add an icon there rather than reaching for an emoji.
- **Emoji are decoration, never the only label or a control's icon.** At most one per heading or message, at the end. Kept on purpose: 🏆 🥇 🥈 🥉 on the leaderboard, 🎂 for a cheerful empty state.

## Patterns

- **Saving:** edits save on their own after a short countdown. **One pill per pane**, in the pane's header where it is seen, in space that is always reserved (it never moves or covers a field): a band under the buttons on wide screens, two lines in place of "Details" on a phone ("Saving 2 changes in 7" over "Undo  Save now"). Action tint while it counts down (Undo and Save now are things you can do), success tint once "✓ Saved · Undo", danger tint if it failed. It is a tint with a 1 px line, so it stays quieter than Done, the pane's one solid button.
- **Undo:** one-tap actions that save at once (accepting a face suggestion, dismissing a face, adding to an album) show what happened in the same pill with Undo for about 10 seconds. Anything older is undone from History or the admin Edit log.
- **Settings rows:** name, then one line of explanation (longer text behind "More about this"), then the control on the right (stacked under it on phones). Two or three choices get segmented buttons or a switch, not a full-width dropdown. A switch is always written **Off [switch] On**, the word for its current state bold, the other faded, and tapping either word sets it. Every number or text box has its own visible label.
- **Lists of things with actions** (Browsers & devices): a table on a wide screen, one row per item with its actions on one line; on a phone a card per item: name and chips, one grey line of facts ("Chrome on Linux · trusted · 4 edits · seen 3 min ago"), any warning in attention text, then at most two buttons, with the rest behind "⋯".
- **Tool and status rows** (Library tools): name, one line, then status and button on the right, the status coloured by role.
- **Admin navigation:** grouped sidebar on desktop; on phones a list you tap into, with "‹ Admin" to go back. Each page has its own `#/admin/<page>` address.
- **Editing pane order:** the details you fill in (When, Who and faces, Where, Caption, Tags, Albums), then "This photo" (Rotate ↺ ↻, Delete, copies), then "Around then", then a "More" list (requests, history, file info).
- **Words:** plain and short (see the voice pass, #23). "See dismissed faces", not "Set-aside faces".
