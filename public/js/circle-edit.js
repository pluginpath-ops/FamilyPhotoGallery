// "Edit group…": one group of friends or neighbours ("The Smiths" · neighbours): its name and what they are, who is in
// it (each with a part, if any: "babysitter"), and whom it's tied to in the family, a person or their household.
// Changes are kept in the dialog and sent together on Save, all or none: one save is one group in the edit log, undone
// together. "Remove group" ends the group and ✕ on someone takes them out of it; neither ever touches the people, their
// photos or their tags, and both can be brought back from the edit log. docs/plans/non-tree-relations.md.
import { api, state, loadPeople, loadFamily, personName as nameOf } from "./api.js";
import { h, clear, toast, dialog, confirmDialog, icon } from "./ui.js";
import { indexCircles, circleTitle, CIRCLE_LABELS } from "./lib/circles.js";
import { personPicker, newPeople } from "./family-edit.js";

const tieKey = (t) => `${t.member ?? 0}:${t.person}`;

/**
 * Edit group `id`, or make a new one (id null). `start` fills in a new group, or adds to an existing one:
 * { name, label, members: [person ids], ties: [{ member?, person, household? }], unfriend: [[a, b]] (friend links the
 * group replaces, removed in the same save if left ticked) }. Resolves true if anything was saved.
 */
export async function editCircleDialog(id = null, start = {}) {
  await Promise.all([loadPeople(), loadFamily()]);
  const g = id ? indexCircles(state.family).circles.get(id) : null;
  if (id && !g) { toast("That group isn't there any more.", { error: true }); return false; }
  const saved = {
    name: g?.name || "", label: g?.label || "",
    members: new Map((g?.members || []).map((m) => [m.id, m.role || ""])),
    ties: new Map((g?.ties || []).map((t) => [tieKey(t), { ...t }])),
  };
  const w = { name: g ? saved.name : start.name || "", label: g ? saved.label : start.label || "", members: new Map(saved.members), ties: new Map([...saved.ties].map(([k, t]) => [k, { ...t }])) };
  for (const m of start.members || []) if (!w.members.has(m)) w.members.set(m, "");
  for (const t of start.ties || []) { const v = { member: t.member ?? null, person: t.person, household: !!t.household }; w.ties.set(tieKey(v), v); }
  const unfriend = (start.unfriend || []).filter(([a, b]) => w.members.has(a) || w.members.has(b));
  let dropFriends = unfriend.length > 0;
  let changed = false, dlg = null;
  const fresh = newPeople(), personName = fresh.name; // someone named here for the first time is made by Save, not before

  /** What Save would send, or null when nothing changed. */
  function changes() {
    const out = { circle: { id, name: w.name.trim(), label: w.label.trim() }, members: [], ties: [] };
    let n = !id || out.circle.name !== saved.name || out.circle.label !== saved.label ? 1 : 0;
    for (const [p, role] of w.members) if (!saved.members.has(p) || saved.members.get(p) !== role.trim()) { out.members.push({ person: p, role: role.trim() }); n++; }
    for (const p of saved.members.keys()) if (!w.members.has(p)) { out.members.push({ person: p, remove: true }); n++; }
    for (const [k, t] of w.ties) if (!saved.ties.has(k) || saved.ties.get(k).household !== t.household) { out.ties.push(t); n++; }
    for (const [k, t] of saved.ties) if (!w.ties.has(k)) { out.ties.push({ ...t, remove: true }); n++; }
    const people = fresh.used([...out.members.filter((m) => !m.remove).map((m) => m.person), ...out.ties.filter((t) => !t.remove).flatMap((t) => [t.member, t.person])]);
    if (people.length) out.people = people;
    if (dropFriends && unfriend.length) { out.unfriend = unfriend; n += unfriend.length; }
    return n ? out : null;
  }

  const body = h("div.family-edit.circle-edit");
  // Enter in a text box finishes the box, not the dialog (the search boxes pick their first result themselves).
  body.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches?.('input[type="text"]')) { e.preventDefault(); e.target.blur(); } });
  const draw = () => clear(body, sections());
  const x = (title, onclick) => h("button.x-btn", { type: "button", title, "aria-label": title, onclick }, icon("close"));

  function sections() {
    const taken = new Set(w.members.keys());
    const labelInput = h("input", { type: "text", value: w.label, placeholder: "neighbours", maxlength: 40, oninput: (e) => { w.label = e.target.value; chips.forEach((c) => c.setAttribute("aria-pressed", String(c.value === w.label.trim()))); } });
    const chips = CIRCLE_LABELS.map((l) => h("button.fchip.mode-chip", { type: "button", value: l, "aria-pressed": String(l === w.label.trim()), onclick: () => { w.label = l; labelInput.value = l; chips.forEach((c) => c.setAttribute("aria-pressed", String(c.value === l))); } }, l));
    const tieRow = (t) => {
      const k = tieKey(t);
      const seg = h("div.seg.ce-seg", { role: "group", "aria-label": `Tied to ${personName(t.person)}` },
        [[false, "Just them"], [true, "Their household"]].map(([v, text]) => h("button.seg-btn", { type: "button", "aria-pressed": String(t.household === v), onclick: () => { t.household = v; draw(); } }, text)));
      return h("div.fe-row.ce-tie", h("span.ce-who", t.member !== null ? `${personName(t.member)} → ` : "", h("b", personName(t.person))), seg,
        x(`Untie from ${personName(t.person)}`, () => { w.ties.delete(k); draw(); }));
    };
    return [
      h("section",
        h("label.field", h("span.lbl", "Name"), h("input", { type: "text", value: w.name, placeholder: "The Smiths", maxlength: 80, oninput: (e) => { w.name = e.target.value; } })),
        h("label.field", h("span.lbl", "What they are"), labelInput),
        h("div.ce-chips", { role: "group", "aria-label": "Common kinds" }, chips)),
      h("section", h("div.fe-head", h("h3", "People in the group")),
        [...w.members].map(([p, role]) => h("div.fe-row",
          h("span.ce-who", personName(p)),
          h("label.inline", h("span", "As"), h("input", { type: "text", value: role, placeholder: "their part, if any", "aria-label": `${personName(p)}'s part in the group`, size: 12, maxlength: 40,
            oninput: (e) => { w.members.set(p, e.target.value); } })),
          x(`Remove ${personName(p)} from the group`, () => {
            w.members.delete(p);
            for (const [k, t] of w.ties) if (t.member === p) w.ties.delete(k); // their own ties go with them
            draw();
          }))),
        w.members.size ? null : h("p.muted.small", "Add at least one person."),
        personPicker("Add someone to the group", taken, (p) => { w.members.set(p, ""); draw(); }, fresh.add)),
      h("section", h("div.fe-head", h("h3", "Tied to the family")),
        [...w.ties.values()].map(tieRow),
        w.ties.size ? null : h("p.muted.small", "Who are they neighbours or friends of? A group needn't be tied to anyone."),
        personPicker("Tie the group to someone", new Set(), (p) => { const t = { member: null, person: p, household: false }; w.ties.set(tieKey(t), t); draw(); }, fresh.add)),
      unfriend.length ? h("section", h("label.inline.partners-opt", h("input", { type: "checkbox", checked: dropFriends, onchange: (e) => { dropFriends = e.target.checked; } }),
        `Also remove the ${unfriend.length === 1 ? "friend link" : `${unfriend.length} friend links`} this group replaces`)) : null,
      g ? h("section.ce-end", h("button.danger", { type: "button", onclick: endGroup }, "Remove group"),
        h("p.muted.small", "Ends the group. The people, their photos and their tags stay as they are, and the edit log can bring it back.")) : null,
    ];
  }

  async function endGroup() {
    const dirty = changes();
    const ok = await confirmDialog(`Remove the group “${circleTitle(g)}”?`,
      `The people, their photos and their tags stay as they are. It can be brought back from the edit log.${dirty ? " Changes not saved here are dropped." : ""}`, "Remove group", true);
    if (!ok) return;
    try {
      await api("/api/family/circle", { method: "POST", body: { circle: { id, remove: true } } });
      changed = true;
      toast("Group removed");
      await loadFamily().catch(() => {});
      dlg?.close("removed");
    } catch (e) { toast(e.message, { error: true }); }
  }

  /** Save sends every change at once; Cancel or Escape asks before dropping any. */
  async function beforeClose(value) {
    const c = changes();
    if (!c) return true;
    if (value !== true) return confirmDialog("Discard changes?", "Changes to this group will be lost.", "Discard", true);
    try {
      const r = await api("/api/family/circle", { method: "POST", body: c });
      changed = true;
      toast(r.changed ? "Group saved" : "Saved");
      if (c.people) await loadPeople({ fresh: true }).catch(() => {});
      await loadFamily().catch(() => {});
      return true;
    } catch (e) {
      toast(`Nothing was saved. ${e.message}`, { error: true });
      return false;
    }
  }

  draw();
  await dialog(g ? `Group: ${circleTitle(g)}` : "New group of friends or neighbours", body,
    [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }], { beforeClose, onOpen: (d) => { dlg = d; } });
  return changed;
}

/**
 * A group at a glance (anyone, view-only too): who is in it and whom it's tied to, each name a way into their family.
 * Editors get "Edit group…". Resolves true if the group was changed.
 */
export async function circleSheet(id, { canEdit = false } = {}) {
  const g = indexCircles(state.family).circles.get(id);
  if (!g) return false;
  const personName = nameOf;
  const link = (p) => h("a", { href: `#/people/family?focus=${p}`, onclick: () => document.querySelector("dialog.dlg[open]")?.close() }, personName(p));
  const body = h("div.circle-sheet",
    h("ul.family-list", g.members.map((m) => h("li", link(m.id), m.role ? h("span.muted", ` · ${m.role}`) : null))),
    g.ties.length ? h("p", h("b", "Tied to "), g.ties.map((t) => [t.member !== null ? `${personName(t.member)} → ` : "", link(t.person), t.household ? "'s household" : ""]).flatMap((a, i) => (i ? ["; ", ...a] : a))) : h("p.muted.small", "Not tied to anyone in the family."));
  const v = await dialog(circleTitle(g), body, canEdit ? [{ label: "Close", value: false }, { label: "Edit group…", value: true, primary: true }] : [{ label: "Close", value: false }]);
  return v === true ? editCircleDialog(id) : false;
}
