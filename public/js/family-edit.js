// "Edit family…": one person's parents, partners, children and friends, each changed or removed in place, and new
// ones added from the people already here or as a new person with no photo yet. Changes are kept in the dialog (shown
// straight away, checked against the parent rules as they're made) and sent together on Save, all or none: one save is
// one group in the edit log, undone together. Used by the Family page and the Edit person dialog.
import { api, state, loadPeople, loadFamily, matchPeople, personName } from "./api.js";
import { h, clear, toast, dialog, confirmDialog, icon } from "./ui.js";
import { indexLinks, SUBTYPES, parentLinkProblem, orderPair } from "./lib/family.js";
import { partnersInOrder } from "./lib/tree.js";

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
        parents.length < 2 ? picker("Add a parent", taken, (p) => {
          const problem = parentLinkProblem(ix, p, id);
          if (problem) { toast(problem, { error: true }); return; }
          save({ kind: "parent", a: p, b: id, subtype: "birth" });
        }) : null),
      h("section", head("Partners and spouses"),
        partners.map(({ id: p, link }) => h("div.fe-row", name(p), sub("partner", link, (v) => save(full(link, { subtype: v }))),
          remove(link, personName(p), `${me}'s partner`),
          h("div.fe-dates", field("From", link.start, (v) => save(full(link, { start: v }))),
            link.subtype === "former" || link.subtype === "widowed" || link.end ? field("Until", link.end, (v) => save(full(link, { end: v }))) : null))),
        picker("Add a partner or spouse", taken, (p) => save({ kind: "partner", a: id, b: p, subtype: "married" }))),
      h("section", head("Children", withWhom(ix)),
        children.map(({ id: c, link }) => h("div.fe-row", name(c), sub("parent", link, (v) => save(full(link, { subtype: v }))), remove(link, personName(c), `${me}'s child`))),
        picker("Add a child", taken, async (c) => {
          const other = Number(state.familyChildWith?.[id]) || null;
          for (const p of other ? [id, other] : [id]) {
            const problem = parentLinkProblem(ix, p, c);
            if (problem) { toast(`${personName(p)}: ${problem}`, { error: true }); return; }
          }
          // Both parents are saved together with everything else, so it's both or neither.
          if (other) stage({ kind: "parent", a: other, b: c, subtype: "birth" });
          save({ kind: "parent", a: id, b: c, subtype: "birth" });
        })),
      h("section", head("Friends"),
        friends.map(({ id: f, link }) => h("div.fe-row", name(f), field("As", link.label, (v) => save(full(link, { label: v })), "friend"), remove(link, personName(f), `${me}'s friend`))),
        picker("Add a friend", taken, (f) => save({ kind: "friend", a: id, b: f }))),
      h("p.muted.small.fe-status", pending.size
        ? `${pending.size} change${pending.size === 1 ? "" : "s"} not saved yet. Save keeps ${pending.size === 1 ? "it" : "them all"}; Cancel drops ${pending.size === 1 ? "it" : "them"}.`
        : "Changes are kept here until you save; one save can be undone from the edit log."),
    ];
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

  /** A search box: someone already here, or a new person with this name (no photo yet). */
  function picker(placeholder, taken, onpick) {
    const list = h("div.fe-results");
    const input = h("input", { type: "search", placeholder, autocomplete: "off", "aria-label": placeholder });
    const pick = async (pid) => { input.value = ""; clear(list); await onpick(pid); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); list.querySelector("button")?.click(); } });
    input.addEventListener("input", () => {
      const q = input.value.trim();
      if (!q) { clear(list); return; }
      const found = matchPeople(q).filter((p) => !taken.has(p.id));
      const exact = state.people.some((p) => p.name.toLowerCase() === q.toLowerCase());
      clear(list,
        found.map((p) => h("button", { type: "button", onclick: () => pick(p.id) }, p.name, h("small.muted", ` ${p.n} photo${p.n === 1 ? "" : "s"}`))),
        exact ? null : h("button.new", { type: "button", onclick: async () => {
          try {
            const r = await api("/api/people", { method: "POST", body: { name: q } });
            await loadPeople({ fresh: true });
            await pick(r.id);
          } catch (e) { toast(e.message, { error: true }); }
        } }, `+ Add “${q}” as a new person (no photo yet)`));
    });
    return h("div.fe-add", input, list);
  }

  /** Save sends every change at once; Cancel or Escape asks before dropping any. */
  async function beforeClose(value) {
    if (!pending.size) return true;
    if (value !== true) return confirmDialog("Discard changes?", `${pending.size} change${pending.size === 1 ? "" : "s"} to family links will be lost.`, "Discard", true);
    try {
      const r = await api("/api/family/links", { method: "POST", body: { links: [...pending.values()] } });
      changed = true;
      pending.clear();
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

