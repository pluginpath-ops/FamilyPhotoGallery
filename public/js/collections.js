// Stars (each person's own), albums (named collections of photos) and people groups (saved sets of people).
import { api, state, loadCollections, thumbUrl, personSuggestions, personName } from "./api.js";
import { h, clear, toast, dialog, confirmDialog, chipList, pickerField, icon } from "./ui.js";
import { filterOptions } from "./lib/combobox.js";
import { branchLabel } from "./lib/group.js";
import { libraryTabs } from "./library-tabs.js";

// ---------- stars and thumbs down ----------
/** Your own star (kind "star") or thumbs down ("down") on photos. Returns { stars: { id: n }, downs: { id: n } } or null. */
export async function setVote(kind, ids, on) {
  try { return await api(`/api/${kind}`, { method: "POST", body: { ids, on } }); }
  catch (e) { toast(e.message, { error: true }); return null; }
}
export const setStars = (ids, on) => setVote("star", ids, on);

// ---------- albums ----------
/** Take back changes this browser just made to an album or a story (the `edits` the request answered with). */
export async function undoEdits(edits) {
  for (let i = 0; i < edits.length; i += 50) await api("/api/edits/undo", { method: "POST", body: { ids: edits.slice(i, i + 50) } });
  loadCollections().catch(() => {});
}

/**
 * Pick an album, or name a new one (made straight away). Resolves { id, name, made } or null.
 * `title` heads the dialog; `except` leaves one album out of the list (the one the photos are moving from).
 */
export async function pickAlbumDialog(title, { except = null, action = "Make album" } = {}) {
  await loadCollections().catch(() => {});
  const albums = state.collections.albums.filter((a) => a.id !== except);
  const name = h("input", { type: "text", placeholder: "New album name, e.g. Lake Tahoe 1978", maxlength: 80 });
  let picked = null, dlg = null;
  const list = h("div.album-pick");
  const albumOpts = albums.map((a) => ({ value: String(a.id), label: a.name, album: a }));
  const drawAlbums = (q = "") => {
    const shown = q ? filterOptions(albumOpts, q).map((o) => o.album) : albums;
    clear(list, shown.length
      ? shown.map((a) => h("button", { type: "button", onclick: () => { picked = a; dlg.close(""); } },
        a.cover ? h("img", { src: thumbUrl(a.cover), alt: "" }) : h("span.ph", icon("album")), h("span", a.name), h("small", `${a.n}`)))
      : h("p.muted", "No matching albums."));
  };
  drawAlbums();
  const filterIn = albums.length >= 6 ? h("input", { type: "search", placeholder: "Filter albums…", "aria-label": "Filter albums", autocomplete: "off", oninput: () => drawAlbums(filterIn.value) }) : null;
  const r = await dialog(title, h("div.album-dialog",
    albums.length ? [filterIn, list] : h("p.muted", "No albums yet. Make the first one:"),
    h("label.field", h("span.lbl", "Or a new album"), name)),
  [{ label: "Cancel", value: false }, { label: action, value: "new", primary: true }], { onOpen: (d) => { dlg = d; if (!albums.length) name.focus(); }, check: () => (name.value.trim() ? null : ["Type a name for the new album", name]) });
  if (picked) return { id: picked.id, name: picked.name, made: false };
  if (r !== "new") return null;
  try {
    const a = await api("/api/albums", { method: "POST", body: { name: name.value } });
    await loadCollections().catch(() => {});
    return { id: a.id, name: a.name, made: true };
  } catch (e) { toast(e.message, { error: true }); return null; }
}

/**
 * Pick an album for these photos (or make a new one) and add them. Resolves the album id, or null. `quiet`: no toast,
 * and it resolves the album ({ id, name, made, edits }) for the caller to say what happened (the save pill, with Undo).
 */
export async function addToAlbumDialog(ids, { quiet = false } = {}) {
  const a = await pickAlbumDialog(`Add ${ids.length === 1 ? "this photo" : `${ids.length} photos`} to an album`);
  if (!a) return null;
  try {
    const { edits } = await api(`/api/albums/${a.id}/photos`, { method: "POST", body: { add: ids } });
    if (!quiet) toast(a.made ? `Made the album “${a.name}”` : `Added to ${a.name}`);
    loadCollections().catch(() => {});
    return quiet ? { ...a, edits } : a.id;
  } catch (e) { toast(e.message, { error: true }); return null; }
}

/** Move photos from album `fromId` to another one (or a new one). Resolves true when moved. */
export async function moveToAlbumDialog(ids, fromId) {
  const from = state.collections.albums.find((x) => x.id === Number(fromId));
  const a = await pickAlbumDialog(`Move ${ids.length === 1 ? "this photo" : `${ids.length} photos`} to another album`, { except: Number(fromId) });
  if (!a) return false;
  try {
    await api(`/api/albums/${a.id}/photos`, { method: "POST", body: { add: ids } });
    await api(`/api/albums/${fromId}/photos`, { method: "POST", body: { remove: ids } });
    toast(`Moved ${ids.length} photo${ids.length === 1 ? "" : "s"} ${from ? `from ${from.name} ` : ""}to ${a.name}`);
    loadCollections().catch(() => {});
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

/** Rename, toggle bounty (admin), or delete an album. Resolves "renamed", "updated", "deleted" or null. */
export async function editAlbumDialog(album) {
  const name = h("input", { type: "text", value: album.name, maxlength: 80 });
  const bounty = state.me.is_admin ? h("input", { type: "checkbox", checked: !!album.is_bounty }) : null;
  const body = h("div",
    h("label.field", h("span.lbl", "Name"), name),
    bounty ? h("label.tree-check", bounty, " Bounty album ", h("small.muted", "(2× points for edits, names and answers)")) : null);
  const r = await dialog("Album", body,
    [{ label: "Delete album", value: "delete", danger: true }, { label: "Cancel", value: false }, { label: "Save", value: "save", primary: true }], { onOpen: () => name.select(), check: (v) => (v === "save" && !name.value.trim() ? ["An album needs a name", name] : null) });
  try {
    if (r === "save") {
      const patch = {};
      if (name.value.trim() && name.value.trim() !== album.name) patch.name = name.value;
      if (bounty && !!bounty.checked !== !!album.is_bounty) patch.is_bounty = bounty.checked;
      if (Object.keys(patch).length) {
        await api(`/api/albums/${album.id}`, { method: "POST", body: patch });
        await loadCollections();
        return "updated";
      }
    }
    if (r === "delete" && (await confirmDialog(`Delete the album “${album.name}”?`, "Its photos stay in the archive. An admin can bring the album back from the Edit log.", "Delete album", true))) {
      const { flagged } = await api(`/api/albums/${album.id}/delete`, { method: "POST" });
      if (flagged) { toast("Marked for deletion: an admin decides", { ms: 5000 }); return null; }
      await loadCollections();
      return "deleted";
    }
  } catch (e) { toast(e.message, { error: true }); }
  return null;
}

/** Albums page: every album with its cover and count, and a search over their names. */
export async function renderAlbumsPage(root) {
  const grid = h("div.album-grid", h("p.muted", "Loading…"));
  const search = h("input", { type: "search", placeholder: "Search albums", "aria-label": "Search albums", autocomplete: "off", oninput: () => draw() });
  const createAlbum = async () => {
    const input = h("input", { type: "text", placeholder: "e.g. Summer 1984", maxlength: 80 });
    const ok = await dialog("New album", h("label.field", h("span.lbl", "Album name"), input),
      [{ label: "Cancel", value: false }, { label: "Create", value: true, primary: true }],
      { onOpen: () => input.focus(), check: () => (input.value.trim() ? null : ["Type a name for the new album", input]) });
    if (!ok) return;
    try {
      await api("/api/albums", { method: "POST", body: { name: input.value.trim() } });
      await loadCollections();
      search.value = ""; // so the new one is there to see
      draw();
      toast("Album created");
    } catch (e) { toast(e.message, { error: true }); }
  };
  const newBtn = state.me.viewer ? null : h("button.primary", { type: "button", onclick: createAlbum }, "+ New album");
  clear(root, h("div.page.wide", h("div.page-head", h("h1", "Library"), newBtn),
    libraryTabs("albums"), h("label.field.story-search", h("span.sr-only", "Search albums"), search),
    state.me.viewer ? null : h("p.muted", "Add photos to an album using Select on the photos page, or open a photo and tap + Add to album."), grid));
  const draw = () => {
    const albums = filterOptions(state.collections.albums.map((a) => ({ label: a.name, album: a })), search.value).map((o) => o.album);
    clear(grid, albums.length ? albums.map((a) => h("div.album-card",
      h("a", { href: `#/?album=${a.id}` },
        h("div.album-cover", a.cover ? h("img", { src: thumbUrl(a.cover), alt: "", loading: "lazy" }) : icon("album")),
        h("strong", a.name, a.is_bounty ? h("span.bounty-badge", { title: "Bounty album: 2× points" }, "2× pts") : null),
        h("small", `${a.n} photo${a.n === 1 ? "" : "s"}`)),
      state.me.viewer ? null : h("button.link", { type: "button", onclick: async () => { if (await editAlbumDialog(a)) draw(); } }, "Edit")))
      : h("p.muted", state.collections.albums.length ? "No albums match." : "No albums yet."));
  };
  draw();
  await loadCollections().catch(() => {});
  draw();
}

// ---------- people groups ----------
/** Make or change a people group ("The dogs" = Rex, Daisy). Resolves true if anything changed. */
export async function groupDialog(group = null, preset = [], presetRule = null) {
  const name = h("input", { type: "text", value: group?.name || "", placeholder: "e.g. The dogs, the cousins", maxlength: 80 });
  const members = (group?.members || preset).map((id) => ({ id, label: personName(id) }));
  // A group can also hold a rule: whole branches of the family, worked out each time, so people added later are in it.
  const rule = group ? group.rule : presetRule;
  let branches = [...(rule?.branches || [])], partners = !!rule?.partners;
  const ruleWrap = h("div.pk-chips");
  const drawRule = () => clear(ruleWrap, branches.map((b, i) => h("span.fchip", branchLabel(b, personName), h("button", { type: "button", "aria-label": `Remove ${branchLabel(b, personName)}`, onclick: () => { branches.splice(i, 1); drawRule(); } }, icon("close")))),
    h("label.inline.partners-opt", h("input", { type: "checkbox", checked: partners, onchange: (e) => { partners = e.target.checked; } }), "Include partners"));
  drawRule();
  const wrap = chipList(members, { placeholder: "Add a person", more: "Add someone else", suggest: (q) => personSuggestions(q, { without: members.map((m) => m.id) }) });
  const buttons = [{ label: "Cancel", value: false }, { label: "Save", value: "save", primary: true }];
  if (group) buttons.unshift({ label: "Delete group", value: "delete", danger: true });
  const r = await dialog(group ? "People group" : "New people group", h("div.filters-form",
    h("label.field", h("span.lbl", "Name"), name),
    pickerField("Who's in it", wrap),
    branches.length || partners ? h("div.field", h("span.lbl", "Family branches (kept up to date)"), ruleWrap) : null,
    h("p.muted", "Filtering by a group shows photos with any of these people in them.")),
  buttons, { onOpen: () => name.focus(), check: (v) => (v !== "save" ? null : !name.value.trim() ? ["Give the group a name", name]
    : members.length || branches.length ? null : ["Add at least one person", wrap.querySelector("input")]) });
  try {
    if (r === "save") {
      await api(group ? `/api/groups/${group.id}` : "/api/groups", { method: "POST", body: { name: name.value, members: members.map((m) => m.id), rule: { branches, partners } } });
      await loadCollections();
      return true;
    }
    if (r === "delete" && (await confirmDialog(`Delete the group “${group.name}”?`, "The people in it stay; only the group goes.", "Delete group", true))) {
      await api(`/api/groups/${group.id}/delete`, { method: "POST" });
      await loadCollections();
      return true;
    }
  } catch (e) { toast(e.message, { error: true }); }
  return false;
}

/** A line about a group: its branches ("Ann and descendants") and its first few hand-picked people. */
const groupAbout = (g) => {
  const parts = [...(g.rule?.branches || []).map((b) => branchLabel(b, personName)), ...g.members.map(personName)];
  return parts.slice(0, 4).join(", ") + (parts.length > 4 ? "…" : "");
};

/** People page: the groups, each a link to its photos, plus "New group". */
export function groupsSection(onChange) {
  const el = h("section.groups-sec");
  const draw = () => {
    const groups = state.collections.groups;
    if (!groups.length && state.me.viewer) return clear(el);
    clear(el, h("div.sec-title", h("h2", "Groups"), h("small.muted", "Saved sets of people. Tap one to see photos with any of them.")),
      h("div.group-chips",
        groups.map((g) => h("span.gchip",
          h("a", { href: `#/?group=${g.id}` }, icon("people"), g.name, h("small", groupAbout(g))),
          state.me.viewer ? null : h("button.link", { type: "button", onclick: async () => { if (await groupDialog(g)) { draw(); onChange?.(); } } }, "Edit"))),
        state.me.viewer ? null : h("button.add-chip.fchip", { type: "button", onclick: async () => { if (await groupDialog()) { draw(); onChange?.(); } } }, "+ New group")));
  };
  el.refresh = draw;
  draw();
  loadCollections().then(draw).catch(() => {});
  return el;
}
