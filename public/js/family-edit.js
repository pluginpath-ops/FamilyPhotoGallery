// "Edit family…": one person's parents, partners, children and friends, each changed or removed in place, and new
// ones added from the people already here or as a new person with no photo yet. Every change is a normal edit (the
// edit log, revert, and the browser's approval mode apply). Used by the Family page and the Edit person dialog.
import { api, state, loadPeople, loadFamily, matchPeople, personName } from "./api.js";
import { h, clear, toast, dialog } from "./ui.js";
import { indexLinks, parentsOf, SUBTYPES, parentLinkProblem } from "./lib/family.js";
import { partnersInOrder } from "./lib/tree.js";

const WORDS = {
  parent: { birth: "birth", adopted: "adopted", step: "step", foster: "foster" },
  partner: { married: "married", partner: "partners (not married)", former: "divorced or separated", widowed: "widowed" },
};

/** Resolves true if anything changed. Clicking a name in it moves the dialog on to that person's family. */
export async function editFamilyDialog(id) {
  await Promise.all([loadPeople(), loadFamily()]);
  let changed = false;
  const body = h("div.family-edit");
  const draw = () => {
    clear(body, sections());
    const t = body.closest("dialog")?.querySelector("h2");
    if (t) t.textContent = `${personName(id)}'s family`;
  };

  /** Resolves true if saved. */
  async function save(link, message) {
    let ok = false;
    try {
      await api("/api/family/links", { method: "POST", body: link });
      changed = ok = true;
      if (message) toast(message);
    } catch (e) { toast(e.message, { error: true }); }
    try { await loadFamily(); } catch {}
    draw();
    return ok;
  }

  function sections() {
    const ix = indexLinks(state.family.links);
    const rows = (map) => map.get(id) || [];
    const sub = (kind, link, onchange) => h("select", { "aria-label": "How", onchange: (e) => onchange(e.target.value) },
      SUBTYPES[kind].map((s) => h("option", { value: s, selected: s === (link.subtype || SUBTYPES[kind][0]) }, WORDS[kind][s])));
    const remove = (link, who, what) => h("button.x-btn", { type: "button", title: `Remove ${who} as ${what}`, "aria-label": `Remove ${who} as ${what}`,
      onclick: () => save({ kind: link.kind, a: link.a, b: link.b, remove: true }, `${who} is no longer ${what}`) }, "×");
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
          save({ kind: "parent", a: p, b: id, subtype: "birth" }, `${personName(p)} added as ${me}'s parent`);
        }) : null),
      h("section", head("Partners and spouses"),
        partners.map(({ id: p, link }) => h("div.fe-row", name(p), sub("partner", link, (v) => save(full(link, { subtype: v }))),
          remove(link, personName(p), `${me}'s partner`),
          h("div.fe-dates", field("From", link.start, (v) => save(full(link, { start: v }))),
            link.subtype === "former" || link.subtype === "widowed" || link.end ? field("Until", link.end, (v) => save(full(link, { end: v }))) : null))),
        picker("Add a partner or spouse", taken, (p) => save({ kind: "partner", a: id, b: p, subtype: "married" }, `${personName(p)} added as ${me}'s partner`))),
      h("section", head("Children", withWhom(ix)),
        children.map(({ id: c, link }) => h("div.fe-row", name(c), sub("parent", link, (v) => save(full(link, { subtype: v }))), remove(link, personName(c), `${me}'s child`))),
        picker("Add a child", taken, async (c) => {
          const other = Number(state.familyChildWith?.[id]) || null;
          for (const p of other ? [id, other] : [id]) {
            const problem = parentLinkProblem(ix, p, c);
            if (problem) { toast(`${personName(p)}: ${problem}`, { error: true }); return; }
          }
          // The other parent first; if that's refused, nothing is added (not a child with only one of the two).
          const had = other && parentsOf(ix, c).includes(other);
          if (other) {
            try { await api("/api/family/links", { method: "POST", body: { kind: "parent", a: other, b: c, subtype: "birth" } }); changed = true; }
            catch (e) { toast(`${personName(other)}: ${e.message}`, { error: true }); return; }
          }
          const ok = await save({ kind: "parent", a: id, b: c, subtype: "birth" }, `${personName(c)} added as the child of ${me}${other ? ` and ${personName(other)}` : ""}`);
          // This one refused after the other parent was added: take that back too, so it's both or neither.
          if (!ok && other && !had) { await api("/api/family/links", { method: "POST", body: { kind: "parent", a: other, b: c, remove: true } }).catch(() => {}); await loadFamily().catch(() => {}); draw(); }
        })),
      h("section", head("Friends"),
        friends.map(({ id: f, link }) => h("div.fe-row", name(f), field("As", link.label, (v) => save(full(link, { label: v })), "friend"), remove(link, personName(f), `${me}'s friend`))),
        picker("Add a friend", taken, (f) => save({ kind: "friend", a: id, b: f }, `${personName(f)} added as ${me}'s friend`))),
      h("p.muted.small", "Every change can be undone from the edit log."),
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

  draw();
  await dialog(`${personName(id)}'s family`, body, [{ label: "Done", value: true, primary: true }]);
  return changed;
}

