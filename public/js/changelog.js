// What's new: shown at the top of the ⓘ dialog. Newest first; give each entry the next id. A browser that hasn't
// seen the newest id gets a dot on the ⓘ button. Keep it in plain words for the family, and free of anyone's name.
export const CHANGELOG = [
  {
    id: 75, date: "2026-12-25", title: "Blocking a browser",
    items: ["Blocking a browser is firmer, and admins can block the person's other browsers at the same time."],
  },
  {
    id: 74, date: "2026-12-25", title: "The family password can be changed in Admin",
    items: ["Admins can set a new family password under Admin → General."],
  },
  {
    id: 73, date: "2026-12-25", title: "When the family password changes",
    items: [
      "If the family password is changed, some browsers are asked for the new one. Yours keeps its name, edits and settings when you sign in again.",
      "Admins choose which: Admin → General, and Approve on Browsers & devices.",
    ],
  },
  {
    id: 72, date: "2026-12-25", title: "Album changes can be taken back",
    items: [
      "Making, renaming, filling and deleting an album is now kept in the history, like changes to a photo: a photo's History says which albums it went in and out of, and My edits has Undo.",
      "A deleted album can be brought back by an admin, with its photos in it.",
    ],
  },
  {
    id: 71, date: "2026-12-24", title: "Needs info, by what’s missing",
    items: [
      "Needs info now has All, Who, When, Where and Caption across the top, each with how many. Tap one to see just those, and the arrows stay within them.",
      "Where and Caption count every photo without one, so they can be more than All.",
      "The “Can you help?” box is one short question now, and shows only the first time.",
      "Checking the photos with no faces found together is now under Who.",
      "On a phone, the order of the photos is no longer cut off above them: it has a short name there, and Filters is its icon.",
    ],
  },
  {
    id: 70, date: "2026-12-23", title: "“No one to name” for several photos at once",
    items: [
      "Select photos and tap “No one” (on a phone, “No one to name” under More). Photos with a name, a name to confirm or a question about who are left as they are. It says first if it will mark faces “Not a face”, and you can Undo.",
      "Needs info now says how many photos have no faces found: check them together, tick the ones with nobody to name, and press Mark.",
    ],
  },
  {
    id: 69, date: "2026-12-23", title: "“No one to name”",
    items: [
      "A photo with nobody to name, such as scenery or only strangers, can now say so: tap “No one to name” under Who. It counts as the answer, so the photo stops asking who is in it.",
      "Marking the last face on a photo “Not a face” does the same by itself, with Undo. Photos where every face was already marked that way are marked too.",
      "Find those photos again under People, in the last circle, or by searching “no one”.",
    ],
  },
  {
    id: 68, date: "2026-12-22", title: "A question before many photos are overwritten",
    items: [
      "When you edit several photos at once and some already say something else for When, Where or Caption, it now asks first: compare each conflict, only fill the blank ones, replace them all, or cancel. Nothing changes until you choose, and comparing asks you to Use new or Keep existing, saving each answer as you give it.",
      "Use file dates asks the same question, in place of its old tick box. People and tags are only ever added, so they don't ask.",
    ],
  },
  {
    id: 67, date: "2026-12-22", title: "Share links, right on the page",
    items: [
      "The Share links page now has the box to make a link and the list of your links on it, with no extra step. Sharing from the menu or from a photo works as before.",
    ],
  },
  {
    id: 66, date: "2026-12-22", title: "News when you come back, and a search for albums",
    items: [
      "When someone asks for help with a photo, Needs info gets a dot for everyone else. Dots and new photos now show up when you come back to the page; you don't have to reload it.",
      "Albums has a search box of its own. When you search the photos, stories, albums and people that match now come first, above the photo count.",
      "Who lists everyone in the photo again, also those with a face below it.",
      "Taking several photos out of an album offers Undo, and Clear all in Select really clears the ticks.",
      "Editing several photos at once no longer applies when you press Enter: use Apply.",
      "If you asked to be let in, the button at the top says where your request stands. If you can only look at the photos, you can ask there to add names and dates too.",
    ],
  },
  {
    id: 65, date: "2026-12-22", title: "Pressing Enter does what you'd expect",
    items: [
      "Pressing Enter in a box like New album, Edit person or Filters now presses the main button (Create, Save, Show photos). It used to press Cancel, Delete or Clear all.",
      "If you forget something, such as a group's name, the box stays open and says what is missing. What you typed is kept.",
    ],
  },
  {
    id: 64, date: "2026-12-21", title: "Dots that take you there, and a circle for you",
    items: [
      "A yellow dot now takes you to what it is about, and goes away once you've seen it. When Photos has one, tapping it shows only the photos other people added since you last looked; All photos goes back to everything. Look on your phone and the dot goes on your joined computer too.",
      "More is now called Profile (Admin on an admin's browser), and it is a circle with your initial. Everything that was behind More is still there, and anything waiting for you comes first.",
      "If you're linked to a person in the family, Profile & Theme asks whether to show your face in the circle. Only you see it, and it stays your initial until you say yes.",
    ],
  },
  {
    id: 63, date: "2026-12-19", title: "Points, weekly streaks, bounty albums and Looks right",
    items: [
      "The Leaderboard now shows unified points with a This week / All time toggle, weekly streak badges (hit 100 pts a week for an escalating +20 / +40 / +60 bonus), and a new Stories category.",
      "Tap your initial in the top-right corner to see your weekly progress bar, streak, all-time points and a direct Leaderboard link, plus instant +pts popups when you edit, pin, name faces, publish stories or upload old photos.",
      "Confirm details added by someone else with the Looks right button (+1 pt, up to 50/day), and admins can mark any album as a 2× Bounty album or quietly mute points for a browser.",
    ],
  },
  {
    id: 62, date: "2026-12-18", title: "Maiden names, married names and nicknames",
    items: [
      "Edit person has a new box, Full name at birth, and a folded-away More names list: married name, nickname, another spelling, or a name that was legally changed. Add as many as you like, in your own words.",
      "A person's page shows a quiet line under their name, like “Born Susan B. Palmer · also Johnson (married), Dick”. The People cards show it too, and search and the name pickers show the other name you typed a match for. Searching for any of a person's names finds them.",
      "Birth names and married names are shown only to trusted browsers; everyone else sees the name the site shows today.",
    ],
  },
  {
    id: 61, date: "2026-12-17", title: "A person's page shows who they are",
    items: [
      "A person's About page now starts with their round picture, their name and nicknames, their dates, and links to their photos and to the family tree.",
      "Edit biodata opens the same box as Edit on the People page (name, dates, sex, family, picture), without leaving the page. The other button now says Edit About.",
      "Members see the dates of someone living; people with a view-only link still see them only for someone who has died.",
    ],
  },
  {
    id: 60, date: "2026-12-16", title: "Stories and biographies on view-only links",
    items: [
      "The admin can now choose, one by one, which stories and files people with a view-only link can read. Nothing is shown until you turn on Show on view-only links.",
      "Biographies have one switch for the whole site (Admin → General, off until you turn it on): when it is on, the biography of anyone who has died is shown on view-only links.",
      "A living person's biography also needs their own agreement: on their page, after choosing This is me under More → You, they can turn on Make my bio public.",
      "People with a view-only link never see who wrote a story, its history, drafts, or anything waiting for review.",
    ],
  },
  {
    id: 59, date: "2026-12-16", title: "Write about an album",
    items: [
      "Open an album and press Write about this album to tell its story: where you went, who was there. It shows above the album's photos, and you can edit it any time.",
      "It starts as a draft only you can see, like any story, until you publish it. Other stories that mention the album are listed under it.",
    ],
  },
  {
    id: 58, date: "2026-12-16", title: "Biographies",
    items: [
      "Every person can have a page about them: who they were, written in the same simple editor as stories. Open People and press About under a name, or press About next to a person in the gallery.",
      "Press Write about … to start. Add other people, photos and files to it, and it saves by itself. If someone else changes it at the same time, you're asked which version to keep.",
      "A person's page also lists the stories about them. Searching finds people whose page has the words you typed.",
      "Merging two people brings their pages together, with a heading for the merged name. Undoing the merge takes it apart again.",
    ],
  },
  {
    id: 57, date: "2026-12-16", title: "RAW files beside photos",
    items: [
      "A photo can keep its RAW file (from the camera) beside it. Drop the RAW files on Upload together with the photos: each one is matched to the photo with the same name (IMG_1234.CR2 goes with IMG_1234.JPG).",
      "Open a photo's details and use Attach RAW to add one by hand, Replace to swap it, or Remove. Download offers the RAW next to the other sizes.",
      "Photos that have a RAW are under Admin → Library → Files (See the photos that have a RAW file). The ZIP of a selection never includes RAW files, and the backup script has --skip-raw to leave them out.",
      "People who aren't signed in (view-only links) don't get RAW files unless the admin turns that on in Settings.",
    ],
  },
  {
    id: 56, date: "2026-12-16", title: "Files",
    items: [
      "A story can now have files attached: a scanned letter, a PDF, a document, a spreadsheet, or a RAW photo file. Open a story and press Attach a file.",
      "Anyone can download a file from the story. Only people who can upload can add them; a new browser's files wait for the admin's OK.",
      "Replace swaps in a newer version. The old file waits in a queue for the admin to delete, and Undo brings it back until then.",
      "Manage has a new Files list with everything that's been added and who added it. For the admin, Files is also its own page (Admin → Library), with the files waiting for your OK, and the Trash now holds deleted files as well as photos.",
    ],
  },
  {
    id: 55, date: "2026-12-16", title: "Stories in the gallery",
    items: [
      "A photo's details now list the stories it is in. Tap one to read it, × to take the photo out, or add the photo to a story.",
      "Select photos and press Story to add them to a story, or start a new story with them.",
      "Open a story's photos together from the story page, and searching also finds stories by their words.",
      "Every story now shows who wrote it, when it was first published and when it was last edited.",
    ],
  },
  {
    id: 54, date: "2026-12-16", title: "Stories",
    items: [
      "The Albums tab is now the Library, with Albums and Stories side by side. A story is a family anecdote: a headline, some text, and optional links to photos and people. It doesn't need any photos, and you can add them later.",
      "The text can have headings, bold, italic, lists and quotes. A preview shows beside it (or under a Preview button on a phone).",
      "New stories are drafts that only you see until you press Publish. Contributors and trusted browsers can write and edit stories; everyone else can read them.",
      "If two people edit the same story at once, the later save is held back with a choice, so nobody's words are overwritten by accident.",
      "Everything about a story is in the Edit log, so it can be undone, and a story from a browser that isn't trusted yet waits for the admin to accept it.",
    ],
  },
  {
    id: 53, date: "2026-12-16", title: "Contributors can merge people, and see their own edits",
    items: [
      "Trusted contributors (browsers that can upload and are trusted) can now merge two people who are really one, from People → Possible duplicates or Edit → Merge into…. Before, only the admin could.",
      "A merge is now one line in the admin's Edit log, and reverting that line takes the whole merge back: the person comes back with their photos, faces, family links, groups and alerts.",
      "Merging a person who was on photos now finishes properly. Before, it could stop after moving the photos and leave the old name behind with none.",
      "Manage has a new My edits page: what this browser changed today, with Undo for the last 10 minutes.",
    ],
  },
  {
    id: 52, date: "2026-12-16", title: "Family map: tapping tiny circles picks the right one",
    items: [
      "On the family map, tapping a very small circle (for example in “Not in a tree yet”) now picks that circle, not a neighbour. Every circle keeps a finger-sized tap area, and a tap goes to the nearest one.",
      "The highlight on the picked circle stays inside its own outline, so it no longer covers the circles next to it.",
    ],
  },
  {
    id: 51, date: "2026-12-14", title: "Alerts: who you follow is easier to follow",
    items: [
      "On the Alerts page, “Who you follow” now has three clearly separate parts: Add a person, Add a saved group, and Add a lineage. Each has its own Add button, and nothing is added until you press it.",
      "A lineage is a person plus which of their relatives to follow (Descendants, Whole family, Brothers and sisters or Ancestors), picked side by side. It follows them now and later, so children added to the family tree are included. When you are following the most allowed, the page says so instead of silently refusing.",
      "The switches under “What you'll hear about” no longer flicker or un-tick themselves when you click several quickly. They save in order, a small “Saving… / Saved” note shows, and a switch that couldn't be saved goes back with a message.",
    ],
  },
  {
    id: 50, date: "2026-12-14", title: "The “Saving…” note is easier to see",
    items: [
      "While you edit a photo's details, the note that says your changes are being saved (with Undo and Save now) is now bigger and coloured, and sits at the top of the details instead of the bottom. On a phone it takes two lines where “Details” is. After saving it turns green and says Saved, with Undo for a few seconds.",
    ],
  },
  {
    id: 49, date: "2026-12-13", title: "Admin: Library tools, and Site settings on its own",
    items: [
      "Admins: the long “Settings & export” page is now two tabs. Site settings holds the settings, with Sharing and Alerts folded inside it (the red number for people asking to be linked to a person now sits on Site settings and opens Alerts). Library tools gathers the jobs for the whole library: Duplicates, Trash, phone-size copies, re-checking faces, export and the search index, with a count on each folded line and jump links at the top.",
      "The red number for photos flagged for deletion is now on Library tools and opens Trash. Old Admin addresses for Duplicates, Trash, Sharing and Alerts no longer work: use the new tabs.",
    ],
  },
  {
    id: 48, date: "2026-12-13", title: "Re-check faces, and bring back faces set aside",
    items: [
      "A photo that was turned after its faces were found now says so in its details, with a “Re-check faces” button. The People page shows how many photos need it. It only runs when you tap it, and the first time takes about a minute while the face finder loads.",
      "Re-checking finds faces that were missed and refreshes how each face is matched, since a sideways photo gives a worse result. Names and faces you set aside stay exactly as they are.",
      "Admins: Settings & export has a tool to re-check every turned photo, a few at a time, with a count first. Stop it any time and start again later: it carries on with the photos still to do.",
      "Select photos and tap Faces to re-check many at once, including photos never checked for faces.",
      "“Set-aside faces…” on a photo, or Faces → Bring back set-aside faces on a selection, undoes “Not a face / ignore”.",
    ],
  },
  {
    id: 47, date: "2026-12-13", title: "Alerts: tidier badges and fewer pointless clears",
    items: [
      "Admins: when someone asks to be linked to a person, the red number on Admin (More on a phone) and the Alerts tab now count it, and tapping it takes you straight there.",
      "An email alert is now only cancelled when you open the gallery, People, Albums, Alerts or an Admin page. A tab left open in the background, or a quick look at Upload, no longer counts as a visit.",
    ],
  },
  {
    id: 46, date: "2026-12-13", title: "Opening a photo and the People map use much less data",
    items: [
      "Opening a photo now asks for that photo's details once, not three times, and only starts loading the pictures of the next and previous photos in the background.",
      "On the People map and the Family view, the little pictures now load only for the people on screen, and only once they are big enough to see, so a big family opens quickly without downloading hundreds of pictures first.",
    ],
  },
  {
    id: 45, date: "2026-12-13", title: "Find the photos you uploaded",
    items: [
      "The filters now have “Uploaded by” so you can see just the photos you added, including those you added from your other browsers or your phone if they're linked to this one.",
    ],
  },
  {
    id: 44, date: "2026-12-13", title: "Big galleries scroll smoothly",
    items: [
      "The gallery now only draws the photos near the screen instead of every photo in the archive, so it opens sooner, uses much less memory and stays smooth on a phone even with tens of thousands of photos.",
    ],
  },
  {
    id: 43, date: "2026-12-13", title: "Quicker filters and counts, and counts that are always right",
    items: [
      "Showing the photos of one person, tag, album, group, branch of the family or your stars no longer looks through every photo first, so it opens faster on a big archive, and the Family page counts its branches much sooner.",
      "The list of people, the search suggestions and the album counts are now brought up to date the moment a photo is tagged, changed, trashed or restored, instead of every few minutes, and are otherwise left alone, so the numbers next to names are never out of date.",
    ],
  },
  {
    id: 42, date: "2026-12-13", title: "The gallery opens faster",
    items: [
      "The photo list is now kept on your phone or computer, so opening the gallery no longer downloads every photo's details again. Only what changed since your last visit is fetched, which matters most as the archive grows.",
      "Signing out removes it, and it is never shared between people or devices.",
    ],
  },
  {
    id: 41, date: "2026-12-13", title: "Faster, safer face matching on big libraries",
    items: [
      "Learning from names now loads in small pages instead of one huge download, so it keeps working however many faces the library holds, and it sends about a third less.",
      "The quiet check that straightens face pictures after a photo is turned no longer looks through every face each time you visit; it only looks again after something has actually been turned.",
    ],
  },
  {
    id: 40, date: "2026-12-11", title: "Alerts: tags, people you follow, questions and requests",
    items: [
      "More things to choose from under Alerts (each off until you turn it on): when you're newly tagged in a photo, when someone you follow is tagged, answers to your questions and requests, and questions and requests on photos you uploaded, photos you're in, or any photo.",
      "Choose who you are (“This is me”) and who to follow: a person, a saved group, or a part of the family such as “Jill and descendants”. Children added to the family tree later are included.",
      "A tag only counts when it's been added or accepted, never a guess or a suggestion. These all arrive in the same single message as new photos, and you still get no more until you visit again or a week passes.",
      "If you have no confirmed email, you can ask an admin to link you to a person (Alerts, then Ask an admin to link me). Lines about several photos now open the gallery filtered to what they are about.",
      "For the admin: Preview the next run now shows who would hear each kind of line, and requests to be linked to a person wait at the top of Admin → Alerts.",
    ],
  },
  {
    id: 39, date: "2026-12-10", title: "Alerts: choose what to hear about",
    items: [
      "Once your email is confirmed, open Alerts (under your initial) and choose what you want: an email when new photos have been added. Everything is off until you turn it on, and Send me a test shows you what a message looks like.",
      "You get at most one message, and then no more until you visit the site again or a week passes. If you haven't visited after four messages, the fourth says it's the last one.",
      "Every message ends with links to change your choices, unsubscribe from all email, or delete your details, and your mail program's own Unsubscribe button works too.",
      "For the admin: Other admin news and Quick alerts (a browser given admin rights, wrong passwords, a new browser waiting for you, an access request). On Admin → Alerts there's a Preview of what the next hourly run would send, a Dry run switch, and the days between messages.",
    ],
  },
  {
    id: 38, date: "2026-12-10", title: "Alerts: add your email (optional)",
    items: [
      "If the admin has turned Alerts on, you can add an email address under your initial → Alerts. It's optional, and nothing is sent until you want it.",
      "We send one message with a link. Your address counts as confirmed only after you open the link and tap Confirm. If the message doesn't show up, look in your junk folder, and mark the sender “Not junk” so later ones arrive in your inbox.",
      "Your address is kept encrypted. Nobody can see it, not other family and not the admin, and you can delete it any time.",
      "A new phone or computer can join your other devices by adding the same address and using the link. If someone with a confirmed address uses the same name as you, you're counted as them on the leaderboard (you'll see a note if you pick a name that's already taken that way).",
      "Choosing what to be alerted about comes in a later update. For now nothing is sent except the confirmation link.",
      "The More page (the shield button) now says More instead of Admin and has tabs: You (change name, sign out), Alerts, My devices, Share links, and Admin. Everything from the menu under your initial is there. Admins find the same page under Admin → My settings.",
    ],
  },
  {
    id: 37, date: "2026-12-09", title: "Admin: email setup and a test message",
    items: [
      "For the admin: a new Alerts tab under Admin. It shows whether the site can send email, says in plain words what is wrong if it can't, and has a Send a test button for an address you own.",
      "Nothing is sent to anyone else, and nothing changes for the family yet. Email alerts will come in later steps, always off until each person turns them on.",
    ],
  },
  {
    id: 36, date: "2026-12-09", title: "My devices: one you, many browsers",
    items: [
      "If you use the site on a phone and a computer, you can now put them together. Open My devices (More on a phone, or your initial at the top), tap Make a code on one and type it on the other. Together they count as one person on the leaderboard and in “added since my last edit”.",
      "A group has one name. When a browser joins with a different name, you choose which name to use, or type a new one; renaming on any of them renames them all. What was done before keeps the name it had.",
      "They share nothing else: each browser keeps its own permissions. Anyone in the group can leave at any time.",
      "The menu under your initial is tidier: Share a view-only link (with a link symbol) comes first, then Change name and My devices, all centered, with a red Sign out beside Close at the bottom.",
      "The admin can also put browsers together from the Devices tab and picks the name when theirs differ (you will see that on My devices, with a Leave button).",
    ],
  },
  {
    id: 35, date: "2026-12-09", title: "One number for what needs the admin",
    items: [
      "For the admin, the number on the Admin button (More on a phone) now adds up everything waiting: people asking to be let in, photos flagged for deletion, and browsers waiting to be trusted. Tapping it opens the tab with the most urgent one first.",
      "Each of those tabs shows its own number too. Nobody else sees any of this.",
    ],
  },
  {
    id: 34, date: "2026-12-09", title: "Typing on a phone",
    items: [
      "With the keyboard up, the photo viewer and pop-up windows now fit in the space you can see, so the top of the details panel and the bottom of it can always be reached.",
      "On a small phone the photo steps aside while you type and comes back when the keyboard goes.",
    ],
  },
  {
    id: 33, date: "2026-12-09", title: "Smoother pinch zoom",
    items: [
      "On a phone, pinching the Map or Family view no longer jumps when you lift your fingers. The drawing stays under your fingers while you zoom, and lifting one finger carries on as a drag.",
      "You can't lose the drawing off the screen any more; Fit still brings it all back.",
    ],
  },
  {
    id: 32, date: "2026-12-09", title: "One scroll on the family pages",
    items: [
      "On a phone, the Map and Family view now fit the screen exactly. The page no longer scrolls on top of the panel under the drawing, so the group buttons at the bottom of Select mode are easy to reach.",
      "In Select mode, the count and the Show photos, Save group and Clear buttons stay in view while you scroll the rest of the panel.",
      "Turned on its side, a phone shows the panel beside the drawing.",
    ],
  },
  {
    id: 31, date: "2026-12-08", title: "Ask to be let in",
    items: [
      "If the admin turns it on, the sign-in page has a Request access button beside the password. Give your name and a short note (no email needed) and wait: this page lets you in as soon as the admin says yes.",
      "The admin chooses how much each person can do: only look at the photos, add names and info, or also upload. Until then you can't see anything private.",
      "Nothing changes on a site until the admin turns this on.",
    ],
  },
  {
    id: 30, date: "2026-12-08", title: "One edit panel on every screen",
    items: [
      "On a computer, and on a phone turned sideways, the edit panel now has the same order and buttons as on an upright phone: Albums, Rotate and Delete, Other sizes (Download, View Orig. and View HD, each with its file size), the Taken and Uploaded around then strips, History, and Requests last.",
      "The Download button at the top of the photo is gone; Download is under Other sizes. People who only have a view-only link get Other sizes too.",
    ],
  },
  {
    id: 29, date: "2026-12-08", title: "Photos of a whole branch of the family",
    items: [
      "On the Map and Family view, Select lets you tap people to build a group, then Show photos opens the gallery with any of them. Add someone's descendants, ancestors, brothers and sisters, or whole family in one tap, and see how many people and photos that is before you open it.",
      "Without Select, a person's panel now has links to photos of them and their descendants, ancestors, brothers and sisters or whole family. Partners are left out unless you tick Include partners.",
      "Save group keeps a selection under a name (People page and Filters). Branches are kept up to date: people added to the tree later are included.",
      "Your selection is still there when you come back from the gallery.",
    ],
  },
  {
    id: 28, date: "2026-12-08", title: "Order remembered, uploads kept apart",
    items: [
      "The gallery now opens in the order you last picked (Shuffle, Date, Upload, Location or People) on this phone or computer.",
      "Sorted by upload, each upload has its own heading with when it was added, who added it and how many photos, even when two were on the same day.",
      "On the Upload page, Keep or Clear photo data now stays as you set it for every batch, until you clear the list and start a new batch or reload the page.",
    ],
  },
  {
    id: 27, date: "2026-12-07", title: "Editing on a phone",
    items: [
      "A tall photo no longer pushes the edit panel off the bottom of the screen: you can scroll to the last field and button.",
      "In the photo view, Edit now sits beside When / Who / Where over the picture, and a new eye button (top right) hides everything but the picture. Download moved into the edit panel under Other sizes, with View Original and View HD.",
      "The Upload page is shorter.",
    ],
  },
  {
    id: 26, date: "2026-12-07", title: "The family tree",
    items: [
      "People has two new views beside Pictures. Map shows everyone's family at once: each family as a tree of dots (bigger dots, more photos), friends' families hanging off their friend, and everyone not placed yet, most photos first.",
      "Double-click anyone (or use Find someone) to see their family around them: parents and grandparents, brothers and sisters, partners and the children from each, and every generation below them.",
      "Edit family… (in Map and Family view, or Edit on a person) adds parents, partners, children and friends, including people with no photo yet. Every change can be undone.",
    ],
  },
  {
    id: 25, date: "2026-12-06", title: "A picture of your own for the site",
    items: [
      "The site can now have its own icon: on the phone's home screen, in the browser tab, and at the top of every page.",
      "Nothing changes until the admin adds one; the little sun and hills stay until then.",
    ],
  },
  {
    id: 24, date: "2026-12-06", title: "Share photos straight from your phone",
    items: [
      "On Android, install this site as an app (the steps are on the Upload page). It then appears when you tap Share in Google Photos or Gallery.",
      "On iPhone and iPad, add this site's Shortcut from the Upload page. Then it's \"Share to …\" when you tap Share in Photos.",
      "The photos open on the Upload page and are uploaded like any others: choose an album there if you like.",
    ],
  },
  {
    id: 23, date: "2026-12-06", title: "Uploading from a phone, 50 at a time",
    items: [
      "On a phone, pick up to 50 photos at a time. Pick more and it offers to upload the first 50 and tells you where to carry on, because a phone can run out of memory and close the page partway through.",
      "If that happens anyway, the Upload page says so next time, with how far it got. A photo the phone ran out of memory for says so too, with Retry.",
    ],
  },
  {
    id: 22, date: "2026-12-05", title: "More time before saving",
    items: [
      "Details now wait 10 seconds after your last change before saving, and the countdown waits while a box like \"Who is this?\" is open.",
      "Naming faces joins in: name everyone in a photo and they're added to Who together, in one change.",
    ],
  },
  {
    id: 21, date: "2026-12-05", title: "Opens faster",
    items: [
      "The page now starts with a single request, and shows the people, albums and counts it remembers from your last visit straight away, then checks whether anything changed. Coming back to the photos from another page checks again, quickly.",
      "Opening a photo is lighter too: the photos \"taken around then\" are found without looking through the whole archive.",
      "Signing out forgets what the browser kept.",
    ],
  },
  {
    id: 20, date: "2026-12-05", title: "Uploading from a phone's cloud gallery",
    items: [
      "Picking lots of photos from a phone's cloud gallery (Google Photos and the like) no longer stops after the first few: each photo is fetched from the phone as soon as it's picked, then uploaded in turn.",
      "If a phone still won't hand one over, it says so plainly (choose that one again), and the file's name stays visible.",
    ],
  },
  {
    id: 19, date: "2026-12-05", title: "Details save by themselves",
    items: [
      "Type a date, place or caption, or add or take off people and tags, and it saves a few seconds after you stop. \"Saving in 10\" counts down next to what you changed. Tap it to save straight away.",
      "Adding several people at once is one quick save instead of one for each, and what you changed shows under the photo at once.",
      "It also saves when you tap Done, close the photo or go to the next one. If you close the page or lose your connection first, it's kept on your device and saved the next time you visit.",
    ],
  },
  {
    id: 18, date: "2026-12-04", title: "Ask the family about a photo",
    items: [
      "Not sure when a photo was taken, who's in it or where? Tap Ask for help next to When, Who, Where, Caption or Tags in its details, and add a note if you like (\"Is this the lake house?\").",
      "Photos with questions come first in Needs info, each labelled with what's asked. Open one and the asked detail is shown and highlighted, ready to fill in.",
      "Filling it in answers the question. Whoever asked sees \"Your question was answered\" at the top of Photos, with a dot on Needs info, and can ask again if the answer isn't right.",
    ],
  },
  {
    id: 17, date: "2026-12-04", title: "Bigger on phones",
    items: [
      "Text, buttons and faces are larger on phones and tablets, so everything is easier to read and tap. On a computer nothing changes.",
      "On a phone, the photos are bigger too: two across (three if they're tall), instead of four or five.",
      "While selecting photos on a phone, the filters and the bars at the top and bottom step aside to make room.",
    ],
  },
  {
    id: 16, date: "2026-12-04", title: "Show where someone is, even without a face",
    items: [
      "When someone in a photo has no face found for them (the back of a head, a profile, someone tiny or blurry, a baby), tap the pin next to their name in the details, then tap where they are in the photo.",
      "On a computer, point at their name to see a small ring where they are. Nothing is drawn over the photo otherwise.",
      "Tap the pin again to move it or take it away.",
    ],
  },
  {
    id: 15, date: "2026-12-04", title: "Fix a misspelled name from anywhere",
    items: [
      "Spotted a name spelled wrong on a photo? Tap the face, then Edit (with their name) to fix it for every photo at once.",
      "When the photos are showing just one person, the Edit person button next to their name does the same.",
      "The old spelling is kept as an also-known-as, so searching for it still finds them. Remove it there if it was only a typo.",
    ],
  },
  {
    id: 14, date: "2026-12-04", title: "Faces, with more to go on",
    items: [
      "When naming a group of faces on the People page, tap Photo under a face to see the whole picture it came from (handy for blurry faces and children).",
      "Faces not yet confirmed have ✓ (yes, it's who's suggested) and ✕ (not a face) right on them in the details.",
      "No more boxes and names over the photo: on a computer, point at a face or a name in the details to see where that person is.",
    ],
  },
  {
    id: 13, date: "2026-12-04", title: "More ways to find and order photos",
    items: [
      "Search by when: type \"June\", \"summer\", \"Christmas\" (any year), \"August 1993\" or \"Christmas in the 80s\" and pick When, or press Enter. It's also in Filters → When taken.",
      "More orders: date or upload, oldest or newest first; by location, A to Z or Z to A; or the photos with the most people first. Tapping the arrows opens the menu too.",
      "In a photo's details: the photos taken just before and after it, next to the ones uploaded around then. Tap one to go through that time in order.",
    ],
  },
  {
    id: 12, date: "2026-12-04", title: "Dates from the files, and faces that turn",
    items: [
      "Whoever uploaded photos can fill in their When from the files' own dates: select them, Edit, then Use file dates… It shows the dates first, and only fills photos without a When unless you say so.",
      "Rotating a photo now turns the faces' pictures with it (ones already sideways are fixed as well).",
    ],
  },
  {
    id: 11, date: "2026-12-03", title: "Ask for a better copy, and rotate several at once",
    items: [
      "In a photo's details: Ask for… a better copy (if it's blurry, faded, crooked or cut off, it can be scanned or edited again), or for the slide or print itself to be found and kept. Add a note if it helps.",
      "Whoever uploads photos sees these on a Requests page, and can put a better copy in place of the old one: it stays the same photo, with everything already added to it.",
      "A face suggestion (\"Bob?\") has a ✓ to say yes in one tap.",
      "Whoever uploads photos can rotate several at once: select them, then Rotate.",
    ],
  },
  {
    id: 10, date: "2026-12-03", title: "Fewer duplicate people",
    items: [
      "Typing a name now also finds close spellings (\"Jonh\" finds John), so pick the person who's already there rather than adding them again.",
      "If someone does end up in twice (\"Bob\" and \"Bob Smith\"), the admin can now spot and merge them easily; their photos and faces come along, and either name still finds them.",
    ],
  },
  {
    id: 9, date: "2026-12-03", title: "Selecting lots at once, \"Not this person\" and choosing pictures",
    items: [
      "On a phone: press and hold a photo, then without lifting your finger slide across the others to select them all. Slide to the top or bottom edge to keep going.",
      "On a computer: click and drag from one photo to another, or click one and shift-click another, to select everything in between.",
      "\"Are these …?\" has a Not … button: those faces stop being suggested as that person (they stay unnamed, so someone can still say who they are).",
      "Choose each person's picture on the People page: Edit → Choose picture… shows all their named faces by decade. Or tap a named face on a photo → Use as their picture.",
    ],
  },
  {
    id: 8, date: "2026-12-03", title: "Shuffled, and photos uploaded together",
    items: [
      "Photos now start in a shuffled order, new each visit, so you see different ones each time. 🔀 shuffles again; By date, Newest uploads and Upload order are still in the menu. The decades at the top narrow the shuffle to one decade.",
      "In a photo's details: the photos uploaded just before and after it. Tap one to go through that upload in order.",
      "Uploads can go straight into an album (optional, on the Upload page), and in an album, Move sends selected photos to a different album.",
    ],
  },
  {
    id: 7, date: "2026-12-03", title: "Slides that look less faded",
    items: [
      "Not a change to the site, but to how the photos are made: slides captured from now on are being corrected for the fading and colour shift that comes with age, so they should look closer to how they did when new.",
    ],
  },
  {
    id: 6, date: "2026-12-03", title: "Stars, albums and what's new",
    items: [
      "★ Star your favourites (tap the star at the top of a photo). Stars are yours, but everyone sees how many a photo has.",
      "👎 Thumbs down for photos nobody needs, such as people only the grandparents knew. It only suggests; nothing is deleted.",
      "Albums: select photos, then Album, to collect them under a name. They have their own tab.",
      "People groups (on the People page), e.g. \"The cousins\", and \"any of\" filtering: photos with this person OR that one.",
      "This list, a dot here when it changes, and a dot on Photos when new photos have arrived since your last visit.",
    ],
  },
  {
    id: 5, date: "2026-12-03", title: "Smarter faces, filters and a leaderboard",
    items: [
      "Face suggestions learn from every name you confirm, and \"Are these…?\" has Select all and Select none.",
      "Filters: several people at once, with or without people, a place, and photos uploaded since your last edits.",
      "🏆 Leaderboard on the People and Needs info pages.",
    ],
  },
  {
    id: 4, date: "2026-12-03", title: "Faster on phones",
    items: [
      "Photos open from a smaller copy first, then sharpen when you zoom. On a computer, the HD button keeps them full size.",
      "Downloads offer Original, HD and SD, with their sizes.",
      "Rotating a photo is quick now.",
    ],
  },
  {
    id: 3, date: "2026-12-03", title: "Duplicates and uploads",
    items: [
      "The site spots the same photo even after it's been edited, cropped or scanned again, and anyone who can upload can sort those out.",
      "Faces are looked for as soon as each photo is uploaded.",
    ],
  },
  { id: 2, date: "2026-12-02", title: "First version", items: ["Browse, search, name faces, add dates, places and captions, and download with all of it written into the file."] },
];
export { LATEST_CHANGE, CHANGELOG_START } from "./lib/changelog-meta.js";
