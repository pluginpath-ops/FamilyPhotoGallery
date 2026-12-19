// "How this site works": a plain-language overview of where photos and information go, for family members
// who want to know before (or after) they sign in. Keep it short, simple and true to what the code does.
import { state } from "./api.js";
import { h, dialog } from "./ui.js";
import { CHANGELOG } from "./changelog.js";
import { seenChange, markChangesSeen } from "./news.js";

export const SOURCE_CODE_URL = "https://github.com/pluginpath-ops/FamilyPhotoGallery";

const section = (title, ...items) => h("section.about-sec", h("h3", title), h("ul", items.filter(Boolean).map((t) => h("li", t))));

/** What's new: the two newest entries open, older ones folded away. Entries this browser hasn't seen are marked New. */
function whatsNew() {
  const seen = seenChange();
  const entry = (c) => h("div.change", h("div.change-head", h("strong", c.title), c.id > seen ? h("span.new-badge", "New") : null,
    h("small.muted", new Date(`${c.date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }))),
    h("ul", c.items.map((t) => h("li", t))));
  return h("section.about-sec.whats-new", h("h3", "What's new"),
    CHANGELOG.slice(0, 2).map(entry),
    CHANGELOG.length > 2 ? h("details", h("summary", "Earlier changes"), CHANGELOG.slice(2).map(entry)) : null);
}

export function aboutDialog() {
  const news = whatsNew();
  markChangesSeen();
  window.dispatchEvent(new CustomEvent("news-changed"));
  const admin = state.site?.admin || "the admin";
  const me = state.me || {};
  const isPublic = me.view_mode === "public";
  const cameraOn = (me.upload_exif || state.site?.upload_exif) === "use";
  return dialog("About this site", h("div.about",
    news,
    h("h3.about-title", "How this site works"),
    h("p.about-lead", "This is a private family website, not Google Photos, Facebook or iCloud. It's run by ", h("strong", admin),
      ", and no company looks through the photos or uses them for anything."),
    section("The short version",
      "No ads, no tracking, no analytics, and nothing loaded from other companies' websites.",
      "Nothing is sold or shared, and nothing is sent to any AI service.",
      "Faces are found by your own computer, not on a server somewhere."),
    section("Where the photos are kept",
      `The photos and what's known about them (names, dates, places, captions) are kept in ${admin}'s own account at Cloudflare, a large internet company that rents out the computers this site runs on.`,
      "The photo storage is private. Pictures can only be reached through this site, after it has checked who you are."),
    section("Who can see them",
      "People who have the family password.",
      "People someone has sent a view-only link to. Links can be turned off at any time.",
      isPublic ? `Right now ${admin} has also made the site open to anyone with its address (look only, no changes).` : null,
      `${admin} can see which browsers have signed in (the name you typed, the kind of browser, when it was last used) and who changed what.`,
      "If you put your own browsers together in My devices, they use one name and count as one person on the leaderboard. Only you (and the admin) can see which browsers those are.",
      "Stars and thumbs down show how many people gave one, not who.",
      "If you ask for a better copy of a photo or for its original to be kept, your name and note are shown with the request."),
    section("When a photo is uploaded",
      "Before the photo leaves the computer, the browser removes the hidden details cameras and phones add: GPS location, camera model, serial numbers and editing history.",
      cameraOn
        ? h("span", h("strong", "Except the date and place: "), "this site normally keeps when each photo was taken and where (its GPS position, and the town if it's known). They're copied into the photo's date and place first, so anyone who can see the photo can see them, and they're written into downloaded copies. Whoever uploads can choose to remove them instead, and anyone signed in can change or remove them later.")
        : "This site normally doesn't keep the camera's date or location at all. Whoever uploads can choose to keep them (as the photo's date and place) for their own uploads.",
      "A small preview and a short \"fingerprint\" of what the picture looks like (used to spot duplicates) are made on the computer and stored with the photo.",
      `The photo's file name is kept, and if it was exported from a raw file (by Lightroom, say), that raw file's name and editing-software id too, so ${admin} can go back to the raw file for a re-edit. Only ${admin} and whoever uploaded that file can see these, and they aren't written into downloads.`),
    section("Sharing from your phone",
      "On Android the site can be installed as an app, and on iPhone a Shortcut can be added, so it's in your phone's Share menu. Shared photos open on the Upload page and go through the same steps as any upload, on your phone.",
      "On Android, shared photos wait on your phone until they're uploaded. From an iPhone they're sent to the site first, as they are (with the camera's details still in them), and wait there, unseen by anyone, for up to a day until the Upload page takes them. Then that copy is deleted, and what's kept is stripped like any upload.",
      "The iPhone Shortcut uses a Share code instead of your password. It can only send photos to the Upload page, and it can be turned off on the Upload page at any time."),
    section("Faces",
      "Faces are found by your browser, on your computer, using a program that comes from this site. The photos aren't sent anywhere else for this.",
      "For each face the site keeps a small square picture and a list of numbers describing it, so that similar faces can be grouped together.",
      "A face only gets a name when someone in the family types it in."),
    section("Downloads",
      "When a photo is downloaded, its names, date, place and caption are written into the file, so they go along with it if it's shared outside this site."),
    section("What's recorded about visits",
      "One cookie, to keep you signed in. No tracking cookies.",
      "Like any website, the computers running it see your internet address and type of browser. Cloudflare keeps those records for a few days so problems can be fixed.",
      "If someone types a wrong password, the internet address is kept for a day to stop guessing."),
    section("Removing things",
      "Deleted photos go to a trash bin, and only the admin can delete them for good.",
      `To have a photo, a name or a face taken off, ask ${admin}.`),
    h("p.muted.about-foot", "The site's code is public, so anyone can check what it does: ",
      h("a", { href: SOURCE_CODE_URL, target: "_blank", rel: "noopener noreferrer" }, "FamilyPhotoGallery on GitHub"), ".")),
  [{ label: "Close", value: true, primary: true }]);
}
