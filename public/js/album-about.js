// The album's About story above its photos (#/?album=<id>): its text, with Edit; or "Write about this album"; and the other stories that mention the album.
import { api } from "./api.js";
import { h, clear, toast, icon } from "./ui.js";
import { renderMarkdown } from "./lib/markdown-dom.js";

const LONG = 500; // characters; a longer text is shown cut short, with "Read more"

/** Fills `box` (an empty element the gallery keeps above its photos) for this album. Nothing to show for a reader means nothing is drawn. */
export async function fillAlbumAbout(box, albumId) {
  let r;
  try { r = await api(`/api/albums/${albumId}/about`); } catch { return; }
  if (box.dataset.album !== String(albumId)) return; // the gallery moved on to another list meanwhile
  const { about, stories, can_write: canWrite } = r;
  const write = h("button.add-photos", { type: "button", onclick: async () => {
    write.disabled = true;
    try { const x = await api(`/api/albums/${albumId}/about`, { method: "POST", body: {} }); location.hash = `#/story/${x.id}/edit`; }
    catch (e) { write.disabled = false; toast(e.message, { error: true }); }
  } }, icon("edit"), "Write about this album");
  const text = about?.body.trim() ? renderMarkdown(about.body) : null;
  const long = about && about.body.length > LONG;
  clear(box,
    about ? h("section.album-about-story", { "aria-label": `About ${r.album.name}` },
      about.draft ? h("span.status-chip.attention", "Draft: only you see this") : null,
      text ? h("div.album-about-text" + (long ? ".clipped" : ""), text) : h("p.muted", "Nothing written yet."),
      h("p.album-about-acts",
        long || about.draft || !text ? h("a", { href: `#/story/${about.id}` }, long ? "Read more" : "Open the story") : null,
        canWrite ? h("a", { href: `#/story/${about.id}/edit` }, "Edit") : null))
      : canWrite ? h("p.album-about-start", write) : null,
    stories.length ? h("p.album-about-stories", h("span.lbl", "Stories that mention this album: "), stories.map((s, i) => [i ? ", " : "", h("a", { href: `#/story/${s.id}` }, s.title)])) : null);
  box.hidden = !box.childNodes.length;
}
