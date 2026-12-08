# Family Photo Gallery

A private, Google-Photos-style archive for a family's photos, made for digitising old prints and slides, and just as happy with phone and camera photos. Family members sign in with a shared password, then browse, search and fill in who, when and where together. Every download has that information written into the file, so it survives outside the app.

It runs entirely on Cloudflare: one Worker, a D1 database for the metadata and a private R2 bucket for the images. There's no server to look after and no build step. For a family archive it usually stays inside Cloudflare's free tier (see [Costs](#costs)).

## What it does

**For everyone with the family password:**

- Browse a fast grid on phone or desktop, by decade or by upload date, and open photos in a full-screen viewer. Under each photo, what's known (or "+ When?", "+ Who?", "+ Where?") opens that field for editing; **Edit** in the top bar opens them all.
- Add or fix the date ("summer 1978", "c. 1965", "late 70s" all work), people, place, caption and tags. Select several photos to edit them all at once: **Select**, long-press on a phone or shift/⌘-click on a computer, then drag across photos (or shift-click another) to pick everything in between. Others see the changes when they next open or reload a page.
- Search across everything: names and nicknames, places, years and decades, captions and tags.
- **Filters:** photos with several people together, or with any of them ("Ann or Bob": tap the "All together ⇄" chip, pick it in Filters, or use **Pick several** on the People page); a people group; with or without anyone named; a place; an album; your stars or anyone's; and when they were uploaded: since your last edits (your last edit from more than a day ago, on any browser signed in with your name) or in the last day, week, month, 3 months or year.
- **Stars** are personal: ★ in the viewer (or press `s`), or Star on a selection. Every browser signed in under your name shares your stars. The viewer shows how many people starred a photo, and starred photos get a small ★ in the grid. Who starred what isn't shown.
- **Thumbs down** ("nobody needs this one", e.g. people only the grandparents knew): 👎 in the viewer, or **Nobody needs** on a selection. Personal like stars, and your star and thumbs down on a photo cancel each other. A vote never hides or deletes anything: the admin (and uploaders) get a "👎 N voted down" shortcut to review those photos and delete what should go, and Filters can hide them from the grid.
- **Albums:** named collections ("Lake Tahoe 1978"). Select photos, then **Album** (or "+ Add to album" in a photo's details) to add them to an album or start a new one. The **Albums** page shows each with its cover. Anyone signed in can make, rename and fill albums.
- **People groups** (People page): a saved set of people, e.g. "The dogs" = Rex and Daisy. Tapping a group, or picking it in search or Filters, shows photos with any of them.
- **Questions:** in a photo's details, an **Ask for help** pill beside When, Who, Where, Caption and Tags asks the family for help with that detail, with an optional note (tick several in the dialog to ask about more than one). Asked details are highlighted, with who asked and why; photos with questions come first in **Needs info** under their own heading, labelled with what's asked, and opening one from there shows and highlights the asked detail. Filling a detail in (not clearing it) answers its questions. The asker then sees "N of your questions answered" at the top of Photos and a dot on Needs info until they've looked, with **Not right? Ask again** on the photo. The asker can take a question back; the admin and uploaders can remove anyone's.
- **Requests:** in a photo's details, anyone signed in can **Ask for** a better copy (re-scan or re-edit it: blurry, faded, crooked, cut off) or for the original to be kept (find the slide, print or negative), with a note. Photos with an open request get a small 🛠 in the grid. Anyone who can upload works through them on **Requests** (an Admin tab; **More → See the requests** for uploaders): each photo is shown large with its details, size, when and by whom it was uploaded (and its file names, for the admin or whoever put that file there), and **Upload a better copy…**, **Found it and kept it**, **Already the best copy** or **Ignore** (moves it to the bottom; **Back to the list** undoes that, and so does someone asking again).
- **Replacing a photo's picture** (**Upload a better copy…** there, or **Replace with a better copy…** in a photo's details): the new file goes up like any upload, then takes the photo's place. It stays the same photo, with the same id, details, people, albums, stars and history; its faces are found again in the new picture and its "better copy" requests are marked done. The old files stay in storage, and the admin can undo it from the edit log (the old picture, its file name and its rotations come back).
- **Leaderboard** (People page): who has named the most faces, added the most details, and uploaded the most photos. Browsers signed in under the same name count together.
- **Order:** Shuffle by default (a new shuffle each visit, the same while you browse; 🔀 to reshuffle), Date (oldest or newest first, with decade jumps), Upload (oldest or newest first, with a heading between uploads: when it was added, who added it and how many photos, one per upload batch even when two share a day; photos from before batches were recorded group by day, and view-only links don't see the names), Location (A → Z or Z → A, in sections by place, photos without one last) or People (most named first). Lists about uploads (new since your last visit, an upload batch, uploaded around a photo) start in upload order, and "taken around then" in date order. **The order you pick is remembered per browser** (local storage, `gallery-sort`) and used the next time the gallery opens, unless nothing is saved or it is no longer one of the orders, when the default applies; lists about uploads keep their own starting order. The server sends date or upload order and the browser sorts the rest (the upload headings use each row's batch id plus `GET /api/upload-batches`, one small ETag'd request); the list rows carry each photo's place and number of people for that.
- **When filter** (`when=`): type it in search (pick the "When" suggestion, or press Enter) or in Filters → When taken. "August 1993", "summer 1978", "1975–1978" and anything else the date field understands match photos dated inside that span; months, seasons and holidays without a year ("June", "summer", "Christmas", "June or July") match that time of any year, and can be narrowed ("Christmas in the 80s"). Only photos dated to within about three months count for those. Plain years and decades on Enter stay a word search, which also finds them in captions and tags.
- **Taken / uploaded around then:** a photo's details show the photos dated just before and after it, and the ones uploaded just before and after it; tapping one opens that stretch (`dnear=<id>` in date order or `near=<id>` in upload order, 150 either side).
- **Share from a phone's photos:** on Android the site installs as an app that appears in the Share Sheet; on iPhone and iPad a Shortcut made for the site does the same. Shared photos open on the Upload page and go through the normal upload. See [Sharing from a phone](#sharing-from-a-phone).
- **Albums from uploads:** on the Upload page, optionally pick or make an album for the batch; photos already up are added, the rest as they arrive. In an album, **Move** sends selected photos to another album.
- **What's new:** a red dot on **Photos** when photos have been added since your last visit (a visit ends after 30 minutes away), with a "✨ N new since your last visit" shortcut. A red dot on the ⓘ button when the site has changed: the ⓘ dialog has a short changelog, kept in `public/js/changelog.js` (add an entry with the next `id` at the top). Both are remembered per browser, with no extra database reads.
- Download one photo (**Original**, **HD** 2048 px or **SD** 1024 px, each with its file size), or a selection as a ZIP or as separate files. Every download carries the current metadata as EXIF and XMP, which Lightroom, Apple Photos, digiKam and exiftool can read, plus `metadata.json` and `metadata.csv` for selections.
- Name faces. Faces are found and grouped in the browser, and naming a group tags every photo in it. Every name confirmed makes the next suggestions better. In a group ("Are these …?" / "Who is this?"), **Photo** under a face shows the whole picture with that face outlined. An unconfirmed face in the details has ✓ to accept its suggestion and ✕ for "not a face", without opening the dialog. Nothing is drawn over the photo itself except while pointing at a face or a name in the details, which outlines that face.
- Share a revocable, view-only link with someone who doesn't have the password.
- Mark photos for deletion. They go to the admin's Trash; nothing is deleted until the admin empties it.

**For the admin** (any browser where the admin password has been entered):

- Upload. Admin browsers can always upload. Other browsers can be allowed one by one, or everyone can be allowed in Settings.
- See every browser that has signed in, undo everything one of them did, block it, or make its edits wait for approval.
- Restore or purge from the Trash, turn off share links, make the site public (view only), and export all metadata.
- Review **possible duplicates**: pairs that look like the same picture. Keep both, or delete one (to the Trash). Anyone who can upload can do this too.
- **Family tree import** (Admin → Family tree): choose a GEDCOM file (`.ged`, exported from MyHeritage, Ancestry, FamilySearch, Gramps and others) to bring in parents, partners (married, former, widowed) and children, birth and death dates and sex. Nothing is saved until **Import**. Each person in the file is matched to someone already here (the same full name; maiden and married names, e.g. "Clara Example" here as "Clara Example Second"; or, on a site that tags people by first name, the only person called just that first name, marked as a guess to check) or added as a new person with no photos yet, ready to tag; the admin can change any match. By default it brings in the people matched and their family up to two links away, not a whole tree of distant ancestors. Dates already typed in on the site are never overwritten. Every change is in the edit log, and **Undo this import** takes the whole import back (people it added, links, dates it filled and its matches), keeping changes made by hand since. Importing the same file again later recognises the people it brought in before.
- **Family tree export** (Admin → Family tree → Download .ged): the site's family as a GEDCOM 5.5.1 file that MyHeritage, Ancestry, FamilySearch, Gramps and others can import. It has names (the last word taken as the surname), other names, sex, birth and death dates, couples (married, partners, former with the divorce, widowed), parents and children (adopted, step and foster ties kept), and friends. Photos, places and captions aren't included, nor are pets and places tagged like people. People imported from a tree keep that tree's id (`_UID`), so its program can match them again. Built in the browser from data the admin already loads; reading the file back gives the same people and links.
- **People → Map and Family view** (#/people/map, #/people/family; old #/family links redirect): People has three views, Pictures (everyone by face), Map and Family view. The map shows every family at once. The biggest is drawn as a tree of faces, all one size (dashed for people with no photo yet), a row per generation, each person with their partners beside them and each couple centred over their children (a divorced or separated couple joined by a dotted line); smaller families are bubbles that open, hung off the friend who links them; below, everyone tagged but not yet in a tree, most photos first. Double-click (or **Find someone**, or **Family view**) to see one person's family: grandparents and parents on the left, brothers and sisters above, partners below in time order (each later one indented, the children of each couple coming from that partner's card), children and grandchildren on the right, friends below. Clicking a partner selects them in place, so the view never jumps to an in-law; "+ their family" goes there on purpose. Pan by dragging, zoom with the wheel or a pinch. The side panel shows who someone is, with their photos and **Edit family…**: add or change parents (birth, adopted, step, foster), partners (married, partners, former, widowed, with dates), children (with which partner) and friends (with a label), or add someone with no photo yet. Changes show straight away but are kept in the dialog until **Save**, which sends them all together (all or none); Cancel asks before dropping them. In Admin → Edit log one save is one group with **Undo this save**.
- **Family details on a person** (Edit on the People page): born and died ("about 1890", "before 1950" and the like are kept as typed), sex (for "mother" or "father" wording later), whether they're part of the family tree (untick for pets and places tagged like people), and their parents, partners, children, siblings, half-siblings and friends.
- **Warm-up mode**: while getting the family started, the family password alone can upload, find faces and merge people.

**Privacy by design:**

- Uploads are stripped of all camera, GPS and Lightroom metadata in the browser before they leave the computer. The only exception is the colour profile, and the image isn't re-compressed. (HEIC, PNG, GIF, WebP and AVIF have theirs blanked in place instead of removed; see [Photo formats](#photo-formats-heic-png-gif-webp-and-avif).)
- Optionally, the camera's date and location become ordinary, editable fields first. The default is set per site, and whoever uploads can choose for their own files.
- Face detection runs in the browser (face-api / TensorFlow.js), so no photo is sent to any outside service.
- **How this site works** (the ⓘ in the header, and a link on the sign-in page) explains all of this in plain language for family members.
- Uploads are de-duplicated by content. Files whose name is already on the site, or that look like a photo already there (even edited or re-scanned), are shown side by side with the existing photo, so you can decide whether to upload them.

## Set up your own site

You'll need a Cloudflare account (free) and Node.js 20 or newer.

1. **Get the code and the Cloudflare tool:**
   ```bash
   git clone https://github.com/pluginpath-ops/FamilyPhotoGallery.git
   cd FamilyPhotoGallery
   npm install
   npx wrangler login
   ```
2. **Turn on R2** at dash.cloudflare.com → R2. R2 asks for a payment method even within the free allowance.
3. **Create the database and the bucket:**
   ```bash
   npx wrangler d1 create family-photos-db       # prints a database_id
   npx wrangler r2 bucket create family-photos
   ```
4. **Configure:** copy `wrangler.example.jsonc` to `wrangler.jsonc`. Paste in the `database_id`, and set your domain in `routes` (or delete `routes` to use the free `*.workers.dev` address). Set `SITE_TITLE` and `ADMIN_NAME`.
5. **Create the tables, then deploy:**
   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```
6. **Set the passwords as secrets.** Each command prompts for a value. Keep these out of files, chat and git.
   ```bash
   npx wrangler secret put FAMILY_PASSWORD
   npx wrangler secret put ADMIN_PASSWORD
   openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
   ```
   Until all three are set, the site shows a "not set up yet" page. Changing `SESSION_SECRET` later signs everyone out.
7. **Open the site** and sign in with the family password. Go to **Admin**, type the admin password to make this browser the admin, and look through **Admin → Settings**. Then share the family password with the family.
8. **Optional, for iPhones: make the site's Shortcut** (needs a Mac): `npm run shortcut -- --upload`. See [Sharing from a phone](#sharing-from-a-phone).

**More than one site:** one checkout can run several separate archives, for example one per side of the family. Each has its own photos, people, passwords and admin. Add an `env` block per site (there's a commented example in `wrangler.example.jsonc`), create its own database and bucket, and add `--env <name>` to the migrate, deploy and `secret put` commands.

**Updating:** `git pull`, then `npm run db:migrate:remote` (it only applies new migrations), then `npm run deploy`. Remake the iPhone Shortcut (`npm run shortcut -- --upload`) only when a change says so.

## Day to day

### Uploading from Lightroom

Export JPEG only (RAW stays on your disk): **sRGB, full size (no resize), quality 75–90**, then drag the files onto the **Upload** page. Exact copies are always skipped, so re-uploading a folder is safe.

So a photo can be traced back to its raw file for a re-edit later:

- **File Naming:** keep the original name (*Rename To: Filename*, or a template that includes it), so `IMG_1234.CR2` exports as `IMG_1234.jpg`. The uploaded file name is kept for every photo.
- **Metadata:** *All Metadata* (not "All Except Camera & Camera Raw Info"). That puts the raw file's name (`crs:RawFileName`) and Adobe's document ids in the export. The uploading browser reads them, then strips the file as usual.

The admin sees the file name and "from IMG_1234.CR2" under each photo's details, and both (with the document ids and the scan time) are in **Admin → Settings → Export all metadata** and the archive script's `metadata.json`/`metadata.csv`. They're never written into downloads. Photos uploaded before this have their file name but not the raw link.

- **When from the files:** each upload keeps the file's own date privately (the camera's date taken, or else when the file was last changed). **Edit → Use file dates…** on a selection sets When from it, for photos without one (or, if ticked, replacing theirs). It first shows the range of dates and how many per year, since for scans it's only the scan date. Only for the uploader's own photos, or any for the admin; each change is an ordinary edit.
- **Batch details:** **Add details…** on the Upload page sets the date, place, people, tags or caption for the whole batch, such as a trip name or roll number. You can set them before, during or after the upload. When a batch finishes, **Review this batch** opens those photos, all selected, ready to edit. **Who's in this upload?** then offers that batch's faces to name.
- **Possible duplicates:** a file that looks like a photo already on the site (see [Duplicates by appearance](#duplicates-by-appearance)), or has the same file name (ignoring case and .jpg/.jpeg), or matches another file in the same upload in either way, steps aside while the rest of the upload carries on, and waits in a panel at the top of the Upload page (the Upload tab shows how many are waiting). There it is shown next to the photo it may be, with the reason ("same file name · looks very similar", "same file name · looks different"…) and **Skip it**, **Upload anyway, keep both** or **Replace the one here**, plus "do the same for the rest". Uploading anyway marks it as a possible duplicate for **Admin → Duplicates**, unless the only reason was the name and the pictures plainly look different (cameras reuse names like IMG_0001). Replacing uploads the new file, copies the old photo's date, place, caption, people and tags onto it (the old values win, since they were filled in by hand), and moves the old photo to the Trash; both steps are ordinary edits, so they can be undone.
- **Choosing files:** the Upload page takes JPEG, HEIC, PNG, GIF, WebP and AVIF (see [Photo formats](#photo-formats-heic-png-gif-webp-and-avif)). Any other file in a drop or chosen folder is **left out rather than failing the batch**, with a note saying how many and of what kind. Tick **Only JPEG** to leave out every other format too.
- **Failed uploads** (a dropped connection, say) show a **Retry** link, and **Retry the N that failed** when there are several. Retried files stay in their batch.
- **Clear list and start a new batch** (top of the Upload page) empties the list once an upload has finished, so the next files dropped are clearly a batch of their own.
- **Image sizes:** each upload stores the original (untouched, for downloads), a 2048 px display copy, a phone-size copy and a 480 px-tall thumbnail for the grid (JPEG quality 0.70, about 50 KB), all made in the uploading browser. The phone-size copy is 1024 px at JPEG quality 0.75 by default (about 100 KB, a quarter of the display copy). The viewer always loads it first. It switches to the display copy when the photo is zoomed, or shown more than a quarter bigger than the phone copy on a large screen (never on phones). On desktop, the viewer's **HD** button (remembered per browser) skips the small copy altogether, which is handy for a slideshow on a big screen.
- **Rotating** (uploaders and admins, in the photo's details) never changes the original: its new orientation is stored as metadata and written into downloads. Only the copies the site shows are turned, from the 2048 px copy in that browser, so it takes a moment rather than re-downloading the full-size original. Turning a photo back to a way it has stood before reuses the copies from then. Face crops are re-cut from the turned photo afterwards (any browser that can upload also fixes crops left sideways by earlier rotations, quietly, once per visit). **Rotate** on a selection turns several photos the same way (left, right or 180°), two at a time in that browser; the selection stays, so they can be turned again.
- **Phone-size copies** (Admin → Settings): **Try other settings** previews random photos side by side (display copy against a copy made right there at the chosen size and quality, with file sizes), and **Use** makes that the setting for new uploads. Each photo records the setting its copy was made with, so copies from different eras keep working side by side; the card counts them and offers **Make N missing** (photos uploaded before phone-size copies existed) and **Remake N older ones**. Both run in that browser (download each display copy, shrink it, upload the result), can be stopped, and pick up where they left off. A remade copy replaces the old file in storage.
- **Camera date and location** (Admin → Settings): *use* gives each upload the date it was taken and its GPS position, plus the location, city, state and country if Lightroom filled them in. *Ignore* is for scans, where the camera date is just the scan date. The default per site is `UPLOAD_EXIF` in `wrangler.jsonc`. Whoever uploads can override it for a batch with **Keep photo data / Clear photo data** on the Upload page; the choice stays as you set it for every new batch until you use **Clear list and start a new batch** or reload the page, which put it back to the site default. With *Clear*, the date and location never leave the uploader's computer.

### Faces

- **Finding faces** runs on browsers that may upload: automatically for each photo as soon as it has uploaded (using the copy already in the browser, so nothing is downloaded again), or from **People → Find faces now** for older photos. It takes about 1–5 s per photo on a laptop. The first photo is slower while the ~13 MB models load. Keep the tab open; a small progress pill has a Stop button.
- **Naming:** People → **Faces to name** shows groups of similar faces, with "Is this Bob?" groups first. Tap faces to leave them out (or **Select none**, then tap the ones that are Bob), then confirm or type a name. **Not Bob** does the opposite: the selected faces are never suggested as Bob again and wait, unnamed, for someone who knows. In a photo's details, a suggested face ("Bob?") has a ✓ to say yes in one tap.
- **Duplicate people** ("Bob" and "Bob Smith", or a misspelling): the admin sees **Possible duplicates** on the People page, with **Keep “Bob Smith”** / **Keep “Bob”** / **Different people**, or uses **Edit → Merge into…** (type to find the other person). Merging moves photos, named faces, "not this person" marks and people groups across, and the old name becomes an alias so searching for it still works. Typing a name anywhere also offers near spellings, so a typo finds the existing person instead of adding a new one.
- **Renaming someone:** People → **Edit** on their card, **Edit Bob…** after tapping one of Bob's named faces on a photo, or **Edit person** next to the chip when the photos are filtered to just Bob. A new name keeps the old one as an alias (unless only case or spacing changed), so searching for it still works; remove it from **Also known as** if it was just a typo.
- **People pictures:** each person's picture on the People page is the clearest of their named faces unless someone picks one: **Edit → Choose picture…** (their named faces, by decade), or tap a named face on a photo → **Use as Bob's picture**. **Automatic** goes back.
- **It learns from names.** After each change the unconfirmed faces are regrouped around the faces already named: a face is suggested as Bob when its nearest named face is Bob's, within 0.45, and clearly nearer than anyone else's. On a test archive of 303 named faces that is right about 95% of the time. Faces left out of "Are these Bob?" are remembered as not Bob. The rest are grouped by likeness at 0.42, never two faces from one photo in a group. Regrouping runs in a trusted browser when the People page opens (well under a second for a few thousand faces) and only saves what changed.
- **Where someone is, without a face:** when the finder missed someone (back of a head, a profile, tiny, blurry, a baby), the pin on their chip in a photo's details marks them: tap it, then tap where they are (Esc or Cancel to stop; tap the pin again to move it or **Take away**). It's a point, not a box, kept in the original's frame so it turns with the photo, and shown as a small ring only while pointing at their name. Points live in their own table (`photo_points`), so face grouping, crops, look-alikes and face counts never see them. Marking someone not on the photo (through the API, or after someone else took them off meanwhile) adds them to it. Each change is an edit (entity `point`), so the admin can revert it.
- Face naming is an ordinary edit, so it can be undone. Downloads include named faces as MWG face regions, and marked points as small square face regions (2% of the shorter side) around the point, because most programs skip MWG's bare-point regions.
- The detector is made for human faces. It also catches some dog faces, and the odd pattern in rocks or clouds; use "Not a face" for those.

### Duplicates by appearance

The same picture often arrives twice: re-exported at another size or quality, cropped, brightened, turned to black and white, or a print scanned again. Exact copies are skipped by their content hash; for the rest, each photo gets an appearance fingerprint, made in the uploading browser from its thumbnail with no extra download. It is a 64-bit DCT hash (pHash) plus a 64-bit gradient hash (dHash) of the photo's central 80%, in greys, so brightness, contrast and colour don't change it. A new photo is checked at a few crop sizes and positions and in all eight turns and mirror images, so crops of up to about 10% and sideways or back-to-front scans are still caught. In tests on about 300 sample photos, 99% of edited copies of ordinary photos were caught, as were 86% of pairs of Lightroom's own heavier edits (exposure, profiles, vignettes). Unrelated photos didn't match, except near-featureless ones such as two colour gradients or two grainy blanks. Plain skies, colour gradients and blank scans give weak fingerprints, so they only match near-identical copies. Some false alarms remain, mostly two frames of the same scene taken moments apart; that's why it asks instead of skipping, and why the review list puts the closest pairs first and labels the loosest ones "could be another shot".

- **At upload** a look-alike is shown beside the photo it resembles, with **Skip it** or **Upload anyway**. Uploading anyway marks the new photo as a possible duplicate; its info panel then says "Possibly the same photo as #12".
- **Older photos** (uploaded before this existed) are checked from **Admin → Duplicates → Check N photos**. That runs in that browser and downloads a copy of each photo: its 2048 px copy (about 400 KB, the default) or, for a big archive on a slow connection, its thumbnail (about 45 KB). The choice is on the same card and is remembered per browser. A pill shows the progress and has a Stop button, and the next run carries on where it stopped.
- **Admin → Duplicates** lists the pairs side by side, with sizes and file names. Browsers that can upload get the same page without the admin password (from **More**, the Upload page, or "sort it out" on a photo), minus the original file names; an untrusted browser's delete is only a flag for the admin. **Keep both** takes a pair off the list. **Delete this one** first copies whatever only that photo had to the one kept (a date, place or caption the kept one lacks; people and tags are added together), then deletes it as an ordinary delete, so it goes to the Trash and can be undone.
- Comparing happens in the browser: it fetches every fingerprint once (16 bytes a photo), so 10,000 photos is about 450 KB, and checking one photo against them takes about 15 ms. The Worker only stores fingerprints and pairs.
- To re-tune: `public/js/lib/phash.js` holds the rule (`MATCH`). `npm test` checks it against edited copies; `node scripts/make-phash-fixtures.mjs` (macOS, uses `sips`) rebuilds those copies.

### Sharing

- **View-only links:** anyone signed in can make a link from their menu (top right) or from a photo's share button. The link doesn't contain the password. Whoever opens it can browse, search and download, but not change anything. Links can be turned off by their maker or the admin (**Admin → Sharing**), and blocking a browser turns off its links.
- **Who can view** (Admin → Sharing): *password or share link* (the default), or *anyone with the address*, which makes the site public and view only. Editing always needs the family password.

### Sharing from a phone

Family members can send photos to the site from their phone's own Share Sheet (Photos, Google Photos, Gallery → Share), without a native app. The **Upload page** has a "Share from your phone's photos" card with the steps. It's open on phones and folded away on a computer. However they arrive, shared photos join the current batch on the Upload page and go through the normal upload. That means the same metadata stripping, copies, duplicate checks, "Only JPEG", Retry, the album choice, and at most 50 at a time on a phone (the rest wait with **Add the next N**). The site's Worker never processes a shared photo: it has too little CPU for that.

**Android (Chrome):**

- Each site is an installable app (a PWA) with its own name (`SITE_TITLE`; the short name under its icon and in the Share Sheet is `SITE_SHORT_NAME`, about 12 characters, so set it, or a long title is cut to its first word) and icon colour (`SITE_COLOR` in `wrangler.jsonc`, `#rrggbb`; without it a colour is picked from the title, so two sites look different). The Worker makes the manifest and icons (`src/webapp.js`).
- **Its own icon (optional, `SITE_ICON`):** by default the Worker draws a white sun and hills on the site's colour (app icons, the browser tab's favicon). To use a picture of the site's own, keep your artwork outside this repo (a square PNG of at least 512 px, or an SVG if `rsvg-convert`, ImageMagick or Inkscape is installed; draw it edge to edge and keep what matters inside the middle 80% circle, as Android crops app icons) and run `npm run icons -- --source ~/art/example-family.png --env <name> --upload`. That makes 16, 32, 180, 192 and 512 px PNGs (`icons/<name>/`, git ignores it; `--background "#rrggbb"` fills transparent parts) and puts them in the site's bucket as `app/icon-<size>.png`. Then set `"SITE_ICON": "1"` in that site's `vars` and deploy; change it (`"2"`, …) after uploading a new set so phones fetch it again. The icon is then the manifest's app icons, the iPhone home-screen icon, the favicon and the logo in the page header and on the sign-in page. A site serves an uploaded file only if it is a PNG of exactly that size (checked by its bytes, at most 1 MB), with `content-type: image/png` and `nosniff`; with `SITE_ICON` unset, or a file missing, wrong or the bucket unreachable, it quietly serves the drawn icon (and the header shows the drawn glyph), never a broken image. Each `--env` site has its own bucket, so its own icon.
- Once it's installed (Chrome's ⋮ menu → **Add to Home screen** / **Install app**, or the **Install** button on the Upload page when Chrome offers one) and opened once, the site appears in the Share Sheet. Chrome only lists it there once installed: this is Android's Web Share Target, which Safari and Firefox don't have.
- A shared photo goes to the site's Service Worker (`public/sw.js`), which keeps it **on the phone** (IndexedDB) and opens the Upload page. Nothing reaches the server until the normal upload. Photos that aren't taken within 2 days are dropped (the originals stay in the phone's gallery). Signing out empties them.
- If the Service Worker isn't running yet (straight after installing), the share goes to the server instead and is handled like the iPhone's (below), using the browser's sign-in.

**iPhone and iPad (Shortcuts):** Safari can't receive shares, so each site has its own Shortcut, **"Share to <site title>"**, in the Share Sheet.

- **Its name:** each site's Shortcut has its own name, `SITE_SHORTCUT_NAME` in that site's `vars` (about 25 characters, as it reads in the Share Sheet, e.g. "Send to Grandma's Album"). Shortcuts names a Shortcut after its file, so the site serves the file under that name; deploy after setting it. `npm run shortcut` refuses a site without one, or with a name another site in `wrangler.jsonc` already has.
- **Making it (admin, once per site, on a Mac):** `npm run shortcut -- --upload` (add `--env <name>` for another site, and `--url https://…` if the site has no route in `wrangler.jsonc`). It builds the Shortcut with the site's address, signs it with `shortcuts sign --mode anyone`, and puts it in the site's own R2 bucket (`app/share.shortcut`). The Upload page's **Download the Shortcut** serves it from there. Signing asks Apple's servers, in the name of the Apple Account signed in on the Mac (the file holds an Apple certificate with an opaque account id, no name or email). So the signed file is kept in the site's bucket and in `shortcuts/` (git ignores both), never in the repo. Apple's certificate in it is valid for about a year: run it again before then, or whenever the Shortcut changes. Without `--upload` it only builds, and prints the upload command.
- **On the phone** (the steps are on the Upload page): **Make a Share code** and copy it, **Download the Shortcut**, **Add Shortcut** and paste the code when asked. Then Photos → select → **Share** → **Share to <site>**. The first time, iOS asks to allow the Shortcut to send to the site.
- **Share codes** let the Shortcut send without the browser's sign-in. A code acts for the browser that made it: blocking that browser, or taking away its uploads, stops its codes too. Only a hash is kept. A code can do one thing, put photos in the waiting area. It can't read anything, and it can't add a photo without someone signed in on the Upload page. Turn one off under "Share codes made in this browser" on the Upload page (the admin can turn off any code).
- **What happens:** the Shortcut posts the photos to `POST /api/share-upload` with the code. The Worker checks they're photos (by their bytes) and keeps them, untouched, in R2 under `share/<claim>/` for up to **24 hours**. It answers with a claim link, which the Shortcut opens in Safari. The Upload page fetches them into the upload, then deletes the waiting copies. Expired ones are deleted the next time anyone shares, and daily if the site has the cron trigger from `wrangler.example.jsonc` (`"triggers": { "crons": [...] }`).
- **Limits:** 50 photos per share. The iPhone Shortcut sends them one at a time (Shortcuts puts only the first of several files in a form), so the 40 MB cap on a request (a Worker reads the whole request into its 128 MB of memory) is per photo. A browser can have at most 20 shares (300 MB) waiting.
- **Open:** the Shortcut's file format isn't documented by Apple. It has been built and signed, and the site's side tested with the same request, but the Shortcut itself hasn't yet been run in the Shortcuts app or on a phone. Test it on an iPhone (and Android on a phone) before telling the family.

**Screenshots for the steps:** put them in `public/help/` and each step shows its picture; a missing one just isn't shown. The names are `android-1-install.png`, `android-2-share.png`, `android-3-upload.png`, `ios-2-setup.png`, `ios-2-add.png`, `ios-3-scroll.png`, `ios-3-share.png`, `ios-4-allow.png`. Everything in `public/` can be seen without signing in, so **no family photos or faces in them** (share a test picture, or crop). About 360 px wide (`sips -Z 720` for sharp 2× images) and under 100 KB each.

### A test site with sample photos

A throwaway site (its own database and bucket, see "More than one site") is the place to try any branch on a phone. `scripts/seed-site.mjs` fills one with sample photos and data from a manifest you keep outside the repository, and empties it again:

```bash
npm i --no-save playwright-core          # once; it drives your installed Google Chrome
export ADMIN_PASSWORD=...                # the test site's admin password (never on the command line)
node scripts/seed-site.mjs seed  --url https://test.example.com --manifest ~/data/test-site/manifest.json
node scripts/seed-site.mjs reset --url https://test.example.com --yes     # deletes every photo, person, album and family link
```

`seed` uploads each file through the app's own Upload page (so the browser-side work, such as removing camera data, making the copies and the duplicate fingerprints, runs as it does for a person), then sets dates, places, people, tags and albums, imports an optional GEDCOM family tree and adds friend links through the same API the app uses. Progress is kept next to the manifest, so a stopped run can be started again. The manifest format is described at the top of the script. Use only photos you may publish (public domain, CC0, or your own) and keep their source and licence in a list of your own. **Never run `reset` against a site with real photos.**

### Backups

- **Everything, to your disk:** `npm run archive -- ~/Pictures/family-archive --url https://photos.example.com` asks for the admin password. It mirrors every photo, with its metadata written in, into `<decade>s/` folders, plus `metadata.json` and `metadata.csv`. Re-running it only downloads what's new or changed.
- **Database:** D1 Time Travel can restore the database to any minute in the last 7 days (`npx wrangler d1 time-travel restore family-photos-db --timestamp=…`). Plain `wrangler d1 export` refuses the search index; `--compatibility sqlite3_cli_only` gets past that (see [A local copy of a real site](#a-local-copy-of-a-real-site)), but `metadata.json` from the archive is still the long-term copy.

## Costs

Everything starts on Cloudflare's free tiers. The allowances are per Cloudflare account, so several sites share them.

| Service | Free each month | When it starts to cost |
|---|---|---|
| R2 storage | 10 GB | $0.015 per GB-month above that. 2,000–10,000 full-size JPEGs is roughly 15–120 GB, so about **$0.10–$1.65/month**. Downloads and viewing are always free. |
| R2 operations | 1M writes, 10M reads | Not reachable by a family (about 3 writes per uploaded photo). |
| Workers | 100,000 requests/day | Thumbnails are cached by browsers. Workers Paid is $5/month if you ever need more. |
| D1 | 5M reads, 100k writes/day, 5 GB | Far below the limits. |

## Photo formats: HEIC, PNG, GIF, WebP and AVIF

The Upload page takes JPEG (as always) and, in addition, the formats phones and apps produce. The browser always shows JPEGs: whatever the format, each photo gets a 2048 px copy, a phone-size copy and a thumbnail as JPEG, **made on the uploading device**, so almost no conversion compute is spent on the server.

| Format | Stored as | Who makes the JPEG copies | Downloaded with the details written in? |
|---|---|---|---|
| JPEG | the file | the device | the original and every copy |
| **HEIC** (iPhone's default) | the HEIC **and** a full-size JPEG made from it | the device if its browser opens HEIC (Safari); otherwise the Worker makes the 2048 px one and the device makes the rest from it | the full-size JPEG and every copy; **not** the HEIC |
| **PNG, GIF, WebP, AVIF** | the file | the device (every browser opens them; a GIF shows its first frame) | the HD and SD JPEG copies; **not** the original |

- **HEIC and Cloudflare Images:** the only conversion the Worker does is HEIC → JPEG, with the [Images binding](https://developers.cloudflare.com/images/) (`"images": { "binding": "IMAGES" }` in `wrangler.jsonc`; see `wrangler.example.jsonc`). A phone uploads the HEIC once and gets back, at most, a 2048 px JPEG (about 400 KB). No decoder runs on the phone, so there's no extra memory use beyond the 50-photo limit already there. Without the binding the site still works, and says so when someone uploads a HEIC. Check Cloudflare's current Images pricing and free allowance (conversions are billed per unique transformation); each HEIC is converted at most twice (full size, and 2048 px for browsers that can't open HEIC). Its input limit through the binding is about 20 MB per file.
- **Why the full-size JPEG:** HEIC can't carry the family's edited details (date, people, place) with this app's metadata writer, but a JPEG can. So the default download of a HEIC photo is the full-size JPEG with the details written in, and **Original (HEIC)** is a separate button for the file as taken.
- **PNG, GIF, WebP, AVIF originals can't carry the details either.** Their "Original (PNG)" download is the file as uploaded, and the page says so beside the button. The details are in the JPEG copies (HD and SD) and in the `metadata.json`/`.csv` of a ZIP or the archive. In a ZIP or the archive, these photos' files keep their own extension.
- **Metadata:** as for JPEG, the camera's metadata never leaves the uploader's device unless *Keep photo data* is chosen. The file is stored with its Exif/XMP (and PNG text, GIF comment) blocks zeroed in place, so it is otherwise byte-identical to what was uploaded, and the Worker refuses a file that still has them (it looks at the first 256 KB, where cameras put them). Date taken, GPS and location names are read first and used as for JPEG.
- **Upright:** HEIC, PNG, WebP and AVIF are turned by their own container, which the browser and Cloudflare apply, so these photos are stored with orientation 1.
- **Duplicates:** a HEIC is recognised by its own hash as well as its JPEG's; the same file name in another format (`IMG_0001.HEIC` and `.JPG`) is flagged as a possible duplicate.
- **Leaving files out:** a drop or chosen folder with other files (RAW, XMP sidecars, videos, TIFF, BMP, SVG) isn't rejected: those are left out, with a note ("Left out 37 files … (20 .cr2, 17 .xmp)"). Tick **Only JPEG** to leave out every other format too (remembered per browser).
- **Not done yet:** videos and Live Photos (opt-in). The `source_key` column is generic on purpose, and a "motion clip" file can sit beside it later; video would need Cloudflare Stream or Media Transformations, which the Images binding doesn't do. Animated GIF/WebP play as their first frame for now (the animation is kept in the stored original). RAW attachments are issue #8.

## Development

```bash
cp .dev.vars.example .dev.vars   # local passwords for the dev server only
npm run db:migrate:local
npm run dev                      # http://localhost:8787 with its own throwaway data
npm test                         # unit tests; the metadata tests use exiftool if it's installed
```

### Checks

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml), one job called **Checks**, with no Cloudflare account or secrets (nothing deploys, nothing touches a site):

1. `npm install` (not `npm ci`: the repo deliberately tracks no `package-lock.json`, and `npm ci` refuses to run without one).
2. `scripts/check-repo.mjs`, the guard rails. It fails if a real `wrangler.jsonc`, `.dev.vars`, `shortcuts/` or `icons/` output, `package-lock.json` or an obvious secret is tracked, or if a family site's name appears in any tracked file. The names are not kept in the repo: set them in the `GUARD_FORBIDDEN_WORDS` repository variable (comma separated) for CI, or in a git-ignored `.guard-words` file (one per line) for local runs; with neither, that one check is skipped with a notice. It only warns, on pull requests, when `public/` or `src/` changed without `public/js/changelog.js`.
3. `scripts/check-syntax.mjs`: `node --check` over `src/` and `public/`.
4. `npm test`.
5. `scripts/check-migrations.mjs`: files in `migrations/` are numbered uniquely and with no gaps.
6. Using a placeholder `wrangler.jsonc` copied from `wrangler.example.jsonc`: the migrations apply to an empty local D1, and `wrangler deploy --dry-run` builds the Worker.

Run the same locally with `npm run check` (add `--base origin/main` to `node scripts/check-repo.mjs` for the changelog warning). Dependabot opens weekly pull requests for npm (wrangler) and for the GitHub Actions versions.

**Branch protection (switch on by hand, once the workflow has run at least once):** GitHub → Settings → Branches → add a rule for `main`: *Require a pull request before merging*, *Require status checks to pass before merging* with **Checks** selected, and *Require branches to be up to date before merging*. The workflow doesn't change any repository setting.

### Smoke-test deploy

[`.github/workflows/smoke-deploy.yml`](.github/workflows/smoke-deploy.yml) puts a commit on **one long-lived public test site** (throwaway data, no real family) and runs [`scripts/smoke-test.mjs`](scripts/smoke-test.mjs) against it. It is separate from CI on purpose: CI runs on pull requests (including forks) and has no secrets; this workflow only ever runs for a push to `main` of this repository (after **CI** succeeded) or when someone with write access starts it by hand.

- **After a merge:** `workflow_run` on CI. It is off until you set the repository variable `SMOKE_DEPLOY_ON_MAIN` to `true`, and it runs from `main`'s copy of the workflow, so a pull request can't change it or read its secrets.
- **By hand:** Actions tab (or the GitHub mobile app) → *Smoke-test deploy* → *Run workflow*, optionally with a branch, tag or commit in **ref** (default `main`). The app code comes from that ref; the scripts (config generator, smoke test) always come from the default branch.
- One deploy at a time (`concurrency`, never cancelling one in progress). Secrets sit in the **`test-site`** GitHub Environment, so you can add *Required reviewers* there for an approval step.
- Steps: generate `wrangler.jsonc` from [`wrangler.example.jsonc`](wrangler.example.jsonc) and the variables below (nothing real is committed) → record the **D1 Time Travel bookmark** (printed in the job summary with the restore command) → `wrangler d1 migrations apply DB --remote` → `wrangler deploy` (tagged with the commit) → smoke test, retried briefly while the new version spreads. The summary shows the deployed commit and URL.
- **Can't deploy anywhere else:** the repository variables `SMOKE_ALLOWED_URL` and `SMOKE_ALLOWED_WORKER` are the allow-list. [`scripts/make-test-site-config.mjs`](scripts/make-test-site-config.mjs) stops the run, before anything touches Cloudflare, unless the Worker name equals `SMOKE_ALLOWED_WORKER` and the site URL has the same origin as `SMOKE_ALLOWED_URL`; the generated config has exactly one Worker, one route and no `env` blocks. `smoke-test.mjs` refuses any URL that isn't the allow-listed one. The real safety net is the Cloudflare token, scoped to this site only (below).
- **The smoke test is read-only:** page, `/api/site` title, manifest, service worker, the icons (PNG, right size), a wrong password (must be refused), contributor sign-in, a non-empty photo list and one photo's details, upload batches, share codes, the Shortcut route, and `/api/share-upload` refusing an unauthenticated caller. It never uploads, edits or deletes a photo. Its only write: each sign-in adds a row to the site's list of devices, as any new browser would. Run it yourself: `SMOKE_PASSWORD=... node scripts/smoke-test.mjs --url https://test.example.com --allow-url https://test.example.com [--title "Site Title"]` (`--no-login` to skip the password checks).

**Variables and secrets** (names are exactly what the workflow reads):

| Where | Name | What it is |
|---|---|---|
| repository variable | `SMOKE_ALLOWED_URL` | `https://` origin of the one test site; the allow-list for the deploy and the smoke test |
| repository variable | `SMOKE_ALLOWED_WORKER` | the one Worker name that may be deployed |
| repository variable | `SMOKE_DEPLOY_ON_MAIN` | `true` to deploy automatically after CI passes on `main`; leave unset for manual runs only |
| repository variable | `GUARD_FORBIDDEN_WORDS` | see *Checks* above (not used by this workflow, but the repo checks need it) |
| environment `test-site` variable | `TEST_SITE_WORKER_NAME` | Worker name; must equal `SMOKE_ALLOWED_WORKER` |
| environment variable | `TEST_SITE_URL` | same origin as `SMOKE_ALLOWED_URL`; its host becomes the Worker's custom-domain route |
| environment variable | `TEST_SITE_D1_NAME`, `TEST_SITE_BUCKET_NAME` | the test site's D1 database and R2 bucket names |
| environment variable | `TEST_SITE_TITLE`, `TEST_SITE_SHORT_NAME`, `TEST_SITE_SHORTCUT_NAME` | site vars (`SITE_TITLE`, `SITE_SHORT_NAME`, `SITE_SHORTCUT_NAME`); the title is also what the smoke test expects |
| environment variable (optional) | `TEST_SITE_ICON`, `TEST_SITE_COLOR`, `TEST_SITE_ADMIN_NAME`, `TEST_SITE_UPLOAD_EXIF` | `SITE_ICON`, `SITE_COLOR`, `ADMIN_NAME`, `UPLOAD_EXIF` |
| environment secret | `TEST_SITE_CLOUDFLARE_API_TOKEN` | the scoped API token |
| environment secret | `TEST_SITE_CLOUDFLARE_ACCOUNT_ID` | the Cloudflare account id (a scoped token can't look it up) |
| environment secret | `TEST_SITE_D1_ID` | the database's id (a secret so it stays out of the public logs) |
| environment secret | `TEST_SITE_CONTRIBUTOR_PASSWORD` | the test site's contributor (family) password, for the sign-in checks |

The Worker's own secrets (`FAMILY_PASSWORD`, `ADMIN_PASSWORD`, `SESSION_SECRET`) are already on the Worker; `wrangler deploy` keeps them, and this workflow never sets or reads them.

**Cloudflare API token.** Create it by hand in the dashboard (My Profile → API Tokens → *Create Token* → *Create Custom Token*; wrangler can't create tokens). Give it only:

- *Account* → **Workers Scripts: Edit**
- *Account* → **D1: Edit** (migrations, Time Travel)
- *Account* → **Workers R2 Storage: Edit** (wrangler checks the bucket binding)
- *Zone* → **Workers Routes: Edit** (the custom domain), and *Zone* → **Zone: Read**, with *Zone Resources* limited to the test site's zone
- *Account Resources*: just your account. Add an expiry date. Cloudflare doesn't scope Workers or D1 permissions to a single Worker or database, so the token can reach anything else in that account's Workers and D1: keep the test site on a separate Cloudflare account if that matters (the allow-list in this workflow is the second lock). Cloudflare Images isn't needed to deploy. If a run fails with an authentication error naming a permission, add exactly that one.

**Owner checklist** (once; replace every `<placeholder>`, never commit real values):

1. Create the token above and note the account id (dashboard sidebar → Workers & Pages → Account ID).
2. Create the environment: repo → Settings → Environments → *New environment* → `test-site`. Optional: *Required reviewers* (add yourself) so each deploy waits for your tap; restrict *Deployment branches* to `main` if you only deploy `main`.
3. Set the variables and secrets (the `--env` ones land in that environment):

```bash
gh variable set SMOKE_ALLOWED_URL --body "https://<test-site-domain>"
gh variable set SMOKE_ALLOWED_WORKER --body "<worker-name>"
gh variable set SMOKE_DEPLOY_ON_MAIN --body "true"        # optional: deploy after every green merge to main
gh variable set GUARD_FORBIDDEN_WORDS --body "<name1>,<name2>"   # family-site names the repo checks must never see

gh variable set TEST_SITE_WORKER_NAME --env test-site --body "<worker-name>"
gh variable set TEST_SITE_URL --env test-site --body "https://<test-site-domain>"
gh variable set TEST_SITE_D1_NAME --env test-site --body "<d1-database-name>"
gh variable set TEST_SITE_BUCKET_NAME --env test-site --body "<r2-bucket-name>"
gh variable set TEST_SITE_TITLE --env test-site --body "<site title>"
gh variable set TEST_SITE_SHORT_NAME --env test-site --body "<app name>"
gh variable set TEST_SITE_SHORTCUT_NAME --env test-site --body "<Shortcut name>"
gh variable set TEST_SITE_ICON --env test-site --body "<icon tag>"      # optional, like TEST_SITE_COLOR / _ADMIN_NAME / _UPLOAD_EXIF

gh secret set TEST_SITE_CLOUDFLARE_API_TOKEN --env test-site            # prompts; paste the token
gh secret set TEST_SITE_CLOUDFLARE_ACCOUNT_ID --env test-site
gh secret set TEST_SITE_D1_ID --env test-site
gh secret set TEST_SITE_CONTRIBUTOR_PASSWORD --env test-site
```

4. Run it once by hand (Actions → *Smoke-test deploy* → *Run workflow*) and check the job summary: restore point, deployed commit, smoke-test table.
5. Rollback: the database from the bookmark in the job summary (`npx wrangler d1 time-travel restore <database> --bookmark=<bookmark>`, within 7 days; prefer fixing forward after a migration), code with `npx wrangler rollback`. To stop automatic deploys, delete the `SMOKE_DEPLOY_ON_MAIN` variable.

Notes: this repository is public, so Actions logs are too: nothing in the workflow prints secrets, and the database id is a secret so GitHub masks it. The first migration or deploy that fails halfway needs a look at the summary's bookmark, as with any manual deploy (see [docs/PRE-DEPLOY-CHECKLIST.md](docs/PRE-DEPLOY-CHECKLIST.md)).

### A local copy of a real site

To try a change on a real site's people, edits and family links without touching it (photos stay in its bucket, so thumbnails don't show):

```bash
# 1. Read-only for the live site: run where that site's wrangler config is, with its database name and env.
npx wrangler d1 export <database> --env <site> --remote --compatibility sqlite3_cli_only --output ~/Downloads/copy.sql
# 2. Load it into a separate local database (replaced each time) and apply this branch's migrations.
npm run local-copy -- ~/Downloads/copy.sql
# 3. http://localhost:8788: sign in with FAMILY_PASSWORD from .dev.vars, ADMIN_PASSWORD on the Admin page.
npm run dev:copy
```

Keep the export out of the repository: it's the family's data (`*.ged` files are git-ignored too). The copy lives in `.wrangler/test-copy`, apart from `npm run dev`'s data; its search index starts empty (Admin → Settings & export → Rebuild search index).

How it's built:

- `src/` is the Worker: routing, auth, edits, uploads, downloads, faces and sharing.
- `public/` is the app: plain ES modules, no framework and no build step.
- `public/js/lib/` holds pure helpers (photo format stripping, date parsing, file names, appearance fingerprints) shared by the browser, the Worker and the archive script.
- `public/sw.js` is the Service Worker. It does nothing but receive Android shares; it caches nothing, so the site behaves as before.
- `migrations/` holds the D1 schema.
- People → Map and Family view (`public/js/family-page.js`, SVG, which also exports the Pictures | Map | Family view switcher) draws layouts from `public/js/lib/tree.js` (pure and tested: the focus view, a tree's dots, the overview's trees, ties and pool); `public/js/family-edit.js` is the link editor.
- Family links (`src/family.js`, `public/js/lib/family.js`) are rows in `relations`: `parent` (a is a parent of b: birth, adopted, step or foster), `partner` (married, partner, former or widowed, with start and end) and `friend`, two people each, stored lower id first for partners and friends. A child has at most two parents of each kind, and nobody can be their own ancestor. Like every other change they go through the edit log and can be reverted one by one, or by import (`edits.batch`). `GET /api/family` gives all links plus each person's dates, sex and whether they're in the tree, cached like the people list. GEDCOM 5.5.1 and 7.0 are read, and 5.5.1 written (`toGedcom`), by `public/js/lib/gedcom.js` in the browser: INDI, FAM with HUSB/WIFE/CHIL, PEDI and Ancestry's `_FREL`/`_MREL`, DIV, `_MARNM`, ASSO, `_UID`/UID/RIN, date modifiers and phrases; UTF-8, UTF-16 and Windows-1252 (an ANSEL file gets a warning). Sources, notes, media and places are left out.
- `public/app.css` sizes everything in `rem`, so the root font size scales the whole interface: 16px on computers, and on touch screens up to about 1.2× by screen width (a phone with Display Zoom, already bigger, gets less). Use `rem` for new sizes (hairline borders and shadows can stay in px), and check changes at phone width (393 and 320 CSS px) as well as on a computer.

Edits are stored as an append-only log, which is what makes per-edit and per-browser undo possible. Full-text search uses SQLite FTS5.

Saving a photo's details (`public/js/saving.js`): changes in the details panel wait 10 seconds after the last keystroke or chip, counting down next to the field (the countdown waits while a dialog is open, then starts again from 10), then go to the server as one `POST /api/photos/:id/edit` per photo (`public/js/lib/pending.js` merges them; adding and then removing someone cancels out). They're sent at once on Enter, tapping the countdown, Done, closing or leaving the photo, rotate/delete, sign-out, and when the page is hidden or closed (`keepalive`). Until the server confirms, they're also kept in `localStorage` and sent again on the next visit. The edit's answer carries the photo's fields, history, questions, list row and rev, so the panel, the grid tile and the "need info" counts update without reloading the photo. Naming a face in the details (✓, ✕ or the dialog) names the face at once but leaves the photo's people to wait with the rest (`defer` on `/api/faces/name` and `/api/faces/reject` returns the people changes instead of making them), so naming several faces is one change to Who. Bulk edits, group naming, points, stars, albums and questions still save at once.

**Before deploying to a site with real users**, go through [docs/PRE-DEPLOY-CHECKLIST.md](docs/PRE-DEPLOY-CHECKLIST.md): data-loss and security checks, migration order and rollback.

## Licence

MIT, see [LICENSE](LICENSE). Bundled third-party code keeps its own licence:

- `public/vendor/face-api/`: [@vladmandic/face-api](https://github.com/vladmandic/face-api), MIT, which bundles TensorFlow.js (Apache-2.0).
- `public/vendor/client-zip.js`: [client-zip](https://github.com/Touffy/client-zip), MIT.
