// "Edit family…": one person's parents, partners, children and friends, each changed or removed in place, and new
// ones added from the people already here or as a new person with no photo yet. Changes are kept in the dialog (shown
// straight away, checked against the parent rules as they're made) and sent together on Save, all or none: one save is
// one group in the edit log, undone together. A new person is made by that save too, never before it. Used by the Family page and the Edit person dialog.
import { api, state, loadPeople, loadFamily, personSuggestions, personName as nameOf } from "./api.js";
import { matchedName, foldName } from "./lib/pnames.js";
import { h, clear, toast, dialog, confirmDialog, icon, combobox } from "./ui.js";
import { indexLinks, SUBTYPES, parentLinkProblem, orderPair } from "./lib/family.js";
import { partnersInOrder } from "./lib/tree.js";
import { indexCircles, circlesFor, circleTitle } from "./lib/circles.js";
import { editCircleDialog } from "./circle-edit.js";

const WORDS = {
  parent: { birth: "birth", adopted: "adopted", step: "step", foster: "foster" },
  partner: { married: "married", partner: "partners (not married)", former: "divorced or separated", widowed: "widowed" },
};

const pairKey = (l) => { const [a, b] = orderPair(l.kind, Number(l.a), Number(l.b)); return `${l.kind}:${a}:${b}`; };
const norm = (v) => (v == null || String(v).trim() === "" ? null : String(v).trim());
const sameLink = (x, y) => !!x === !!y && (!x || (x.subtype || SUBTYPES[x.kind][0] || null) === (y.subtype || SUBTYPES[y.kind][0] || null)
  && norm(x.label) === norm(y.label) && norm(x.start) === norm(y.start) && norm(x.end) === norm(y.end));

/**
 * Resolves true if anything was saved. Clicking a name in it moves the dialog on to that person's family. `propose`:
 * links to start with as unsaved changes (a family suggestion's answer), checked against the parent rules like any
 * other; one that breaks them is left out with a message, and nothing is kept unless Save is pressed.
 */
export async function editFamilyDialog(id, { propose = [] } = {}) {
  await Promise.all([loadPeople(), loadFamily()]);
  let changed = false;
  /** Changes not saved yet, by pair: the link as it should be, or { kind, a, b, remove: true }. */
  const pending = new Map();
  // Someone named here for the first time isn't on the site until Save: a negative number stands in for their id meanwhile.
  const fresh = newPeople(), personName = fresh.name;
  const body = h("div.family-edit");
  const draw = () => {
    clear(body, sections());
    const t = body.closest("dialog")?.querySelector("h2");
    if (t) t.textContent = `${personName(id)}'s family`;
  };

  /** The saved links, each pair as it stands with the unsaved changes. */
  function working() {
    const base = state.family.links, out = [];
    const saved = new Map(base.map((r) => [pairKey({ kind: r[1], a: r[2], b: r[3] }), r]));
    for (const r of base) if (!pending.has(pairKey({ kind: r[1], a: r[2], b: r[3] }))) out.push(r);
    let n = 0;
    for (const [k, l] of pending) if (!l.remove) out.push([saved.get(k)?.[0] ?? `new${n++}`, l.kind, l.a, l.b, l.subtype ?? null, l.label ?? null, l.start ?? null, l.end ?? null]);
    return { rows: out, saved };
  }

  /** Keep a change for Save (dropping it if it puts the pair back as saved). */
  function stage(link) {
    const k = pairKey(link);
    const r = working().saved.get(k);
    const was = r ? { kind: r[1], subtype: r[4], label: r[5], start: r[6], end: r[7] } : null;
    if (sameLink(was, link.remove ? null : link)) pending.delete(k); else pending.set(k, link);
  }
  const save = (link) => { stage(link); draw(); };

  function sections() {
    const ix = indexLinks(working().rows);
    const rows = (map) => map.get(id) || [];
    const sub = (kind, link, onchange) => h("select", { "aria-label": "How", onchange: (e) => onchange(e.target.value) },
      SUBTYPES[kind].map((s) => h("option", { value: s, selected: s === (link.subtype || SUBTYPES[kind][0]) }, WORDS[kind][s])));
    const remove = (link, who, what) => h("button.x-btn", { type: "button", title: `Remove ${who} as ${what}`, "aria-label": `Remove ${who} as ${what}`,
      onclick: () => save({ kind: link.kind, a: link.a, b: link.b, remove: true }) }, icon("close"));
    const name = (x) => h("a", { href: `#/people/family?focus=${x}`, title: `Edit ${personName(x)}'s family`, onclick: (e) => { e.preventDefault(); id = x; draw(); body.closest(".dlg-body")?.scrollTo(0, 0); } }, personName(x));
    const head = (title, extra) => h("div.fe-head", h("h3", title), extra);
    const field = (label, value, onsave, placeholder) => {
      const input = h("input", { type: "text", value: value || "", placeholder, "aria-label": label, size: 12 });
      input.addEventListener("change", () => onsave(input.value.trim()));
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } }); // not the dialog's submit
      return h("label.inline", h("span", label), input);
    };
    const full = (link, extra) => ({ kind: link.kind, a: link.a, b: link.b, subtype: link.subtype, label: link.label, start: link.start, end: link.end, ...extra });

    const parents = rows(ix.parents);
    const partners = rows(ix.partners);
    const children = rows(ix.children);
    const friends = rows(ix.friends);
    const taken = new Set([id, ...parents.map((x) => x.id), ...partners.map((x) => x.id), ...children.map((x) => x.id), ...friends.map((x) => x.id)]);
    const me = personName(id);

    return [
      h("section", head("Parents", parents.length >= 2 ? h("span.muted.small", "Two parents · remove one to add another") : null),
        parents.map(({ id: p, link }) => h("div.fe-row", name(p), sub("parent", link, (v) => save(full(link, { subtype: v }))), remove(link, personName(p), `${me}'s parent`))),
        parents.length < 2 ? personPicker("Add a parent", taken, (p) => {
          const problem = parentLinkProblem(ix, p, id);
          if (problem) { toast(problem, { error: true }); return; }
          save({ kind: "parent", a: p, b: id, subtype: "birth" });
        }, fresh.add) : null),
      h("section", head("Partners and spouses"),
        partners.map(({ id: p, link }) => h("div.fe-row", name(p), sub("partner", link, (v) => save(full(link, { subtype: v }))),
          remove(link, personName(p), `${me}'s partner`),
          h("div.fe-dates", field("From", link.start, (v) => save(full(link, { start: v }))),
            link.subtype === "former" || link.subtype === "widowed" || link.end ? field("Until", link.end, (v) => save(full(link, { end: v }))) : null))),
        personPicker("Add a partner or spouse", taken, (p) => save({ kind: "partner", a: id, b: p, subtype: "married" }), fresh.add)),
      h("section", head("Children", withWhom(ix)),
        children.map(({ id: c, link }) => h("div.fe-row", name(c), sub("parent", link, (v) => save(full(link, { subtype: v }))), remove(link, personName(c), `${me}'s child`))),
        personPicker("Add a child", taken, async (c) => {
          const other = Number(state.familyChildWith?.[id]) || null;
          for (const p of other ? [id, other] : [id]) {
            const problem = parentLinkProblem(ix, p, c);
            if (problem) { toast(`${personName(p)}: ${problem}`, { error: true }); return; }
          }
          // Both parents are saved together with everything else, so it's both or neither.
          if (other) stage({ kind: "parent", a: other, b: c, subtype: "birth" });
          save({ kind: "parent", a: id, b: c, subtype: "birth" });
        }, fresh.add)),
      h("section", head("Friends", friends.length ? makeGroupButton() : null),
        friends.map(({ id: f, link }) => h("div.fe-row", name(f), field("As", link.label, (v) => save(full(link, { label: v })), "friend"), remove(link, personName(f), `${me}'s friend`))),
        personPicker("Add a friend", taken, (f) => save({ kind: "friend", a: id, b: f }), fresh.add)),
      groupsSection(),
      h("p.muted.small.fe-status", pending.size
        ? `${pending.size} change${pending.size === 1 ? "" : "s"} not saved yet. Save keeps ${pending.size === 1 ? "it" : "them all"}; Cancel drops ${pending.size === 1 ? "it" : "them"}.`
        : "Changes are kept here until you save; one save can be undone from the edit log."),
    ];
  }

  /**
   * Groups of friends and neighbours this person is in or tied to. They save on their own (their own dialog), so they
   * are opened only while nothing here is waiting to be saved.
   */
  function groupsSection() {
    const ix = indexLinks(state.family.links), cx = indexCircles(state.family);
    const mine = circlesFor(ix, cx, id);
    const busy = pending.size > 0, me = personName(id);
    const head = (title, extra) => h("div.fe-head", h("h3", title), extra);
    const why = (c) => {
      const role = cx.circles.get(c.circle).members.find((m) => m.id === id)?.role;
      return c.why === "member" ? role || "in the group" : c.why === "tied" ? "tied to them" : `through ${personName(c.via)}'s household`;
    };
    const others = [...cx.circles.values()].filter((g) => !g.members.some((m) => m.id === id));
    const add = combobox({
      options: [...others.map((g) => ({ value: String(g.id), label: circleTitle(g) })), { value: "new", label: "New group…" }],
      emptyLabel: "Add to a group…",
      ariaLabel: "Add to a group",
      disabled: busy,
      clearOnSelect: true,
      onchange: (e) => {
        const v = e.target.value;
        if (v) openGroup(v === "new" ? null : Number(v), { members: [id] });
      },
    });
    return h("section", head("Groups", busy ? h("span.muted.small", "Save or cancel the changes above first") : null),
      mine.map((c) => h("div.fe-row.ce-row", h("button.link.ce-open", { type: "button", disabled: busy, onclick: () => openGroup(c.circle) }, circleTitle(cx.circles.get(c.circle))),
        h("span.muted.small", why(c)),
        c.why === "member" ? h("button.x-btn", { type: "button", disabled: busy, title: `Remove ${me} from the group`, "aria-label": `Remove ${me} from the group`, onclick: () => leave(c.circle) }, icon("close")) : h("span"))),
      mine.length ? null : h("p.muted.small", "Neighbours, church, school friends: a group keeps several people together under one name."),
      h("div.fe-add", add));
  }
  /** "Make a group…" from this person's saved friends: the group tied to them, the friend links it replaces removed in the same save. */
  function makeGroupButton() {
    const saved = indexLinks(state.family.links).friends.get(id) || [];
    if (!saved.length) return null;
    const labels = saved.map((f) => f.link.label).filter(Boolean);
    const label = labels.sort((a, b) => labels.filter((x) => x === b).length - labels.filter((x) => x === a).length)[0] || "friends";
    return h("button.small", { type: "button", disabled: pending.size > 0, title: pending.size ? "Save or cancel the changes here first" : "Put these friends in one group, tied to them",
      onclick: () => openGroup(null, { label, members: saved.map((f) => f.id), ties: [{ person: id }], unfriend: saved.map((f) => [f.link.a, f.link.b]) }) }, "Make a group…");
  }
  async function openGroup(circleId, start) {
    if (await editCircleDialog(circleId, start)) { changed = true; await loadFamily().catch(() => {}); draw(); }
  }
  async function leave(circleId) {
    const me = personName(id);
    const g = indexCircles(state.family).circles.get(circleId);
    if (!(await confirmDialog(`Remove ${me} from “${circleTitle(g)}”?`, `${me}, their photos and their tags stay as they are. The edit log can bring it back.`, "Remove from group", true))) return;
    try {
      await api("/api/family/circle", { method: "POST", body: { circle: { id: circleId }, members: [{ person: id, remove: true }] } });
      changed = true;
      toast("Removed from the group");
      await loadFamily().catch(() => {});
      draw();
    } catch (e) { toast(e.message, { error: true }); }
  }

  /** For a new child: which partner they're with (remembered while the page is open). */
  function withWhom(ix) {
    const options = partnersInOrder(ix, id).filter((p) => p.link);
    if (!options.length) return null;
    state.familyChildWith ||= {};
    if (!(id in state.familyChildWith)) state.familyChildWith[id] = String(options.find((p) => p.link.subtype === "married")?.id ?? options[options.length - 1].id);
    return h("label.inline.fe-with", h("span", "New children are with"), h("select", { onchange: (e) => { state.familyChildWith[id] = e.target.value; } },
      options.map((p) => h("option", { value: String(p.id), selected: String(p.id) === state.familyChildWith[id] }, personName(p.id))),
      h("option", { value: "", selected: state.familyChildWith[id] === "" }, "nobody else here")));
  }

  /** Save sends every change at once; Cancel or Escape asks before dropping any. */
  async function beforeClose(value) {
    if (!pending.size) return true;
    if (value !== true) return confirmDialog("Discard changes?", `${pending.size} change${pending.size === 1 ? "" : "s"} to family links will be lost.`, "Discard", true);
    try {
      const r = await api("/api/family/links", { method: "POST", body: { links: [...pending.values()], people: fresh.used([...pending.values()].filter((l) => !l.remove).flatMap((l) => [l.a, l.b])) } });
      changed = true;
      pending.clear();
      if (fresh.any()) await loadPeople({ fresh: true }).catch(() => {});
      toast(r.changed ? `Saved ${r.changed} change${r.changed === 1 ? "" : "s"}` : "Saved");
      await loadFamily().catch(() => {});
      return true;
    } catch (e) {
      toast(`Nothing was saved. ${e.message}`, { error: true });
      return false;
    }
  }

  for (const l of propose) {
    const problem = l.kind === "parent" && !l.remove ? parentLinkProblem(indexLinks(working().rows), l.a, l.b) : null;
    if (problem) toast(`${personName(l.a)} and ${personName(l.b)}: ${problem}`, { error: true }); else stage(l);
  }
  draw();
  await dialog(`${personName(id)}'s family`, body, [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }], { beforeClose });
  return changed;
}

/**
 * People named for the first time in a dialog that saves everything together. add(name) gives the negative number that stands in for
 * their id (the same one for the same name), name(id) is anyone's name, used(ids) lists those among `ids` for the request
 * ({ ref, name }; src/newpeople.js makes them): someone added and taken out again is never made.
 */
export function newPeople() {
  const names = new Map();
  return {
    add(name) {
      for (const [ref, n] of names) if (foldName(n) === foldName(name)) return ref;
      const ref = -1 - names.size;
      names.set(ref, name);
      return ref;
    },
    name: (id) => names.get(id) ?? nameOf(id),
    used: (ids) => [...names].filter(([ref]) => ids.includes(ref)).map(([ref, name]) => ({ ref, name })),
    any: () => names.size > 0,
  };
}

/** A search box: someone already here, or a new person with this name (no photo yet), whom `add(name)` gives a stand-in id until Save. */
export function personPicker(placeholder, taken, onpick, add) {
  const list = h("div.fe-results");
  const input = h("input", { type: "search", placeholder, autocomplete: "off", "aria-label": placeholder });
  const pick = async (pid) => { input.value = ""; clear(list); await onpick(pid); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); list.querySelector("button")?.click(); } });
  input.addEventListener("input", () => {
    const q = input.value.trim();
    if (!q) { clear(list); return; }
    const found = personSuggestions(q, { without: taken, create: true, hint: (p) => `${p.n} photo${p.n === 1 ? "" : "s"}${matchedName(p, q) ? ` · ${matchedName(p, q)}` : ""}` });
    clear(list,
      found.map((it) => !it.create ? h("button", { type: "button", onclick: () => pick(it.id) }, it.label, h("small.muted", ` ${it.hint}`)) : h("button.new", { type: "button", onclick: () => pick(add(it.create)) }, `+ Add “${it.create}” as a new person (no photo yet)`)));
  });
  return h("div.fe-add", input, list);
}
