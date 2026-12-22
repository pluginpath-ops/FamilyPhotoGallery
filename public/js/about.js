// "How this site works": a plain-language overview of where photos and information go, for family members
// who want to know before (or after) they sign in. Keep it short, simple and true to what the code does.
import { state } from "./api.js";
import { h, clear, dialog, icon } from "./ui.js";
import { CHANGELOG } from "./changelog.js";
import { seenChange, hasNewChange, markChangesSeen } from "./news.js";

export const SOURCE_CODE_URL = "https://github.com/pluginpath-ops/FamilyPhotoGallery";

const section = (title, ...items) => h("section.about-sec", h("h3", title), h("ul", items.filter(Boolean).map((t) => h("li", t))));

/** What's new: the two newest entries open, older ones folded away. Entries this device hasn't seen are marked New. */
function whatsNew() {
  const seen = seenChange();
  const entry = (c) => h("div.change", h("div.change-head", h("strong", c.title), c.id > seen ? h("span.new-badge", "New") : null,
    h("small.muted", new Date(`${c.date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }))),
    h("ul", c.items.map((t) => h("li", t))));
  return h("section.about-sec.whats-new", h("h3", { tabindex: "-1" }, "What's new"),
    CHANGELOG.slice(0, 2).map(entry),
    CHANGELOG.length > 2 ? h("details", h("summary", "Earlier changes"), CHANGELOG.slice(2).map(entry)) : null);
}

/** Short summary modal, linking to the full #/about page (guide + changelog). */
export async function aboutDialog() {
  const admin = state.site?.admin || "the admin";
  let dlgRef = null;
  const r = await dialog("About this site", h("div.about",
    h("p.about-lead", "A private family photo archive run by ", h("strong", admin), ". Not Google Photos, Facebook, or iCloud."),
    section("The short version",
      "No ads, no tracking, no analytics, and nothing sent to any AI service.",
      "Photos are private — only people with the family password or a view-only link can see them.",
      "Faces are found on your own device and only named when someone in the family types a name."),
    h("p.about-foot", h("button.link", { type: "button", onclick: () => dlgRef?.close("full") }, "Read the full guide & What's new →"))),
  [{ label: "Close", value: false }], { onOpen: (d) => { dlgRef = d; } });
  if (r === "full") location.hash = "#/about";
}

/** Full About page (#/about): privacy details, how uploads/faces work, and the What's new changelog. */
export function renderAboutSitePage(root) {
  const isNew = hasNewChange(); // came for the dot: What's new is first, and read out first
  const news = whatsNew();
  const admin = state.site?.admin || "the admin";
  const me = state.me || {};
  const isPublic = me.view_mode === "public";
  const cameraOn = (me.upload_exif || state.site?.upload_exif) === "use";
  clear(root, h("div.page.about",
    h("div.page-head", h("a.back", { href: "#/" }, icon("left"), "Back to photos"), h("h1", "About this site")),
    isNew ? news : null,
    h("p.about-lead", "This is a private family website, not Google Photos, Facebook or iCloud. It's run by ", h("strong", admin),
      ", and no company looks through the photos or uses them for anything."),
    section("The short version",
      "No ads, no tracking, no analytics, and nothing loaded from other companies' websites.",
      "Nothing is sold or shared, and nothing is sent to any AI service.",
      "Faces are found by your own device, not on a server somewhere."),
    section("Where the photos are kept",
      `The photos and what's known about them (names, dates, places, captions) are kept in ${admin}'s own account at Cloudflare.`,
      "The photo storage is private. Pictures can only be reached through this site, after it has checked who you are."),
    section("Who can see them",
      "People who have the family password.",
      "People someone has sent a view-only link to. Links can be turned off at any time.",
      isPublic ? "Right now an admin has also made the site open to anyone with its address (look only, no changes)." : null,
      "Admins can see which devices have signed in (the name you typed, the kind of device, when it was last used) and who changed what.",
      "If you ask to be let in, to do more than look, or to be linked to a person (“This is me”), admins also see roughly where you asked from (the town) and your internet provider, to check it's you. Those two are deleted once they answer, or after 30 days.",
      "If you put your own devices together in My devices, they use one name and count as one person on the leaderboard.",
      "Stars and Not needed show how many people gave one, not who."),
    section("When a photo is uploaded",
      "Before the photo leaves your device, hidden camera details (GPS, camera model, serial numbers, editing history) are removed.",
      cameraOn
        ? h("span", h("strong", "Except the date and place: "), "this site normally keeps when each photo was taken and where. Anyone signed in can change or remove them later.")
        : "This site normally doesn't keep the camera's date or location unless you choose to keep them when uploading.",
      "A small preview and a short fingerprint (used to spot duplicates) are made on your device and stored with the photo."),
    section("Changing many photos at once",
      "Select photos, then Edit, to give them all the same date, place or caption, or to add people and tags.",
      "If some already say something else, you are asked first: compare each conflict, only fill the blank ones, replace them all, or cancel. Comparing shows the existing and the new value, to Use new or Keep existing. It saves each answer as you give it, so you can stop part-way; the photos you haven’t answered stay selected.",
      "Each change shows in the photo's history."),
    section("Faces",
      "Faces are found on your own device. Photos aren't sent anywhere else for this.",
      "A face only gets a name when someone in the family types it in."),
    section("Downloads",
      "When a photo is downloaded, its names, date, place and caption are written into the file, so they go along with it if it's shared outside this site."),
    section("Removing things",
      "Deleted photos go to a trash bin, and only the admin can delete them for good.",
      "To have a photo, a name or a face taken off, ask an admin."),
    isNew ? null : news,
    h("p.muted.about-foot", "The site's code is public: ",
      h("a", { href: SOURCE_CODE_URL, target: "_blank", rel: "noopener noreferrer" }, "FamilyPhotoGallery on GitHub"), ".")));
  if (isNew) news.querySelector("h3").focus({ preventScroll: true });
  markChangesSeen(); // it is on the screen now
}
