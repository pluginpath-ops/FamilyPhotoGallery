# Design guide

How this app should look and behave, and why. The aim is **usable and consistent, not fancy**: every rule here answers can you read it, can you hit it, does the same thing look the same everywhere, and does each site's own colour carry through. New UI follows these rules; when a rule doesn't fit, change the rule here first.

Decided in the December 2026 design pass (#2, #3, #59, #60, #61). All of it is merged (#62–#70, #73, #61). The owner's decisions and the reasons behind them are in the [decision log](#decision-log-december-2026) at the end.

## Colour: every colour has one job

| Role | Default hue | Means | Use for | Never for |
|---|---|---|---|---|
| **Action** | blue, or the site's icon colour | "You can do this" | the one main button per view, links, selected photos, the page you are on in the top and bottom bars, focus ring, switches when on | decoration, headings, status |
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
- **Text boxes** look the same everywhere: one rule at the top of `app.css` covers every type (text, search, password, email, number). Always give an `<input>` its `type`; one without it gets the browser's own look.
- **Control height:** `--control-h` 38 px and `--control-h-sm` 30 px with a mouse; **44 / 40 px on touch screens**. A text link on a phone gets a 44 px tall tap area even if it looks small.
- On touch screens the whole interface scales to about 1.19× (rem), and inputs stay at least 16 px so iPhones don't zoom.
- **Focus** is always visible: one `:focus-visible` rule gives every control a 2 px `--action-line` outline (≥ 3:1), and text fields always show it (a field's own border can't carry it: the search field's is transparent). Don't write a second ring.
- **Tap areas** are in the "touch targets" block at the end of `app.css`: chips, decade buttons, jump links, the People views switch and the logo are 44 px tall; text links, face ✕ and chip ✕ keep their look and get a 44 px `::after`. A new small link is added to that list.
- **Arrow keys** work in every list of suggestions, the search box at the top included: down and up go through the rows and back to what was typed, Enter takes the marked one, Escape closes the list (`markRow`, `stepRow` in `public/js/ui.js`).
- **Map dots:** small circles never grow a bigger hit shape (neighbouring ones would steal each other's taps). `family-page.js` picks the nearest centre within 22 px (13 px with a mouse) of the tap (`lib/hit.js`), and the selected, picked and keyboard-focused outline is a fixed 3 px `--action-line` stroke (`non-scaling-stroke`) inside the circle's own footprint.

## Page edges

**Every block on a page starts and ends at the same two lines**: the filter row, the search field, result lists, cards and section headings. The page (or the one block that wraps its contents) owns the side padding, and everything inside takes it from there.

- **Use the shared gutter.** On a normal page that is `.page` (1 rem a side). On the photos view it is `.photos-head` and `.grid-wrap`, which both use 1 rem, and 0.625 rem on a phone for the header. A new block placed *beside* these must use the same side padding at the same widths. A block placed *inside* one adds none.
- **Never give an outer block its own side margin or padding.** A new filter row, list or section just takes the width it is given. Anything inset needs a reason, written next to it in `scripts/check-edges.mjs` (`allow`), and the reason must be about what the user sees (the photo grid runs nearly edge to edge on a phone so more photos fit).
- **A filter row spans the page like the field under it.** Use `.seg-full` for a row of choices (it comes with the Files screen, #101): it is full width and the buttons share the space, so its edges are the search box's and the cards'. A bare `.seg` is a pill that is only as wide as its buttons, for a place where that is wanted (a header).

The usual causes (all met so far):
- **A new block next to padded ones that has no side padding of its own.** The search results ("Stories, Albums, and People") sat flush with the screen edge while the filter row above it was inset (#99). When a screen has padded siblings, copy their padding, or put the block inside one.
- **A phone-only override that moved one block and not its neighbours.** The header is 0.625 rem on a phone and the grid 2 px; a new block between them has to choose, on purpose.
- **A shrink-to-fit block among full-width ones.** `.seg` is `inline-flex`, so on the Files screen the filter pills were as wide as their text and didn't match the search box and cards under them. They also had no selected style because the code set `aria-pressed` and the CSS only styled `aria-checked`: check the state you set is the one the CSS draws.
- **Buttons that don't fit.** Four pills wider than a 312 px screen push the last one past the right edge; let a row wrap or share the width, and look at it at 312 px.
- **A box that draws itself.** A callout or card has a border or fill, so its *box* (its margin edge) is what must line up with its neighbours, not the text inside it. Padding inside the box is fine.
- **Negative margins** (`margin: 0 -0.625rem`) to make a highlight bleed past the padding. Fine for a highlight; not for a block that holds content.

**Screens that share a tab share one page width.** Albums and Stories (the Library tab) are both `.page.wide`; if one were narrower, the content would jump sideways when you switched. A story's reading and editing pages are their own narrow screens. `test/page-width.test.mjs` lists the groups: add a screen to its group when it joins a tab.

**What checks it.** `npm run check` runs `scripts/check-edges.mjs` over `public/app.css`: blocks that sit one above the other on a screen (`EDGE_GROUPS`) must have the same left and right inset on desktop and on a phone, and page blocks (`FLUSH`) must not set their own. It reads the CSS only, so it can't see computed layout (a flex or grid parent, a transform, content wider than the screen); a browser-based test of the screens is not possible in CI here (no browser or DOM library is installed). So the check is a net, and the line in `docs/PRE-DEPLOY-CHECKLIST.md` ("left and right edges of every block on the page line up, checked at 312 px and on desktop") is the real test. **When you add a screen, add its blocks to `EDGE_GROUPS`.**

## Icons and emoji

- Controls and status use the SVG icon set in `public/js/ui.js` (`icon(name)`). Add an icon there rather than reaching for an emoji.
- **Emoji are decoration, never the only label or a control's icon.** At most one per heading or message, at the end. Kept on purpose: 🏆 🥇 🥈 🥉 on the leaderboard, 🎂 for a cheerful empty state.

## Patterns

- **Saving:** edits save on their own after a short countdown. **One pill per pane**, in the pane's header where it is seen, in space that is always reserved (it never moves or covers a field): a band under the buttons on wide screens, two lines in place of "Details" on a phone ("Saving 2 changes in 7" over "Undo  Save now"). Action tint while it counts down (Undo and Save now are things you can do), success tint once "✓ Saved · Undo", danger tint if it failed. It is a tint with a 1 px line, so it stays quieter than Done, the pane's one solid button.
- **Text that saves itself** (a story, a biography) uses one editor, `textEditor()` (`public/js/text-editor.js`; the rules are in `lib/autosave.js`, which has no page in it and is tested). It shows the same save pill as a photo's details (`pillView()` in `savepill.js`), which stays under the top bar while you write. It saves 10 seconds after the last keystroke, and at once when you leave, whichever way you leave; the page you go to waits for that save, so it always shows what you just typed. Back and Done stay on the page if it couldn't be saved.
- **Undo:** one-tap actions that save at once (accepting a face suggestion, dismissing a face, adding to an album) show what happened in the same pill with Undo for about 10 seconds. Anything older is undone from History or the admin Edit log. Manage → **My edits** lists this browser's own changes from today with the same Undo for the last 10 minutes (an edit-log list: thumbnail, one line, time, button on the right).
- **Dialogs** all come from `dialog()` (`public/js/ui.js`). Enter in a one-line box presses the main button, never Cancel or Delete; where the main button is red, or there is none, Enter does nothing, so nothing is deleted by a keystroke. Editing many photos at once (`enter: false`) is the other exception: it can replace what they already say, so it takes the button. When something is missing the dialog **stays open** (`check`) and says so **under the box, in red**, with the box and its label in the danger colour, until something is typed (`fieldError()`). Not in a toast, which covers the buttons on a phone; and never close it to complain, because that throws away what was typed. The button that confirms removing something is red, the same as the button that asked. **A tap outside closes** a dialog you only read or pick from, as Cancel would; one with anything to fill in stays, because a stray tap would throw it away. **The button that only closes** is a grey "Close"; "Cancel" when there is something to cancel; "Done" belongs to the editing panes.
- **Leaving a box with something half typed** never guesses. An exact name or tag is taken; anything else stays in the box with “… isn't added yet”, and a new person is made only by a tap or Enter. A dialog's main button waits for it, and closing a photo's details says it.
- **Settings rows:** name, then one line of explanation (longer text behind "More about this"), then the control on the right (stacked under it on phones). Two or three choices get segmented buttons or a switch, not a full-width dropdown. A switch is always written **Off [switch] On**, the word for its current state bold, the other faded, and tapping either word sets it. Every number or text box has its own visible label.
- **Picking people** has two shapes: the chip box with its floating list (`chipInput`, `chipList`) where someone is added, one or many; and the drop-down (`combobox`) where exactly one is chosen. Not a search box with buttons under it, which pushes the page down. Every picker gets its suggestions from `personSuggestions()` (`public/js/api.js`), so search, accents and “Add … as a new person” work the same in all of them, and someone who is already there is never offered as new. Put the box and its label together with `pickerField()` (`public/js/ui.js`), never inside a `<label>`: tapping a label presses the first button in it, which is the ✕ of the first person.
- **A dialog with a Save button saves nothing before it**, new people included: someone named for the first time in the family editor or a group is made by that save (`src/newpeople.js`), so Cancel leaves nobody behind and undoing the save takes them back.
- **Lists of things with actions** (Browsers & devices): a table on a wide screen, one row per item with its actions on one line; on a phone a card per item: name and chips, one grey line of facts ("Chrome on Linux · trusted · 4 edits · seen 3 min ago"), any warning in attention text, then at most two buttons, with the rest behind "⋯".
- **A list of things to do in a dialog** is `menuDialog()`, and each line of it, there and in the circle's menu and a photo's More list, is `moreRow()` (`public/js/ui.js`): an icon, words, a chevron; red when it removes something. **Two or three choices** are `segmented()` (`public/js/lib/rows.js`), which tells a screen reader which one is chosen and moves with the arrow keys.
- **Tool and status rows** (Manage, Library tools): name, one line, then status and button on the right, the status coloured by role.
- **A button that asks the server** says how it went: use `attempt()` (`public/js/ui.js`). It shows the reason when something fails (a tap that does nothing looks like it worked), and holds the button meanwhile so a double tap sends it once.
- **Untrusted uploaders see no control that changes or replaces existing photos:** the button is replaced by one short grey status, "Trusted browsers only", in the same slot as other statuses and with the same wording on every row (`TRUSTED_ONLY`, `canFix` in `public/js/lib/manage-tabs.js`). The server enforces the same rule (`requireTrustedUploader`); hiding the control is only courtesy. The same goes outside Manage: People → Edit shows "Merging people: Trusted browsers only" to an untrusted uploader where **Merge into…** would be (members who can't upload see nothing, as they never could).
- **A dot is a promise.** Tap it and you see what it was about, and seeing it clears it. Not opening the site, not time passing: seeing it. A dot that can't link to its own thing doesn't get drawn. What a person has seen is theirs, not the browser's (`src/seen.js`), and only moves forward. News turns up when someone comes back to the page, not only after a reload (`checkOnReturn` in `app.js`).
- **A dot is news, a number is work.** A number clears when the work is done, not when it is looked at. One mark per button at a time; the number wins, and the menu behind the button shows both. Which button has which mark, where a tap goes and what a screen reader says is decided in one place, `public/js/lib/marks.js`.
- **A dot sits on the icon** (never on the label), amber with an `--attention-line` edge so it reaches 3:1, and is never the only sign: the button's spoken name says it too ("Photos, 3 new").
- **Never offer what will be refused.** A browser that has asked to be let in sees "Request sent", not "Sign in" and the same form again; one that may only look sees "View only" and can ask for more (`viewerButton()` in `app.js`).
- **Every request an admin answers says who is asking**, with the same lines in the same order: Device, Asked from, Here since, Has done (`requestFacts()` in `alerts-admin.js`, `factLines()` in `lib/asking.js`). A new kind of request uses them too, tells the person where they ask what admins will see (`ASKED_FROM_TOLD`), and forgets where they asked from however the request ends (`src/asking.js`).
- **A filtered view reached by a dot looks filtered.** "‹ All photos" at the top, a chip with a ✕, and Photos itself once the dot is gone. When it is empty it says so and offers the whole library.
- **Search results** start with what isn't a photo (Stories, Albums, and People), then the photo count, the order and the decades, right over the photos they are about.
- **A list you search on the server** is `liveSearch()` (`public/js/ui.js`): it waits for a pause in the typing, drops answers to older questions, and shows a failure in red, so it never reads as “nothing found”.
- **Profile and Admin.** The last button in both bars is a circle that stands for you: **Profile**, or **Admin** on an admin's browser. (The code and the addresses still say `more`.) It opens the menu, which starts with what the mark was about, then you, **Your settings** and **Site**. The pages behind it share one frame (`public/js/hub.js`): a grouped sidebar on desktop; on phones a list you tap into, with "‹ Profile" to go back. The pages a browser may use are listed, the rest are simply not there (`public/js/lib/more-tabs.js`): **Your settings** (Profile & Theme, Alerts, My devices, Share links) for everyone; **Manage** (first in the Library group) for anyone who can upload and for admins; the admin's own groups (People, Library, Family tree, Site) for admins only; and, for everyone who is not an admin, **Admin sign-in** at the end. Contributors get no numbers; admins' numbers sit on the rows and on the circle. Addresses: `#/more` (the list; a wide screen opens Profile & Theme beside it), `#/more/<page>`, `#/alerts`, `#/devices`, `#/manage`, `#/admin/<page>`; `#/admin` alone is the list. Nothing else is added to the bars. A new contributor tool goes on Manage (rows, see above); a new admin-only page goes in `ADMIN_GROUPS` (`public/js/lib/admin-tabs.js`); a new personal page goes in `YOU` (`lib/more-tabs.js`). Manage's three tools with long lists have a page of their own (`#/manage/dupes`, `#/manage/requests`, `#/manage/copies`) with "‹ Manage". A tool the admin alone may change shows what it is set to, as text, to everyone else ("Only the admin can change this setting.").
- **A page and its dialog share one piece.** Share links is a dialog from the circle's menu and a photo's Share button, and the same form and list sit on the page itself (`sharePanel()`, `public/js/share.js`). Change the piece, never one of the two; on a page it takes no scrolling box of its own.
- **Your face only after you say yes.** The circle is your initial (a person icon before you have a name), on neutral grey, until you are linked to a person, that person has a picture, and you chose it. Two equal buttons ask; no dot nags; nobody else can answer for you, and a new link asks again. View-only visitors have no circle.
- **Editing pane order:** the details you fill in (When, Who and faces, Where, Caption, Tags, Albums), then "This photo" (Rotate ↺ ↻, Delete, copies), then "Around then", then a "More" list (requests, history, file info).
- **Who lists everyone in the photo**, also those with a named face just below it (`whoIsIn()` in `public/js/lib/faces.js`). The ✕ on someone whose face is named takes the name off the face too, as **Remove name** on the face takes them out of Who; Undo puts both back.
- **The ✕ that takes something off** (a person off a photo, a name, a parent, someone in a group) is grey everywhere: on a chip, or `removeX()` (`public/js/ui.js`) at the end of a row. Nothing is destroyed, so it isn't red; red is for deleting.
- **Text-only actions look like links.** Orange text, underlined, whether it is an `<a>` (goes somewhere) or a `button.link` (does something): "About" and "Edit" on a person card sit side by side and must match. Never mix an underlined one with a bare one in the same row. A bordered or filled control is a button; only text-only actions are links. (`button.link` is underlined in `app.css`; `<a>` is underlined by default; do not set `text-decoration: none` on either except inside chips.)
- **A row of links or facts is separated by a dot.** Use `dotted(a, b, c)` (ui.js): "See photos · See on Family Tree · 2020". A bare gap lets links run together or look like one. The dot is muted and not underlined.
- **One look for a choice:** the chosen one is a white pill in the grey row, everywhere (settings, the leaderboard, the map, groups, printing, and the tabs of Library and People), never a filled blue button; use `segmented()`, which also moves with the arrow keys. **What saves as soon as it changes is a switch** (`toggleSwitch()`, or `switchRow()` outside the admin cards); a tick box is for a form with a Save button, and for ticking several of a list.
- **A button with an icon uses the same markup for `<a>` and `<button>`:** `a.button` is inline-flex like a button, and icons in a page head are 1.125 rem, so the pencil lines up with its words on both. On a read-only page head the back link is on the left and the buttons on the right; the one main action (Edit) is the orange one.
- **Words:** plain and short (see the voice pass, #23). What an admin does is done by “an admin”, never by name (there can be several, and it may not be the one who runs the site); only About this site says who runs it (`test/words.test.mjs`). A detection that isn't a face, or nobody to name, is **“Not a face”**: on the button and in what the pill says. Not "Dismiss" or "Remove face", which say what happens to it but not why. The link to the list of them is “See dismissed detections” (“See faces marked “Not a face”” contradicts itself).
- **The family tree and map are for trusted browsers only.** Who is related to whom (and so who is living, who is a partner or a child) is sensitive, so `GET /api/family`, `/api/family/together`, every write to links, groups of friends and "Not related" answers, the photo filters that work from relations (`descendants_of`, `ancestors_of`, `siblings_of`, `tree_of`, `partners`, a saved group with a rule) and the saving of such a group all go through `requireTrusted` (`src/auth.js`): a view-only visitor, an untrusted member and an untrusted uploader get a 403 and no data. Lists the page needs anyway leave the relation out for them (groups with a rule are not in the boot answer or `/api/collections`). In the app, `canSeeTree(me)` (`public/js/lib/manage-tabs.js`) hides People → Map and Family view, the "branch" chips, the Family list in Edit person and "See on Family Tree"; a deep link (`#/people/map`, `#/people/family?focus=`, `#/family`) lands on one short message (`TREE_LOCKED`, same "Trusted browsers only" wording as Manage) with a way back. One person's dates come from `GET /api/people/:id/life` (no relations) so Edit person still works for everyone. Tests: `test/tree-trusted.test.mjs` and the rows in `test/roles.test.mjs`.

## Decision log (December 2026)

Why the rules above are what they are. The audit screenshots and HTML mockups were thrown away once the work merged; this is what they decided.

**What the audit found.** The old accent blue `#3a6ff7` reached only 4.38:1 on white, so it failed AA everywhere it was used as text. The CSS used 19 font sizes. The save countdown was a 111×32 px pill squeezed into a 22 px row. The search focus ring was 1.29:1, effectively invisible. Dark-theme CSS already existed; only the toggle was missing.

**Owner's decisions.**
- **Colours carry meaning, and each site can tweak the hues.** Blue = action, red = danger, neutral = navigation, info and dismiss, yellow = "look here", faded = unavailable, dashed = missing.
- **The action colour defaults to the site's icon colour, but it must pass contrast** in both themes. If it doesn't, the nearest passing shade is used automatically and Appearance says so; a failing colour is never saved as is.
- **Yellow must not look sickly.** Darkening yellow in sRGB turns it olive, so the fit uses OKLCH lightness and leans yellows toward amber. The default attention colour became `#f5a524`.
- **Text and lines are fitted against `--bg-2`, not `--bg`.** Fitting against white alone left links at about 4.3:1 on the grey panels.
- **Emoji:** keep 🏆 🥇 🥈 🥉; use 🎂 instead of 🎉; stars only where they earn their place; everything else becomes an SVG icon.
- **The save countdown was too large, not too loud.** It became one muted pill per pane. Undo was added because some edits, such as accidentally accepting a face suggestion, are otherwise hard to reverse.
- **Undo of a saved field** is allowed for a person's own edits from the same browser within 10 minutes (`POST /api/edits/undo`), and only if nobody has changed the field since. Viewers can't use it.
- **Taking out is undone like adding** (2026-12-22): the ✕ on an album or a story in a photo's details, and "+ Add to story", offer Undo in the pill, as "+ Add to album" did. So does **Remove from album** for several selected photos: the same pill, over the foot of the page (`offerPagePill()` in `savepill.js`).
- **Rotate** is a "Rotate" label followed by ↺ and ↻ buttons, not a single button.
- **Wording:** "Not a face" on the button and in the pill, and "See dismissed detections" for the list (2026-12-22). It was "Set-aside faces", then "See dismissed faces"; "dismiss" turned out to be confusing.
- **Switches** read **Off [switch] On**, because a lone coloured switch doesn't say whether its label is the current state or the next one.
- **One look for choices and switches** (2026-12-22): the chosen one had been a white pill, a filled blue button or blue text, and things that save at once had been tick boxes in some places and switches in others.
- **Every number box gets a visible label.**
- **On a phone, Browsers & devices** uses a card per device with a "⋯" menu, because the table was unreadable.
- **On a phone, the People grid** gets more columns as text gets smaller, never fewer.
- **The Family view on a phone** shows only a face and a name per card, with icon-only tools in one slim row and details in a bottom sheet. The top bar is hidden in portrait and the bottom tabs in short landscape.
- **Dialogs with a text field:** while the keyboard is up, instructions hide and thumbnails shrink, so the field stays in view at large text sizes.

- **Dots link, and More became Profile** (2026-12-21): "new" is what others added since you last looked, not since your last visit or edit. The number replaces the dot rather than sitting beside it.

**Method, if this is repeated.** Drive headless Chrome over CDP and read the computed size and contrast of every visible control, at desktop and phone sizes, in light and dark. Use a throwaway local `wrangler dev` for admin and editor screens, so the live site never changes. Mock the layouts up before building them. The fitting rule's reference implementation is `public/js/lib/colors.js`, and `test/colors.test.mjs` pins its values.

**Still to do.** #71 covers the phone landscape layout at large scaling and a vertical navigation rail.
