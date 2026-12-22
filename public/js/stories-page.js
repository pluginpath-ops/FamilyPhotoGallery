// Stories: the list (Library → Stories), a story's page, and the editor.
// A story is its own item: one headline, a body in the markdown subset (lib/markdown.js), and links to photos and people.
// It can have no links at all; they can be added any time. docs/plans/attachments-stories-bios.md.
import { api, state, thumbUrl, matchPeople, nameHint } from "./api.js";
import { h, clear, toast, dialog, confirmDialog, chipInput, icon } from "./ui.js";
import { libraryTabs } from "./library-tabs.js";
import { renderMarkdown } from "./lib/markdown-dom.js";
import { MAX_LEN } from "./lib/markdown.js";
import { wrapText, prefixText, linkText } from "./lib/mdedit.js";
import { filesSection } from "./files.js";
import { viewersToggle } from "./viewers-toggle.js";
import { POINTS } from "./lib/scoring.js";
import { awardPoints } from "./provisional.js";

const SAVE_DELAY = 10000; // ms after the last change, as for photo details
// A stored UTC time ("2026-12-16 09:30:00") as a short date in the reader's language.
export const when = (iso) => {
  const d = iso ? new Date(String(iso).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? "" : "Z")) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
};
/** "by Ann · first published 3 Jan 2026 · last edited 9 Mar 2026 by Joe": who wrote it and when, for a story's page and editor. */
const byline = (s) => [s.author ? `by ${s.author}` : null, s.published ? `first published ${when(s.published)}` : "not published yet",
  s.updated ? `last edited ${when(s.updated)}${s.edited_by && s.edited_by !== s.author ? ` by ${s.edited_by}` : ""}` : null].filter(Boolean).join(" · ");
const storyHref = (id) => `#/story/${id}`;

// ---------- the list ----------
export async function renderStoriesPage(root) {
  const list = h("div.story-list", h("p.muted", "Loading…"));
  const search = h("input", { type: "search", placeholder: "Search stories", "aria-label": "Search stories", autocomplete: "off" });
  const newBtn = h("a.button.primary", { href: "#/story/new", hidden: true }, icon("edit"), "Write a story");
  clear(root, h("div.page.wide", h("div.page-head", h("h1", "Library"), newBtn), libraryTabs("stories"), h("label.field.story-search", h("span.sr-only", "Search stories"), search), list));
  let timer = 0, seq = 0;
  const load = async () => {
    const mine = ++seq;
    try {
      const r = await api(`/api/stories${search.value.trim() ? `?q=${encodeURIComponent(search.value.trim())}` : ""}`);
      if (mine !== seq || !root.isConnected) return;
      newBtn.hidden = !r.can_write;
      clear(list, r.stories.length ? h("ul.rows", r.stories.map((s) => h("li.story-row",
        h("a", { href: storyHref(s.id) },
          h("span.story-thumb", s.cover ? h("img", { src: thumbUrl(s.cover), alt: "", loading: "lazy" }) : icon("edit")),
          h("span.story-main", h("strong", s.title),
            h("small.muted", [s.when, s.author, `${s.photos} photo${s.photos === 1 ? "" : "s"}`, s.published ? `published ${when(s.published)}` : null].filter((x) => x !== null && x !== "" && x !== undefined).join(" · ")),
            s.snippet ? h("span.story-snippet", s.snippet) : null),
          s.draft ? h("span.status-chip.attention", "Draft") : null,
          s.flagged ? h("span.status-chip.attention", "Delete waiting for the admin") : s.provisional ? h("span.status-chip.attention", "Waiting for review") : null))))
        : h("p.muted", search.value.trim() ? "No stories match." : r.can_write ? "No stories yet. Write the first one: an anecdote the family should keep." : "No stories yet."));
    } catch (e) { if (mine === seq) clear(list, h("p.muted", e.message)); }
  };
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  load();
}

// ---------- adding photos to a story from the gallery ----------
const MAX_PHOTOS_AT_ONCE = 200; // the server's limit on links in one save
/**
 * Choose a story for these photos, or start a new one with them, from a selection or a photo's details. Adds them to the
 * chosen story; for a new one it opens the editor with the photos waiting. Resolves { id, title, made } or null. `quiet`: no toast,
 * the caller says it (the save pill, with Undo).
 */
export async function addToStoryDialog(ids, { quiet = false } = {}) {
  if (ids.length > MAX_PHOTOS_AT_ONCE) { toast(`A story takes up to ${MAX_PHOTOS_AT_ONCE} photos at a time. Choose fewer.`, { error: true }); return null; }
  const q = h("input", { type: "search", placeholder: "Search stories", "aria-label": "Search stories", autocomplete: "off" });
  const list = h("div.album-pick.story-pick", h("p.muted", "Loading…"));
  let picked = null, dlg = null, timer = 0, seq = 0;
  const load = async () => {
    const mine = ++seq;
    try {
      const r = await api(`/api/stories${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ""}`);
      if (mine !== seq) return;
      clear(list, r.stories.length ? r.stories.slice(0, 30).map((s) => h("button", { type: "button", onclick: () => { picked = s; dlg.close(""); } },
        s.cover ? h("img", { src: thumbUrl(s.cover), alt: "" }) : h("span.ph", icon("edit")), h("span", s.title), h("small", s.draft ? "Draft" : s.when || ""))) : h("p.muted", q.value.trim() ? "No stories match." : "No stories yet. Start the first one:"));
    } catch (e) { if (mine === seq) clear(list, h("p.muted", e.message)); }
  };
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  const r = await dialog(`Add ${ids.length === 1 ? "this photo" : `${ids.length} photos`} to a story`, h("div.album-dialog", h("label.field", h("span.lbl", "Find a story"), q), list),
    [{ label: "Cancel", value: false }, { label: "New story with these", value: "new", primary: true }], { onOpen: (d) => { dlg = d; load(); } });
  if (picked) {
    try {
      await api(`/api/stories/${picked.id}`, { method: "POST", body: { add: ids.map((id) => ({ kind: "photo", id })) } });
      if (!quiet) toast(`Added to ${picked.title}`);
      return { id: picked.id, title: picked.title, made: false };
    } catch (e) { toast(e.message, { error: true }); return null; }
  }
  if (r !== "new") return null;
  location.hash = `#/story/new?photos=${ids.join(",")}`;
  return { id: null, title: null, made: true };
}

// ---------- a story ----------
export async function renderStoryPage(root, id) {
  clear(root, h("div.page", h("p.muted", "Loading…")));
  let r;
  try { r = await api(`/api/stories/${id}`); } catch (e) {
    clear(root, h("div.page", h("h1", "Story not found"), h("p.error", e.message), h("a.back", { href: "#/stories" }, icon("left"), "Stories"))); return;
  }
  const s = r.story, l = r.links;
  const filesBox = h("div"); // the story's files, drawn after the page (they come from their own list)
  filesSection({ kind: "story", id }, { canWrite: r.can_write }).then((el) => filesBox.replaceWith(el), () => {});
  const publish = async () => {
    try {
      const willPub = s.draft && s.mine && !s.published; // only the first publish scores
      await api(`/api/stories/${id}`, { method: "POST", body: { draft: false } });
      if (willPub) awardPoints(POINTS.story);
      toast("Published");
      renderStoryPage(root, id);
    } catch (e) { toast(e.message, { error: true }); }
  };
  const remove = async () => {
    if (!(await confirmDialog("Delete this story?", "It leaves the Library. The admin can bring it back from the Edit log.", "Delete", true))) return;
    try { const res = await api(`/api/stories/${id}`, { method: "POST", body: { delete: true } }); toast(state.me.status === "trusted" || state.me.is_admin ? "Deleted" : "Marked for deletion: the admin decides", { ms: 5000 }); void res; location.hash = "#/stories"; }
    catch (e) { toast(e.message, { error: true }); }
  };
  const pills = [s.draft ? h("span.status-chip.attention", "Draft: only you can see it") : null,
    Object.keys(s.provisional).length ? h("span.status-chip.attention", "Waiting for the admin to review") : null,
    s.flagged ? h("span.status-chip.attention", `Deletion waiting for the admin (asked by ${s.flagged})`) : null];
  clear(root, h("div.page.story-page",
    h("div.page-head", h("a.back", { href: "#/stories" }, icon("left"), "Stories"),
      h("div.head-acts",
        h("a.button", { href: `#/story/${id}/print` }, icon("print"), "Print"),
        r.can_write ? h("button.del-btn", { type: "button", onclick: remove }, "Delete story") : null,
        r.can_write ? h("a.button", { href: `#/story/${id}/edit` }, icon("edit"), "Edit") : null)),
    h("h1", s.title),
    h("p.muted.story-meta", s.when ? `${s.when} · ` : "", byline(s)),
    h("div.story-pills", pills),
    s.draft && r.can_write ? h("p", h("button", { type: "button", onclick: publish }, "Publish for the family")) : null,
    // Only the admin, and only once the story is published: what people with a view-only link can read is theirs to decide.
    state.me.is_admin && !s.draft ? viewersToggle({ checked: s.viewers, hint: "People with a view-only link can read this story, its photos and the files marked on it.",
      save: (on) => api(`/api/stories/${id}`, { method: "POST", body: { viewers: on } }) }) : null,
    s.body.trim() ? renderMarkdown(s.body) : h("p.muted", "No text yet."),
    l.photos.length ? h("section.story-links", h("h2", `Photos (${l.photos.length})`), h("p", h("a", { href: `#/?story=${id}` }, "Open these photos in the gallery")), h("div.story-strip", l.photos.map((p) => h("a", { href: `#/?photo=${p.id}`, "aria-label": p.caption || `Photo ${p.id}` }, h("img", { src: thumbUrl(p.thumb), alt: p.caption || "", loading: "lazy" }))))) : null,
    l.people.length ? h("section.story-links", h("h2", "People"), h("div.chip-row", l.people.map((p) => h("a.chip", { href: `#/?person=${p.id}` }, p.name)))) : null,
    l.albums.length ? h("section.story-links", h("h2", "Albums"), h("div.chip-row", l.albums.map((a) => h("a.chip", { href: `#/?album=${a.id}` }, a.name)))) : null,
    l.stories.length ? h("section.story-links", h("h2", "Related stories"), h("div.chip-row", l.stories.map((x) => h("a.chip", { href: storyHref(x.id) }, x.title)))) : null,
    filesBox));
}

// ---------- the editor ----------
/** Put a mdedit result into the textarea, caret where typing carries on; fires "input" so autosave and the preview follow. */
function applyEdit(ta, r) {
  ta.value = r.value;
  ta.focus();
  ta.setSelectionRange(r.start, r.end);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}
const wrapSelection = (ta, marker) => applyEdit(ta, wrapText(ta.value, ta.selectionStart, ta.selectionEnd, marker));
const prefixLines = (ta, make) => applyEdit(ta, prefixText(ta.value, ta.selectionStart, ta.selectionEnd, make));

/** The formatting buttons (and Ctrl/⌘+B, +I) for a markdown textarea, shared by the story editor and a person's biography editor. */
export function markdownToolbar(ta) {
  const tool = (label, name, fn, key = null) => h("button.tool", { type: "button", "aria-label": label, title: key ? `${label} (${key})` : label, onclick: fn }, name);
  const toolbar = h("div.story-tools", { role: "toolbar", "aria-label": "Formatting" },
    tool("Bold", h("strong", "B"), () => wrapSelection(ta, "**"), "Ctrl+B"), tool("Italic", h("em", "I"), () => wrapSelection(ta, "*"), "Ctrl+I"),
    tool("Heading", "H", () => prefixLines(ta, (ln) => (/^#{1,3} /.test(ln) ? ln.replace(/^#+ /, "") : `## ${ln}`))),
    tool("Bulleted list", "•", () => prefixLines(ta, (ln) => (/^- /.test(ln) ? ln.slice(2) : `- ${ln}`))),
    tool("Numbered list", "1.", () => prefixLines(ta, (ln, i) => (/^\d+\. /.test(ln) ? ln.replace(/^\d+\. /, "") : `${i + 1}. ${ln}`))),
    tool("Quote", "“", () => prefixLines(ta, (ln) => (/^> /.test(ln) ? ln.slice(2) : `> ${ln}`))),
    tool("Link", "Link", () => applyEdit(ta, linkText(ta.value, ta.selectionStart, ta.selectionEnd))));
  ta.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") { e.preventDefault(); wrapSelection(ta, "**"); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "i") { e.preventDefault(); wrapSelection(ta, "*"); }
  });
  return toolbar;
}

/** A dialog to choose photos by searching the gallery. Resolves a list of photo ids (or []). */
export async function pickPhotosDialog(already = [], title = "Link photos to this story") {
  const chosen = new Set();
  const grid = h("div.pick-grid", { role: "group", "aria-label": "Photos" });
  const q = h("input", { type: "search", placeholder: "Search photos (a name, place, year…)", "aria-label": "Search photos", autocomplete: "off" });
  const count = h("p.muted", "Tap photos to choose them.");
  let timer = 0, seq = 0;
  const load = async () => {
    const mine = ++seq;
    try {
      const r = await api(`/api/photos?sort=date_desc${q.value.trim() ? `&q=${encodeURIComponent(q.value.trim())}` : ""}`);
      if (mine !== seq) return;
      clear(grid, r.photos.slice(0, 60).map((p) => {
        const id = p[0];
        const b = h("button.pick-photo", { type: "button", "aria-pressed": chosen.has(id) ? "true" : "false", disabled: already.includes(id), "aria-label": `Photo ${id}${already.includes(id) ? " (already linked)" : ""}`,
          onclick: () => { chosen.has(id) ? chosen.delete(id) : chosen.add(id); b.setAttribute("aria-pressed", chosen.has(id) ? "true" : "false"); count.textContent = chosen.size ? `${chosen.size} chosen` : "Tap photos to choose them."; } },
          h("img", { src: thumbUrl(p[1]), alt: "", loading: "lazy" }));
        return b;
      }));
      if (!r.photos.length) clear(grid, h("p.muted", "No photos match."));
    } catch (e) { clear(grid, h("p.muted", e.message)); }
  };
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 350); });
  const ok = await dialog(title, h("div", h("label.field", h("span.lbl", "Find photos"), q), count, grid), [{ label: "Cancel", value: false }, { label: "Add photos", value: true, primary: true }], { onOpen: load });
  return ok ? [...chosen] : [];
}

export async function renderStoryEditor(root, id, { photos: startWith = [] } = {}) {
  const isNew = id === null;
  let cur = { title: "", body: "", when: "", draft: true }, ver = null, meta = { author: state.me.name || null, published: null, updated: null, edited_by: null, mine: true };
  let links = { photos: [], people: [], albums: [], stories: [] };
  let can = true;
  if (!isNew) {
    try { const r = await api(`/api/stories/${id}`); cur = { title: r.story.title, body: r.story.body, when: r.story.when || "", draft: r.story.draft }; ver = r.story.ver; meta = r.story; links = r.links; can = r.can_write; }
    catch (e) { clear(root, h("div.page", h("h1", "Story not found"), h("p.muted", e.message), h("a", { href: "#/stories" }, "‹ Stories"))); return; }
  }
  if (!can) { location.replace(`#/story/${id}`); return; }
  let sid = id, sent = { ...cur }, lastEdits = [], timer = 0, saving = null, status = "idle", blocked = false;
  const title = h("input", { type: "text", maxlength: 120, value: cur.title, placeholder: "A headline, e.g. The summer the bear came to dinner", "aria-label": "Headline", autocomplete: "off" });
  const whenIn = h("input", { type: "text", value: cur.when, placeholder: "e.g. summer 1978 (optional)", maxlength: 80, autocomplete: "off" });
  const ta = h("textarea.story-text", { rows: 14, "aria-label": "Story text", placeholder: "Write the story. Use the buttons above for bold, italic, headings and lists.", value: cur.body });
  const preview = h("div.story-preview", { "aria-label": "Preview", role: "region" });
  const stat = h("p.story-status", { role: "status", "aria-live": "polite" });
  const undoBtn = h("button.link", { type: "button", hidden: true }, "Undo");
  const nowBtn = h("button.link", { type: "button", hidden: true }, "Save now");
  const linkBox = h("div.story-links-edit");
  // Files can be attached once the story exists; they have their own list and are drawn when the story has an id.
  const filesBox = h("div.field");
  let filesFor = null;
  const drawFiles = async () => {
    if (sid === null) { clear(filesBox, h("small.muted", "Files (a PDF, a scan, a document) can be attached once the story is saved.")); return; }
    if (filesFor === sid) return;
    filesFor = sid;
    try { clear(filesBox, await filesSection({ kind: "story", id: sid }, { canWrite: true })); } catch { filesFor = null; }
  };
  const metaLine = h("p.muted.story-meta");
  const drawMeta = () => { metaLine.textContent = meta.updated || meta.published ? byline(meta) : meta.author ? `by ${meta.author} · not published yet` : ""; };
  const touched = () => { meta = { ...meta, updated: new Date().toISOString(), edited_by: state.me.name || meta.edited_by }; drawMeta(); };
  const count = h("small.muted");
  const drawPreview = () => { clear(preview, ta.value.trim() ? renderMarkdown(ta.value) : h("p.muted", "The preview shows here as you write."));
    count.textContent = ta.value.length > MAX_LEN * 0.8 ? `${ta.value.length.toLocaleString("en-US")} of ${MAX_LEN.toLocaleString("en-US")} characters` : ""; };
  let pv = 0; const later = () => { clearTimeout(pv); pv = setTimeout(drawPreview, 150); };

  const dirty = () => {
    const d = {};
    if (title.value.trim() !== sent.title) d.title = title.value;
    if (ta.value !== sent.body) d.body = ta.value;
    if (whenIn.value.trim() !== sent.when) d.when = whenIn.value;
    return d;
  };
  const show = (kind, text) => {
    status = kind;
    stat.className = `story-status ${kind}`;
    stat.textContent = text;
    undoBtn.hidden = kind !== "saved" || !lastEdits.length;
    nowBtn.hidden = kind !== "counting";
  };
  const schedule = () => {
    clearTimeout(timer);
    if (blocked) return;
    if (!Object.keys(dirty()).length) { if (status === "counting") show("idle", ""); return; }
    if (!title.value.trim()) { show("idle", "Add a headline and it saves by itself."); return; }
    show("counting", `Saving in ${SAVE_DELAY / 1000} seconds`);
    timer = setTimeout(save, SAVE_DELAY);
  };
  async function save({ keepalive = false } = {}) {
    clearTimeout(timer);
    const d = dirty();
    if (blocked || !Object.keys(d).length || !title.value.trim()) return;
    if (saving) { await saving; return save({ keepalive }); }
    show("saving", "Saving…");
    saving = (async () => {
      try {
        const r = await api(sid === null ? "/api/stories" : `/api/stories/${sid}`, { method: "POST", body: sid === null ? { ...d, add: startWith.map((p) => ({ kind: "photo", id: p })) } : { ...d, ver }, keepalive });
        if (sid === null && r.id) { sid = r.id; history.replaceState(null, "", `#/story/${sid}/edit`); drawFiles(); }
        if (r.moved || sid !== null && ver === null) ver = r.ver;
        for (const k of Object.keys(d)) sent[k === "when" ? "when" : k] = k === "title" ? d.title.replace(/\s+/g, " ").trim() : k === "when" ? d.when.trim() : d.body;
        lastEdits = r.edits || [];
        if (r.moved) touched();
        if (isNew || d.body !== undefined) await refreshLinks();
        show("saved", "✓ Saved");
        if (Object.keys(dirty()).length) schedule();
      } catch (e) {
        if (e.status === 409 && sid !== null) await conflict();
        else { show("error", `Not saved: ${e.message}`); toast(e.message, { error: true }); }
      }
    })();
    try { await saving; } finally { saving = null; }
  }
  // Someone else saved this story since this page last loaded or saved it: nothing is overwritten. Both ways out keep the history.
  const conflictBox = h("div.callout.story-conflict", { role: "alert", hidden: true });
  async function conflict() {
    blocked = true;
    clearTimeout(timer);
    show("error", "Not saved: someone else changed this story");
    let theirs;
    try { theirs = (await api(`/api/stories/${sid}`)).story; } catch (e) { toast(e.message, { error: true }); blocked = false; return; }
    clear(conflictBox, h("p", h("strong", "Someone else changed this story while you were editing."), " Your changes weren't saved, so theirs aren't lost."),
      h("div.conflict-acts",
        h("button", { type: "button", onclick: async () => {
          const r = await api(`/api/stories/${sid}`);
          const t = r.story;
          cur = { title: t.title, body: t.body, when: t.when || "", draft: t.draft };
          title.value = cur.title; ta.value = cur.body; whenIn.value = cur.when; sent = { ...cur }; ver = t.ver; links = r.links;
          blocked = false; conflictBox.hidden = true; drawLinks(); drawPreview(); show("idle", "Showing their version");
        } }, "Use their version (drop mine)"),
        h("button.primary", { type: "button", onclick: async () => { ver = theirs.ver; blocked = false; conflictBox.hidden = true; await save(); } }, "Keep mine (replace theirs)")),
      h("small.muted", "Replacing theirs is kept in the Edit log, so it can be undone."));
    conflictBox.hidden = false;
  }
  nowBtn.addEventListener("click", () => save());
  undoBtn.addEventListener("click", async () => {
    try {
      await api("/api/edits/undo", { method: "POST", body: { ids: lastEdits } });
      lastEdits = [];
      const r = await api(`/api/stories/${sid}`);
      cur = { title: r.story.title, body: r.story.body, when: r.story.when || "", draft: r.story.draft };
      title.value = cur.title; ta.value = cur.body; whenIn.value = cur.when; sent = { ...cur }; ver = r.story.ver; links = r.links; drawLinks(); drawPreview();
      show("idle", "Undone");
    } catch (e) { toast(e.message, { error: true }); }
  });
  for (const el of [title, ta, whenIn]) el.addEventListener("input", () => { schedule(); if (el === ta) later(); });

  const ensureSaved = async () => {
    if (sid !== null) return true;
    if (!title.value.trim()) { toast("Give the story a headline first.", { error: true }); title.focus(); return false; }
    await save();
    return sid !== null;
  };
  async function refreshLinks() { const r = await api(`/api/stories/${sid}`); links = r.links; drawLinks(); }
  const change = async (body) => {
    if (!(await ensureSaved())) return;
    try { const r = await api(`/api/stories/${sid}`, { method: "POST", body }); lastEdits = r.edits || []; await refreshLinks(); show("saved", "✓ Saved"); } catch (e) { toast(e.message, { error: true }); }
  };
  // The people box and the photo strip are made once. A link changing (or the text autosaving) only updates what they
  // show, in place: rebuilding the box would take the field out from under whoever is typing a name in it.
  let staleWarned = false;
  const peopleValues = [];
  const peopleBox = chipInput({ values: peopleValues, placeholder: "Add a person…",
    suggest: (q) => matchPeople(q).filter((p) => !links.people.some((x) => x.id === p.id)).map((p) => ({ id: p.id, label: p.name, hint: nameHint(p, q) })),
    onAdd: (it) => change({ add: [{ kind: "person", id: it.id }] }), onRemove: (v) => change({ remove: [{ kind: "person", id: v.id }] }),
    extra: (v) => (v.inline ? h("span.sr-only", " (mentioned in the text)") : null) });
  const photoLabel = h("span.lbl");
  const pendingNote = h("p.muted");
  const strip = h("div.story-strip.editing");
  const addPhotos = h("button.add-photos", { type: "button", onclick: async () => { const picked = await pickPhotosDialog(links.photos.map((p) => p.id)); if (picked.length) await change({ add: picked.map((p) => ({ kind: "photo", id: p })) }); } }, "+ Photos");
  clear(linkBox, h("div.field", h("span.lbl", "People in this story"), peopleBox),
    h("div.field", photoLabel, strip, h("small.muted", "A story doesn't need photos. Add them now or any time later."), pendingNote));
  function drawLinks() {
    peopleValues.splice(0, peopleValues.length, ...links.people.map((p) => ({ id: p.id, label: p.name, inline: p.inline })));
    // A tab left open across an update can hold the older ui.js (cached for a year under its own address) next to this
    // newer file: say so instead of failing, and the save that just happened is still safe.
    if (typeof peopleBox.refresh === "function") peopleBox.refresh();
    else if (!staleWarned) { staleWarned = true; toast("The app was updated while this page was open. Your story is saved; reload the page to see its people.", { error: true }); }
    pendingNote.textContent = sid === null && startWith.length ? `${startWith.length} photo${startWith.length === 1 ? "" : "s"} will be added when the story is saved.` : "";
    photoLabel.textContent = `Photos in this story (${links.photos.length})`;
    clear(strip, links.photos.map((p) => h("span.strip-item", h("a", { href: `#/?photo=${p.id}`, "aria-label": `Open photo ${p.id}` }, h("img", { src: thumbUrl(p.thumb), alt: "", loading: "lazy" })),
      h("button", { type: "button", "aria-label": `Take photo ${p.id} out of this story`, onclick: () => change({ remove: [{ kind: "photo", id: p.id }] }) }, icon("close")))), addPhotos);
  }

  const toolbar = markdownToolbar(ta);

  const pane = h("div.story-edit");
  const writeTab = h("button", { type: "button", "aria-pressed": "true" }, "Write"), viewTab = h("button", { type: "button", "aria-pressed": "false" }, "Preview");
  const flip = (p) => { pane.classList.toggle("show-preview", p); writeTab.setAttribute("aria-pressed", String(!p)); viewTab.setAttribute("aria-pressed", String(p)); if (p) drawPreview(); };
  writeTab.addEventListener("click", () => flip(false)); viewTab.addEventListener("click", () => flip(true));
  const draftBtn = h("button", { type: "button" });
  const drawDraft = () => { draftBtn.textContent = cur.draft ? "Publish for the family" : "Published · Make it a draft"; };
  draftBtn.addEventListener("click", async () => {
    if (!(await ensureSaved())) return;
    try { const willPub = cur.draft && meta.mine && !meta.published; const r = await api(`/api/stories/${sid}`, { method: "POST", body: { draft: !cur.draft, ver } }); cur.draft = !cur.draft; lastEdits = r.edits || []; if (r.moved) ver = r.ver; if (!cur.draft && !meta.published) meta = { ...meta, published: new Date().toISOString() }; if (willPub) awardPoints(POINTS.story); touched(); drawDraft(); toast(cur.draft ? "Back to a draft: only you see it" : "Published for the family"); }
    catch (e) { if (e.status === 409) await conflict(); else toast(e.message, { error: true }); }
  });
  drawDraft();
  pane.append(
    h("div.story-write", h("div.seg.story-flip", { role: "group", "aria-label": "Write or preview" }, writeTab, viewTab), toolbar, ta, count),
    h("div.story-read", h("h2.sr-only", "Preview"), preview));
  let discarding = false;
  const backHref = isNew ? "#/stories" : `#/story/${id}`;
  const onBack = async (e) => {
    const hasUnsaved = Object.keys(dirty()).length > 0;
    const noBody = !ta.value.trim();
    const noTitle = !title.value.trim();
    if (noBody && (hasUnsaved || (isNew && (title.value.trim() || whenIn.value.trim() || startWith.length)))) {
      e.preventDefault();
      if (!(await confirmDialog("Discard this story?", "No story text has been written yet. Discard this draft?", "Discard", true))) return;
      discarding = true;
      location.hash = backHref;
      return;
    }
    if (hasUnsaved && noTitle) {
      e.preventDefault();
      if (!(await confirmDialog("Discard unsaved story?", "Add a headline to save your story, or discard what you wrote.", "Discard", true))) { title.focus(); return; }
      discarding = true;
      location.hash = backHref;
    }
  };
  clear(root, h("div.page.story-editor",
    h("div.page-head", h("a.back", { href: backHref, onclick: onBack }, icon("left"), "Back"), h("h1", isNew ? "Write a story" : "Edit story"), h("a.button.primary", { href: "#/stories", onclick: async (e) => { e.preventDefault(); await save(); if (Object.keys(dirty()).length && title.value.trim()) return; location.hash = sid ? storyHref(sid) : "#/stories"; } }, "Done")),
    h("div.save-line", stat, undoBtn, nowBtn), conflictBox, metaLine,
    h("label.field", h("span.lbl", "Headline"), title),
    h("label.field", h("span.lbl", "When did it happen?"), whenIn),
    pane, linkBox, filesBox,
    h("div.field", draftBtn, h("small.muted", " New stories are drafts: only you see them until you publish."))));
  drawLinks(); drawPreview(); drawMeta(); drawFiles(); show("idle", "");
  // Don't lose words: save when the page goes away or the address changes (unless the user chose Discard).
  const leave = () => { if (!discarding && root.isConnected && Object.keys(dirty()).length && title.value.trim()) save({ keepalive: true }); };
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") leave(); });
  window.addEventListener("hashchange", function onLeave() { if (!root.isConnected || !root.contains(stat)) { window.removeEventListener("hashchange", onLeave); } else if (!/^#\/story\//.test(location.hash)) { leave(); window.removeEventListener("hashchange", onLeave); } });
}
