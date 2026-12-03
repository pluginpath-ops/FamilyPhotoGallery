// People page: everyone with a cover photo and count; rename, aliases, merge (admin, or anyone in warm-up mode).
import { api, state, loadPeople, imgUrl, untilDone } from "./api.js";
import { h, clear, dialog, toast, confirmDialog } from "./ui.js";
import { reviewGroup, scanAll, onScanProgress, regroupNow, canRegroup, choosePicture } from "./faces.js";
import { groupsSection, groupDialog } from "./collections.js";

export async function renderPeoplePage(root) {
  const grid = h("div.people-grid", h("p.muted", "Loading…"));
  const filter = h("input.search-people", { type: "search", placeholder: "Find a person", oninput: () => draw() });
  const facesEl = h("section.faces-sec");
  // "Pick several": tap people, then see the photos they're all in together.
  const picked = [];
  let picking = false;
  const pickBtn = h("button", { type: "button", onclick: () => { picking = !picking; picked.length = 0; draw(); } });
  const pickBar = h("div.people-pick-bar", { hidden: true });
  const leadersBtn = state.me.viewer ? null : h("button", { type: "button", onclick: leaderboardDialog }, "🏆 Leaderboard");
  const groupsEl = groupsSection();
  clear(root, h("div.page.wide", h("div.page-head", h("h1", "People"), filter, pickBtn, leadersBtn), pickBar, groupsEl, facesEl, grid));
  await loadPeople();
  if (!state.me.viewer) drawFaces(facesEl, () => draw());
  // Refresh the groups when a scan running in this tab finishes.
  const off = onScanProgress((s) => { if (!document.contains(facesEl)) off(); else if (!s.running) drawFaces(facesEl, () => draw()); });
  function draw() {
    pickBtn.textContent = picking ? "Done" : "Pick several";
    pickBar.hidden = !picking;
    facesEl.hidden = picking;
    const names = picked.map((id) => state.people.find((p) => p.id === id)?.name).filter(Boolean);
    clear(pickBar, picked.length
      ? [h("span", names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(" + ")),
        h("span.pick-actions",
          h("a.button.primary", { href: `#/?${picked.map((id) => `person=${id}`).join("&")}` }, picked.length === 1 ? "Show their photos" : `Photos with all ${picked.length}`),
          picked.length > 1 ? h("a.button", { href: `#/?${picked.map((id) => `person=${id}`).join("&")}&pmode=any` }, "With any of them") : null,
          state.me.viewer ? null : h("button", { type: "button", onclick: async () => { if (await groupDialog(null, [...picked])) { picking = false; picked.length = 0; groupsEl.refresh(); draw(); } } }, "Save as a group"))]
      : h("span.muted", "Tap the people you want together in a photo."));
    const q = filter.value.trim().toLowerCase();
    const list = state.people.filter((p) => !q || `${p.name} ${p.aliases}`.toLowerCase().includes(q));
    clear(grid, list.length ? list.map(card) : h("p.muted", state.people.length ? "Nobody matches." : state.me.viewer ? "No people yet." : "No people yet. Open a photo and add who's in it."));
  }
  function card(p) {
    const on = picked.includes(p.id);
    const inner = [
      h("div.avatar", p.cover ? h("img", { src: imgUrl(p.cover), loading: "lazy", alt: "" }) : h("span", p.name[0])),
      h("strong", p.name),
      h("small", `${p.n} photo${p.n === 1 ? "" : "s"}${p.aliases ? ` · aka ${p.aliases}` : ""}`)];
    if (picking) return h(`div.person${on ? ".picked" : ""}`,
      h("button.person-link", { type: "button", "aria-pressed": String(on), onclick: () => { on ? picked.splice(picked.indexOf(p.id), 1) : picked.push(p.id); draw(); } }, inner));
    return h("div.person",
      h("a.person-link", { href: `#/?person=${p.id}` }, inner),
      state.me.viewer ? null : h("button.link", { type: "button", onclick: () => editPerson(p).then(draw) }, "Edit"));
  }
  draw();
}

/**
 * "Faces to name": groups of similar faces with unconfirmed members, biggest first.
 * With { batch }, only faces from that upload batch (used on the Upload page after a batch is scanned).
 */
export async function drawFaces(el, onNamed, { batch = null } = {}) {
  const load = () => api(`/api/faces/groups${batch ? `?batch=${encodeURIComponent(batch)}` : ""}`);
  let data;
  try { data = await load(); } catch { return; }
  // Names confirmed (or faces found) since the groups were last worked out: regroup around the named faces first.
  if (data.stale && canRegroup()) {
    if (!el.childElementCount) clear(el, h("p.muted", "Sorting faces by who they look like…"));
    try { await regroupNow(); data = await load(); } catch (e) { console.warn("Regrouping faces failed:", e); }
  }
  const canScan = state.me.can_upload || state.me.is_admin;
  const scanNote = data.unscanned && canScan && !batch
    ? h("p.muted", `${data.unscanned} photo${data.unscanned === 1 ? " hasn't" : "s haven't"} been checked for faces yet. `,
        h("button.link", { type: "button", onclick: () => scanAll() }, "Find faces now"), " (runs in this browser; keep the tab open)")
    : null;
  if (!data.groups.length) { clear(el, scanNote, batch ? h("p.muted", "No faces left to name in this upload.") : null); return; }
  let all = false;
  const list = h("div.group-grid");
  const more = h("button.link", { type: "button", onclick: () => { all = true; render(); } });
  function render() {
    const shown = all ? data.groups : data.groups.slice(0, 12);
    clear(list, shown.map((g) => {
      const [, personId, n, crops] = g;
      const person = personId ? state.people.find((p) => p.id === personId) : null;
      return h("button.group-card", { type: "button", onclick: async () => { if (await reviewGroup(g)) { await loadPeople({ fresh: true }); onNamed(); drawFaces(el, onNamed, { batch }); } } },
        h(`div.mosaic.n${Math.min(crops.length, 4)}`, crops.map((k) => h("img", { src: imgUrl(k), alt: "", loading: "lazy" }))),
        h("strong", person ? `${person.name}?` : "Who is this?"),
        h("small", `${n} face${n === 1 ? "" : "s"}`));
    }));
    more.hidden = all || data.groups.length <= 12;
    more.textContent = `Show all ${data.groups.length} groups`;
  }
  render();
  clear(el, h("div.sec-title", h("h2", batch ? "Who's in this upload?" : "Faces to name"),
    h("small.muted", batch ? "Faces found in these photos, grouped by likeness. Name a group once and the person is added to every photo in it (and to earlier photos with the same unnamed face)."
      : "Similar faces are grouped. Name a group once and the person is added to all those photos.")), scanNote, list, more);
}

/** Who has helped most (every browser signed in under one name counts together). */
export async function leaderboardDialog() {
  let data;
  try { data = await api("/api/leaderboard"); } catch (e) { toast(e.message, { error: true }); return; }
  const me = (state.me.name || "").trim().toLowerCase();
  // One horizontal bar per person, as long as their count against the leader's.
  const board = (title, hint, rows) => {
    const top = Math.max(1, ...rows.map((r) => r.n));
    return h("section.leader",
      h("h3", title, " ", h("small.muted", hint)),
      rows.length ? h("ol", rows.map((r, i) => h(`li${r.name.trim().toLowerCase() === me ? ".you" : ""}`,
        h("span.rank", ["🥇", "🥈", "🥉"][i] || `${i + 1}`),
        h("span.who", { title: r.name }, r.name),
        h("span.bar", h("span", { style: { width: `${Math.max(2, (100 * r.n) / top)}%` } })),
        h("b", r.n.toLocaleString()))))
        : h("p.muted", "Nobody yet."));
  };
  await dialog("Leaderboard", h("div.leaders",
    board("Faces", "faces named", data.faces),
    board("Details", "dates, places, captions, tags and people added", data.details),
    board("Uploads", "photos uploaded", data.uploads)),
  [{ label: "Close", value: true, primary: true }]);
}

async function editPerson(p) {
  const name = h("input", { type: "text", value: p.name });
  const aliases = h("input", { type: "text", value: p.aliases || "", placeholder: "Nicknames, maiden name… (comma-separated)" });
  const buttons = [{ label: "Cancel", value: false }];
  if (state.me.is_admin || state.me.status === "trusted") buttons.push({ label: "Delete…", value: "delete", danger: true });
  if (state.me.is_admin || state.me.warmup) buttons.push({ label: "Merge into…", value: "merge" });
  buttons.push({ label: "Save", value: true, primary: true });
  let dlg = null;
  const r = await dialog(`Edit ${p.name}`, h("div",
    h("div.field.cover-row", h("span.lbl", "Picture"),
      h("span.cover-now", h("span.avatar.small", p.cover ? h("img", { src: imgUrl(p.cover), alt: "" }) : h("span", p.name[0])),
        h("button", { type: "button", onclick: () => dlg?.close("picture") }, "Choose picture…"))),
    h("label.field", h("span.lbl", "Name"), name),
    h("label.field", h("span.lbl", "Also known as"), aliases),
    h("p.muted", "Searching for any of these names finds this person.")), [...buttons, { label: "Picture", value: "picture", hidden: true }],
    { onOpen: (d) => { dlg = d; d.querySelector('.dlg-actions button[value="picture"]').hidden = true; } });
  if (r === "picture") return choosePicture(p);
  if (r === "merge") return mergePerson(p);
  if (r === "delete") return deletePerson(p);
  if (!r) return;
  try {
    await api(`/api/people/${p.id}`, { method: "POST", body: { name: name.value, aliases: aliases.value } });
    await loadPeople();
    toast("Saved");
  } catch (e) { toast(e.message, { error: true }); }
}

async function mergePerson(p) {
  const others = state.people.filter((x) => x.id !== p.id);
  const select = h("select", others.map((x) => h("option", { value: x.id }, `${x.name} (${x.n})`)));
  const ok = await dialog(`Merge ${p.name}`, h("div",
    h("p", `Move all of ${p.name}'s photos to another person. “${p.name}” becomes one of their aliases.`),
    h("label.field", h("span.lbl", "Merge into"), select)), [{ label: "Cancel", value: false }, { label: "Merge", value: true, danger: true }]);
  if (!ok) return;
  const into = Number(select.value);
  if (!(await confirmDialog("Are you sure?", `${p.name} → ${others.find((x) => x.id === into).name}. Each photo change is logged and can be reverted.`, "Merge", true))) return;
  try {
    await untilDone("/api/admin/people/merge", { from: p.id, into }, (r) => toast(`Merging… ${r.remaining} left`));
    await loadPeople();
    toast("Merged");
  } catch (e) { toast(e.message, { error: true }); }
}

async function deletePerson(p) {
  const photos = `${p.n} photo${p.n === 1 ? "" : "s"}`;
  const ok = await confirmDialog(`Delete ${p.name}?`,
    `${p.name} will be removed from ${p.n ? `all ${photos} they're tagged in` : "the People list"}${p.n ? " and from the People list" : ""}. ` +
    "The photos themselves are not deleted. If this is a duplicate of someone else, use Merge instead so their photos keep a name. " +
    `${state.site.admin.charAt(0).toUpperCase() + state.site.admin.slice(1)} can undo this from the Admin page.`, "Delete person", true);
  if (!ok) return;
  try {
    await untilDone(`/api/people/${p.id}/delete`, {}, (r) => toast(`Removing ${p.name}… ${r.remaining} photos left`));
    await loadPeople();
    toast(`${p.name} deleted`);
  } catch (e) { toast(e.message, { error: true }); }
}
