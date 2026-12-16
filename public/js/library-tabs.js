// The Library switch: Albums | Stories. The Albums tab of the bottom bar is the Library; this says which half you are in.
import { h } from "./ui.js";

export function libraryTabs(active) {
  const tab = (key, href, label) => h("a", { href, "aria-current": active === key ? "page" : null }, label);
  return h("nav.seg.library-tabs", { "aria-label": "Library" }, tab("albums", "#/albums", "Albums"), tab("stories", "#/stories", "Stories"));
}
