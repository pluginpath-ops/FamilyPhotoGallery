// The Library switch: Albums | Stories. The Albums tab of the bottom bar is the Library; this says which half you are in.
// A view-only visitor sees the switch only when the admin has marked at least one story for them.
import { api, state } from "./api.js";
import { h } from "./ui.js";

let viewerStories = null; // how many stories this visitor can read, asked once
const hasStories = () => (viewerStories ||= api("/api/stories").then((r) => r.stories.length, () => 0));

export function libraryTabs(active) {
  const tab = (key, href, label) => h("a", { href, "aria-current": active === key ? "page" : null }, label);
  const nav = h("nav.seg.library-tabs", { "aria-label": "Library" }, tab("albums", "#/albums", "Albums"), tab("stories", "#/stories", "Stories"));
  if (state.me.viewer) { nav.hidden = true; hasStories().then((n) => { if (n) nav.hidden = false; }); }
  return nav;
}
