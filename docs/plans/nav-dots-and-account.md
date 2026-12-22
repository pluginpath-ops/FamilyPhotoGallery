# Plan: dots that take you there, and Profile instead of More

Status: **built, in the same pull request as this plan (#136), as one commit per step.** The lasting rules are in `docs/design.md`. Written 2026-12-21 against `main` at `d4d9ff6`. The names (Anna, Ben, Cora) are invented and the photos in the mockups are drawings.

**Mockups:** the pictures below, and a clickable version: open [`nav-dots-and-account/index.html`](nav-dots-and-account/index.html) from a checkout in a browser and tap the dots. They use the app's real stylesheet. They are throwaway: PR 4 deletes the folder, and the lasting rules go in `docs/design.md`.

## 1. Summary

- **A dot is a promise: tap it and you see what it was about. Seeing it clears it.** That one rule covers every dot.
- **Photos:** with a dot on, Photos opens only the new photos. Without one, it opens the whole library as today.
- **"New" means added by someone else since you last looked at the new photos**, on any of your devices. Not since your last visit, and not since your last edit (section 3 says why).
- **More becomes Profile**, or **Admin** on an admin's browser: a circle with your initial, last in the bar on computers and phones. The menu behind it stays, and starts with whatever the dot or number was about.
- **Your face is offered, never assumed.** When a device is linked to a person, the site asks whether to show that face in the circle. Until you say yes, it's your initial.
- Four PRs. Two small migrations (what each person has seen; the answer about the face).

## 2. What happens today

Reading the code turned up more than "the dots don't link":

| Mark | When it shows | Where a tap goes | What's wrong |
|---|---|---|---|
| **Photos** dot | A photo id above the one saved in this browser (`news.js`) | The whole library, shuffled | The new ones are one more tap away, on a chip. **The dot also gives up:** after 30 quiet minutes the next visit counts everything as seen, looked at or not |
| **Needs info** dot | Someone answered your question (`me.answered`) | The list of photos that need info | Not the answer. Only the chip on Photos goes there |
| **ⓘ** dot | A new What's new entry | A short "About this site" box with no What's new in it | **Only view-only visitors have the ⓘ button.** Members lost it when the top bar was tidied (`ea5e9c8`), so they're never told about a new entry |
| **Points** dot | Under this week's 100 points | n/a | **Never drawn.** The style is for `button.me`, which no longer exists; the class now goes on the More link |
| **Admin number** on More | Something waits for the admin | The More menu, then Admin tools | Works, but the menu doesn't say what is waiting |

Two more things to fix on the way:
- **Entry 63 of What's new never raised a dot.** `LATEST_CHANGE` in `lib/changelog-meta.js` is still 62, and no test compares it with the changelog.
- **The dot is hard to see on white:** `#f5a524` on white is 2.0:1, and shapes should reach 3:1. On a computer it also covers the last letter of "Photos".

"More" is a hamburger, which says "leftovers", not "me". The app had an initial in a circle until `ea5e9c8`; What's new entry 63 and `docs/design.md` still talk about "your initial".

![The nav today, and proposed](nav-dots-and-account/1-nav-today-and-proposed.png)

## 3. Decisions: the dots

### 3.1 What "since" means

| Option | Good | Bad |
|---|---|---|
| Since your last **visit** (today) | Simple | Opening the site for a minute to look something up marks everything as seen. You miss photos without knowing |
| Since your last **edit** | It's what you first described, and the list exists (`added=edit`) | Many people look and never edit: for them "new" would mean everything since they joined. It ignores today's edits on purpose, so the dot wouldn't clear after you looked |
| **Since you last looked at the new photos** (chosen) | Nothing is missed, and the dot has one clear end | Someone who never taps it keeps the dot. One tap ends it |

**Decided: since you last looked.** "Since your last edits" stays as it is, and is offered as a chip beside the new view, so it's one tap away.

- **Your own uploads aren't new to you**, from any of your devices. Today an upload also marks everyone else's waiting photos as seen; that stops.
- **The dot only shows if there is at least one photo to see.** The server counts them, leaving out deleted ones.
- A browser that has never been here starts with nothing new.

### 3.2 The new-photos view

- Address: `#/?newer=<id>&uploaded=others`. `newer` exists; `uploaded=others` is new, beside `uploaded=me`. The address keeps its starting point, so reload and Back show the same photos after the dot is gone.
- On top: **‹ All photos · 3 new since Tue, Dec 15**, then the chip **New since you last looked ✕**. Photos are grouped by upload, as that order does today.
- **Three ways out:** ‹ All photos, the chip's ✕, or Photos again (its dot is gone, so it's the whole library). The logo always goes to the whole library.
- Opening the app still lands on the whole library, with the "3 new" chip. Only a tap on the dot changes where you go.

![Anna taps the Photos dot on a phone](nav-dots-and-account/3-photos-dot-phone.png)

![The same on a computer](nav-dots-and-account/4-photos-dot-desktop.png)

### 3.3 When each dot clears

| Dot | Goes to | Clears when |
|---|---|---|
| Photos | The new photos | **The list has loaded.** Not on the tap: today a failed load still loses the dot. Photos added while you look stay new |
| Needs info | Your answered questions, with "‹ Needs info" to the usual list | You open each answered photo (as the server already does) |
| Circle: What's new | The menu → "What's new on this site" → the About page, What's new first | What's new is drawn |
| Circle: points | The menu, with the points card near the top | You open the menu; it stays clear until next week. It shows only if you have a streak to lose and are under this week's 100 points |
| Circle: admin number | The menu → one row per thing waiting, each going straight to its page | The thing is dealt with. Looking doesn't clear it: it's work, not news |
| ⓘ (view-only) | The About page, What's new first. With no dot, the short box as today | What's new is drawn |

![The Needs info dot](nav-dots-and-account/7-answers.png)

![The What's new dot](nav-dots-and-account/6-whats-new.png)

### 3.4 Several devices

"Seen" belongs to the **person**: devices joined in My devices share it, like stars and questions do.

- Look on the phone, and the laptop's dot is gone **the next time the laptop loads or refreshes its lists**. The app doesn't poll in the background, and this doesn't add it.
- A laptop still showing an old dot does no harm: the tap shows those photos again.
- "Seen" only moves forward. An old tab can't bring a dot back.
- **When a device joins a group, the group's "seen" wins.** If in doubt, show a photo twice rather than hide it. A device that leaves takes a copy.
- Devices that aren't joined each keep their own, as today. View-only visitors have no record on the server, so theirs stays in the browser.

### 3.5 Nothing to show

A dot can't lead to an empty page unless the photos were deleted in between. Then the page says so and offers the way on; it never jumps somewhere else by itself.

![Nothing new](nav-dots-and-account/5-nothing-new.png)

## 4. Decisions: the circle

### 4.1 Its name: Profile, or Admin

- **Profile** for everyone; **Admin** on a browser that is an admin. It goes by the browser, not the person: Anna's laptop can say Admin while her phone says Profile. It changes as soon as a browser becomes an admin.
- **Admin is the same menu with more in it, not a different place.** An admin who wants their profile taps Admin and finds everything Profile has, in the same order: name, points, **Your settings** (Profile & Theme, Alerts, My devices, Share links). What's added is the waiting block on top, and Admin tools in place of Admin sign-in.
- The page behind it (`#/more`) and its back link use the same word. Its first group, today called "You", becomes **Your settings**. Addresses don't change.

### 4.2 What is in the circle

| Who | In the circle |
|---|---|
| Linked to a person, and said yes to the face | That face: the picture chosen on the People page |
| Not linked; a request is waiting; not answered yet; said no; or the person has no face crop | The first letter of your name |
| No name yet | The person icon |
| View-only visitor | **No circle.** Three tabs, ⓘ and Sign in, as today: there is no account behind it |

- **Neutral grey, not the action colour**, like the initials on the People page. The action colour is for the ring when its page is open.
- **The admin's number sits on the circle's top right**, over the initial or the face, with a ring in the page colour so it reads on both. It shows the number up to 99, then "99+".
- **One mark at a time.** The number wins over the dot, because it's work. An admin with nothing waiting gets the dot like anyone else. The menu shows everything.

![The bottom bar, every state](nav-dots-and-account/2-circle-states.png)

### 4.3 Choosing your face

![Choosing your picture when you're linked](nav-dots-and-account/10-face-choice.png)

- **The question:** "Show your face on your circle?", with both circles drawn as they would look: **Use my face** and **Keep my initial**. Neither is preselected or coloured as the main button.
- **The default is the initial.** Not answering is the same as no. A face appears only after a yes, which is what "not automatic" has to mean.
- **When it's asked:**
  - You choose yourself ("This is me"): right there, in the same card.
  - An admin approves your request, or links your browser for you: the next time you open the menu, as its first row, until you answer. No dot for this. **The admin can't answer for you.**
  - People already linked today get the same row.
  - The person has no face crop yet: nothing is asked until there is one.
- **Changing your mind:** once answered, it becomes a switch in Profile & Theme → Who you are: **Show my face on my circle, Off [switch] On**.
- **Which answer applies where: one per sync group**, kept beside the link itself (`alert_prefs`). The link is already per group, so "who I am" and "show my face" can't disagree, and you're asked once instead of on each device. The cost is that you can't have a face on the phone and an initial on the laptop. A tablet the family shares shouldn't be joined to your group anyway, since it would share your name and points.
- **It's forgotten when the link changes.** "This isn't me", or a link to a different person, goes back to the initial and to not answered, so a wrong link never shows a stranger's face. Merging two entries for the same person keeps the answer. A device that leaves the group loses the link, and so the face.
- **Where the picture comes from:** the browser takes it from the people list it already holds. No new image, no extra request. If it fails to load, the initial shows.
- **Privacy:** the link and the answer are private to you. Your face appears only on your own devices. As today, admins see on Browsers & devices who is linked to whom; they don't see the answer.

### 4.4 The menu

The same menu on both bars, with three changes:
1. **What is waiting comes first**, in the attention tint, only when there is something. The admin sees "1 browser to trust" and "1 person asking to be let in", not one number to work out.
2. The bigger circle, and under your name the person you're linked to and how many devices you have. Not linked: **Which person are you?**, which opens Who you are (Profile & Theme).
3. The groups are **Your settings** and **Site** (Manage library, Admin tools or Admin sign-in, About).

Browsers & devices (the admin's page) and My devices keep their places and names.

![The menu: Profile, and Admin](nav-dots-and-account/8-menu.png)

![View-only visitors](nav-dots-and-account/9-view-only.png)

### 4.5 Accessibility

- **Said, not only shown.** Photos reads "Photos, 3 new"; the circle reads "Profile, Anna, something new" or "Admin, Anna, 2 waiting for you". The face has an empty `alt`, since the button already has a name.
- **The circle is a button** (`aria-haspopup="dialog"`). Today it's a link that opens a menu instead of its address.
- The face question is a labelled group of two buttons; the setting is the app's usual switch.
- After What's new or the new photos open from a dot, focus moves to the heading.
- **Contrast:** the dot keeps its amber and gains an edge in `--attention-line` (3.4:1 on white). A ring in the page colour separates it from a face. The initial is 13.6:1 on its circle in light, 11.7:1 in dark.
- **Dots sit on the icon**, never on the word.
- The tap area is the whole tab, at least 44 px. The app's one focus ring applies.

## 5. How it behaves, in short scenes

1. **New photos.** Anna last looked on Tuesday. Ben adds two photos on Thursday, Cora one on Sunday. On Monday Photos has a dot. She taps it and sees those three, under "3 new since Tue, Dec 15". The dot clears when they appear. She taps Photos again: the whole library.
2. **Just passing.** Anna opens the site on Wednesday to find one recipe card, then leaves. On Friday the dot is still there, and still means everything since Tuesday. *(Today it would be gone.)*
3. **Two devices.** Anna looks at the three photos on her phone. She opens the laptop that evening: no dot. Had the laptop been open all day, the dot would stay until it next loads; tapping it shows the same three photos.
4. **Her own upload.** Three of Ben's photos are waiting. Anna uploads 40 scans. The dot still means Ben's three.
5. **More arrive while she looks.** Anna is looking at the three when Ben adds a fourth. The dot comes back the next time the page checks, and means only the fourth.
6. **No signal.** She taps the dot on a train and the list fails to load. The error shows and the dot stays.
7. **Deleted in between.** The only new photos are two of Ben's, and he deletes them a minute before Anna taps. She sees "You're all caught up" and **See all photos**. The dot clears.
8. **An answer.** Anna asked "Who is this?" and Cora answered. Needs info has a dot. She taps it and sees that one photo, not the 38 that need info. She opens it, reads the answer, and the dot clears. "‹ Needs info" goes to the 38.
9. **What's new.** A new version is out, and the circle has a dot. Anna taps it; the first row is "What's new on this site". She taps that, sees the entry marked New, and the dot clears on all her devices.
10. **A streak to keep.** It's Monday, and Anna has a 3-week streak and 35 points. The circle has a dot. She opens the menu, sees "65 to keep streak", and the dot is gone until next Monday. Ben, who doesn't play, never gets this dot.
11. **The admin.** Greta's laptop is an admin, so her circle is called Admin. Two things wait, and it shows 2. The menu starts with "1 browser to trust" and "1 person asking to be let in". Trusting the browser makes it 1; only looking leaves it at 2.
12. **An admin's own things.** Greta wants the dark theme. She taps Admin, then Profile & Theme, in the same place as on her phone, where the circle is called Profile. Her phone never shows the number.
13. **Choosing a face.** Anna has a confirmed email. In Profile & Theme she picks Anna Example and taps "This is me". The card asks "Show your face on your circle?" and shows both. She taps Use my face, and the circle changes at once. Her laptop shows it the next time it loads.
14. **Approved later.** Ben has no confirmed email, so he asks an admin. His circle shows B while he waits, and still shows B once he's approved. When he next opens the menu, the first row says "You're linked to Ben Example. Choose your picture". He taps Keep my initial. The row is gone for good, on both his devices.
15. **Changing her mind.** Anna turns off "Show my face on my circle". The circle shows A. She's still linked, so her alerts don't change.
16. **The wrong person.** The admin links Cora's tablet to the wrong Cora. Her circle still shows C, because she hasn't said yes to anything. She taps "This isn't me", and the row goes away.
17. **View-only.** Dora opens a shared link a second time. Photos has a dot for the five photos added since; tapping shows them, without who added them. She has no circle.

## 6. How it's built

**Migration `0052_seen_marks.sql`**, in PR 2 (additive, so older code ignores it; take the next free number when it merges):

```sql
-- What a person has already seen, so a dot clears on all their devices. who: 'g:<sync_id>' or 'd:<device_id>', as in stars.
CREATE TABLE seen_marks (
  who         TEXT PRIMARY KEY,
  photo_id    INTEGER,   -- newest photo id when they last looked at the new photos
  photo_at    TEXT,      -- when that was ("since Tue, Dec 15")
  change_id   INTEGER,   -- newest What's new entry seen
  points_week TEXT       -- the week (its Monday) whose points dot they've seen
);
```

**Migration `0053_show_face.sql`**, in PR 3 (additive):

```sql
-- "Show my face on my circle": NULL = not answered (ask), 0 = no, 1 = yes. Goes with me_person_id: a different person, or none, sets it back to NULL.
ALTER TABLE alert_prefs ADD COLUMN show_face INTEGER;
```

- **`POST /api/me/face`** `{ on }`: members only; refused if the group isn't linked to a person. `GET /api/me/person` gains `show_face`.
- **Four places write the link** and must all follow the reset rule: `putMe`, `decideLink`, `linkDevicePerson` and the merge in `moveAlertPerson` (which keeps the answer). One shared helper for the first three.
- **Boot** gains `me.seen`, `me.fresh` (new photos by others, counted up to 1,000 and shown as "999+") and, in PR 3, `me.person_id` and `me.show_face`: small queries in the batch it already sends. The count reads only the photos after your mark, by primary key.
- **`POST /api/seen`** `{ photo_id?, change_id?, points_week? }`: members only; keeps the larger value; refuses a photo id above the newest. It's written only when something is seen, not on each visit.
- **The new list says how far it goes.** The page marks as seen the newest photo id the answer covers, so one that arrives in between isn't lost.
- **Joining and leaving** (`src/sync.js`): the group's row wins on join and is copied on leave. This is not the "move everything" that stars use, so it needs its own statement and tests.
- **Moving over:** the first time a browser finds no row, it sends the mark it has kept locally. Nobody's dot restarts from zero.
- **One pure module, `public/js/lib/marks.js`:** given `me` and the counts, it returns each mark's state, address and spoken label, the circle's name, and what is in the circle. The bars, the menu and the tests all use it, so a dot can't point one way and be described another.
- `shellOf` (`lib/listcache.js`) must include the person and the answer, or a page drawn from the saved copy keeps the old circle.
- Email alerts keep their own idea of a visit (`device_visits`). Nothing there changes. Later, the "3 new photos" line in an email could open this view instead of the home page.

## 7. Work, in PRs

| PR | What | Size | Needs |
|---|---|---|---|
| **1. Repairs** | `LATEST_CHANGE` to 63, with a test that it matches the changelog. Dot edge, position and spoken label. Needs info's dot goes to the answers, with "‹ Needs info". ⓘ's dot goes to What's new | S | – |
| **2. New photos** | Migration, `/api/seen`, boot fields, `uploaded=others`, joining and leaving, `lib/marks.js`, the new view and its empty state, clear after load | M | 1 |
| **3. Profile** | The circle on both bars, named Profile or Admin; the menu's new first block; What's new and points dots; "Which person are you?"; migration, the face question, its switch and the reset rule | M–L | 2 |
| **4. Tidy up** | `docs/design.md` rules, README, What's new entry, delete the mockups folder | S | 3 |

PR 1 stands on its own. PR 3 can be split if it grows: the circle with initials first, then the face question. Until PR 3, members still have no What's new dot.

**Rules to add to `docs/design.md` (PR 4):** a dot goes to what it's about and clears when that has been seen; a number is work and clears when it's done; one mark per button, on the icon, with a spoken label; Profile (Admin for an admin) is the place for everything personal, and "More navigation" is rewritten to match; a person's face is shown as theirs only after they say yes.

## 8. Tests

**Automatic** (`npm test`)
- `marks.test.mjs`: every row of the tables in 3.3 and 4.2, including Profile or Admin by browser, number-over-dot, muted points and "999+".
- `seen.test.mjs`: marks only move forward; an id above the newest is refused; view-only gets a 403; own and joined devices' uploads don't count; deleted photos don't count; joining and leaving keep the right mark; first-time move from the browser.
- `listfilters.test.mjs`: `uploaded=others`, including photos with no known uploader (they count as others').
- `boot.test.mjs`: the new fields, and that view-only visitors don't get them. `roles.test.mjs`: a row for `/api/seen`.
- `show-face.test.mjs`: not answered after each of the three ways of linking, and shown as the initial; yes and no are kept for the whole group; a different person or no person resets it; linking the same person again and merging people keep it; an admin's request can't set it for someone else; refused when not linked and for view-only; a device that leaves gets the initial; no face crop means no question.
- `more-tabs.test.mjs`: new names, same addresses. A new check that `LATEST_CHANGE` equals the newest entry.

**By hand, on the test site**
- Scenes 1 to 17, with a phone and a laptop joined as one person.
- 312 px, 375 px and desktop; light and dark; a site with its own attention colour.
- 900 to 1,000 px wide with all six tabs: the circle must not push the search box away.
- VoiceOver and keyboard only: each mark is announced, and focus lands on the heading.
- Slow and failed loads (scene 6).

**Risks.** Photos now has two destinations. The dot, the "3 new since…" line and three ways out are there to make that plain, but watch whether anyone thinks the library has shrunk. If so, the fallback is small: Photos always opens the library, and only the chip goes to the new ones.

## 9. The owner's answers (2026-12-21)

1. **Photos dot:** new since you last looked at the new photos. "Since your last edits" stays one tap away.
2. **Points dot:** only for people with a streak to lose, and it clears when they open the menu.
3. **Name:** Profile, and Admin for an admin (4.1).
4. **Face:** not automatic. It's offered when a device is linked to a person, and can be changed later in Profile & Theme (4.3).

**No open questions.** Two choices made here follow from those answers and are easy to change before PR 3: the answer counts for all your joined devices, and not answering means the initial.
