// Admin → Family tree: import a GEDCOM file (MyHeritage, Ancestry, …), match its people to the site's, and undo an import.
// The file is read here in the browser (lib/gedcom.js); only the chosen people and links go to the server, in chunks.
import { api, state, loadPeople, matchPeople, untilDone } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo } from "./ui.js";
import { decodeGedcom, parseGedcom, nearby, suggestMatches, sourceTag } from "./lib/gedcom.js";

const CHUNK = 25, PAGE = 100;

export async function renderFamilyAdmin(body) {
  await loadPeople();
  const picker = h("input", { type: "file", accept: ".ged,.gedcom,text/plain", onchange: () => picker.files[0] && read(picker.files[0]) });
  const work = h("div");
  const past = h("section.card");
  clear(body,
    h("section.card", h("h2", "Import a family tree"),
      h("p.muted", "Export your tree as a GEDCOM file (.ged) and choose it here. On MyHeritage: Family tree → Manage trees → Export to GEDCOM. On Ancestry: Trees → Tree settings → Export tree. Photos aren't imported, only people, dates and how they're related."),
      h("p.muted", "Nothing is saved until you press Import, and a whole import can be undone below."),
      picker),
    work, past);
  drawPast();

  async function drawPast() {
    let list;
    try { list = await api("/api/admin/family/imports"); } catch (e) { clear(past, h("p.error", e.message)); return; }
    clear(past, h("h2", "Past imports"), list.length ? h("ul.import-list", list.map((i) => h("li",
      h("span", `${timeAgo(i.at)} by ${i.who || "the admin"}: ${i.people} ${i.people === 1 ? "person" : "people"} added, ${i.links} link${i.links === 1 ? "" : "s"}`),
      i.live ? h("button", { type: "button", onclick: () => undo(i) }, "Undo this import") : h("small.muted", " · undone")))) : h("p.muted", "None yet."));
  }
  async function undo(i) {
    if (!await confirmDialog("Undo this import?", `The ${i.people} people it added are removed (with their links), and the links it made between existing people are taken away. Dates it filled in are cleared. Changes made by hand since are kept.`, "Undo import", true)) return;
    try { await untilDone("/api/admin/family/import/undo", { batch: i.batch }); await loadPeople({ fresh: true }); state.family = null; toast("Import undone"); drawPast(); }
    catch (e) { toast(e.message, { error: true }); }
  }

  async function read(file) {
    clear(work, h("section.card", h("p.muted", `Reading ${file.name}…`)));
    let g, refs;
    try {
      const { text, encoding } = decodeGedcom(new Uint8Array(await file.arrayBuffer()));
      g = parseGedcom(text);
      if (encoding !== "UTF-8") g.warnings.push(`The file isn't UTF-8; it was read as ${encoding}. Check accented names.`);
      refs = new Map((await api("/api/admin/family/refs")).map(([id, ref]) => [ref, id]));
    } catch (e) { clear(work, h("section.card", h("p.error", e.message))); return; }
    if (!g.people.length) { clear(work, h("section.card", h("p.error", "No people found in that file. Is it a GEDCOM (.ged) export?"))); return; }
    review(file.name, g, refs);
  }

  function review(fileName, g, refs) {
    const tag = sourceTag(g.source);
    const site = state.people.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, n: p.n }));
    const byRef = new Map(g.people.map((p) => [p.ref, p]));
    const sugg = new Map(g.people.map((p) => [p.ref, suggestMatches(p, site, refs, tag)]));
    // A first-name guess that two people in the file both make (a father and son both "Arthur") is left to the admin.
    const guessed = new Map();
    for (const s of sugg.values()) if (s.guess) guessed.set(s.pick, (guessed.get(s.pick) || 0) + 1);
    for (const s of sugg.values()) if (s.guess && guessed.get(s.pick) > 1) { s.pick = null; s.guess = false; }
    const chosen = new Map(); // ref -> { mode: 'match', id } | { mode: 'new' } | { mode: 'skip' }: the admin's own choices
    const parentsOf = new Map();
    for (const l of g.links) if (l.kind === "parent") { if (!parentsOf.has(l.b)) parentsOf.set(l.b, []); parentsOf.get(l.b).push(l.a); }
    let scope = "near", page = 0;

    const matchedRefs = () => g.people.filter((p) => decide(p.ref, true).mode === "match").map((p) => p.ref);
    let inScope = new Set();
    function decide(ref, ignoreScope = false) {
      if (chosen.has(ref)) return chosen.get(ref);
      const pick = sugg.get(ref).pick;
      if (pick) return { mode: "match", id: pick, guess: sugg.get(ref).guess };
      if (ignoreScope) return { mode: "new" };
      return scope === "all" || inScope.has(ref) ? { mode: "new" } : { mode: "skip" };
    }
    const recompute = () => { inScope = scope === "near" ? nearby(g.links, matchedRefs(), 2) : scope === "matched" ? new Set(matchedRefs()) : new Set(g.people.map((p) => p.ref)); };

    const filter = h("input", { type: "search", placeholder: "Find someone in the file", oninput: () => { page = 0; draw(); } });
    const show = h("select", { onchange: () => { page = 0; draw(); } }, [["all", "Everyone"], ["match", "Linked to someone here"], ["guess", "Guessed from a first name"], ["new", "Added as new"], ["skip", "Left out"], ["offer", "Has possible matches, not linked"]].map(([v, l]) => h("option", { value: v }, l)));
    const scopeSel = h("select", { onchange: () => { scope = scopeSel.value; recompute(); draw(); } },
      h("option", { value: "near" }, "People linked to someone here, and their family up to two steps away"),
      h("option", { value: "matched" }, "Only people linked to someone here"),
      h("option", { value: "all" }, "Everyone in the file"));
    const summary = h("p"), rows = h("tbody"), pager = h("div.row-buttons");
    const go = h("button.primary", { type: "button", onclick: () => run() }, "Import");
    const table = h("div.scroll", h("table.devices.import-table", h("thead", h("tr", h("th", "In the file"), h("th", "On this site"))), rows));
    clear(work, h("section.card",
      h("h2", fileName),
      h("p.muted", `${g.source || "Unknown program"}${g.version ? `, GEDCOM ${g.version}` : ""}: ${g.people.length} people, ${g.families.length} families, ${g.links.length} links.`),
      g.warnings.map((w) => h("p.warn", w)),
      h("label.field", h("span.lbl", "Who to bring in"), scopeSel),
      h("p.muted", "Linking someone to a person already here joins them up; everyone else in scope is added as a new person with no photo yet, ready to tag when one turns up. Dates already typed in here are never overwritten."),
      h("div.row-buttons", filter, show), table, pager, summary, h("div.row-buttons", go)));

    function label(p) {
      const life = p.born || p.died ? ` (${p.born || "?"} – ${p.died || ""})`.replace(" – )", ")") : "";
      const par = (parentsOf.get(p.ref) || []).map((r) => byRef.get(r)?.name).filter(Boolean);
      return [h("strong", p.name), life, par.length ? h("br") : null, par.length ? h("small.muted", `child of ${par.join(" & ")}`) : null,
        p.aliases.length ? h("br") : null, p.aliases.length ? h("small.muted", `also ${p.aliases.join(", ")}`) : null];
    }
    function choice(p) {
      const d = decide(p.ref), s = sugg.get(p.ref);
      const sel = h("select", { onchange: async () => {
        const v = sel.value;
        if (v === "other") {
          const id = await findPerson(p.name);
          if (id) chosen.set(p.ref, { mode: "match", id });
        } else chosen.set(p.ref, v === "new" ? { mode: "new" } : v === "skip" ? { mode: "skip" } : { mode: "match", id: Number(v) });
        if (scope !== "all") recompute();
        draw();
      } });
      const opts = [h("option", { value: "skip", selected: d.mode === "skip" }, "Leave out"), h("option", { value: "new", selected: d.mode === "new" }, "Add as a new person")];
      const ids = new Set(s.candidates.map((c) => c.id));
      if (d.mode === "match" && !ids.has(d.id)) s.candidates.unshift({ id: d.id, why: "chosen" });
      for (const c of s.candidates) {
        const sp = state.people.find((x) => x.id === c.id);
        if (sp) opts.push(h("option", { value: String(c.id), selected: d.mode === "match" && d.id === c.id }, `Same as ${sp.name} (${sp.n} photo${sp.n === 1 ? "" : "s"}, ${c.why}${d.guess && d.id === c.id ? ": a guess, check" : ""})`));
      }
      opts.push(h("option", { value: "other" }, "Same as someone else here…"));
      sel.append(...opts);
      return sel;
    }
    function draw() {
      const q = filter.value.trim().toLowerCase();
      const list = g.people.filter((p) => {
        if (q && !`${p.name} ${p.aliases.join(" ")}`.toLowerCase().includes(q)) return false;
        const d = decide(p.ref);
        if (show.value === "offer") return d.mode !== "match" && sugg.get(p.ref).candidates.length;
        if (show.value === "guess") return d.mode === "match" && d.guess;
        return show.value === "all" || show.value === d.mode;
      });
      const pages = Math.max(1, Math.ceil(list.length / PAGE));
      page = Math.min(page, pages - 1);
      clear(rows, list.slice(page * PAGE, page * PAGE + PAGE).map((p) => h(`tr.${decide(p.ref).mode}${decide(p.ref).guess ? ".guess" : ""}`, h("td", label(p)), h("td", choice(p)))));
      clear(pager, pages > 1 ? [h("button", { type: "button", disabled: page === 0, onclick: () => { page--; draw(); } }, "Previous"),
        h("span.muted", `${page + 1} of ${pages} (${list.length} people)`),
        h("button", { type: "button", disabled: page >= pages - 1, onclick: () => { page++; draw(); } }, "Next")] : h("span.muted", `${list.length} people`));
      const p = plan();
      const twice = [...p.uses].filter(([, n]) => n > 1).map(([id]) => state.people.find((x) => x.id === id)?.name).filter(Boolean);
      clear(summary, `Import will link ${p.match} ${p.match === 1 ? "person" : "people"} to people already here, add ${p.add} new ${p.add === 1 ? "person" : "people"} with no photo, and make up to ${p.links.length} links. ${p.skip} left out.`,
        p.guesses ? h("span.warn", ` ${p.guesses} ${p.guesses === 1 ? "link is a guess" : "links are guesses"} from a first name alone: "Guessed from a first name" above lists them to check.`) : null,
        twice.length ? h("span.warn", ` More than one person in the file is linked to ${twice.join(", ")}: they'd become one person here.`) : null);
      go.disabled = !p.match && !p.add;
    }
    function plan() {
      let match = 0, add = 0, skip = 0, guesses = 0;
      const uses = new Map();
      const people = [];
      for (const p of g.people) {
        const d = decide(p.ref);
        if (d.mode === "skip") { skip++; continue; }
        d.mode === "match" ? match++ : add++;
        if (d.mode === "match") { uses.set(d.id, (uses.get(d.id) || 0) + 1); if (d.guess) guesses++; }
        people.push({ ref: p.ref, ...(d.mode === "match" ? { id: d.id } : { name: p.name, aliases: p.aliases.join(", ") }), born: p.born, died: p.died, sex: p.sex });
      }
      const kept = new Set(people.map((p) => p.ref));
      return { match, add, skip, guesses, uses, people, links: g.links.filter((l) => kept.has(l.a) && kept.has(l.b)) };
    }
    async function run() {
      const p = plan();
      if (!await confirmDialog("Import this tree?", `${p.match} linked to people already here, ${p.add} added with no photo, up to ${p.links.length} links. You can undo the whole import afterwards.`, "Import")) return;
      const batch = `ged-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      go.disabled = true;
      const ids = {}, skipped = [];
      let made = 0;
      try {
        for (let i = 0; i < p.people.length; i += CHUNK) {
          summary.textContent = `Saving people: ${i} of ${p.people.length}…`;
          Object.assign(ids, (await api("/api/admin/family/import/people", { method: "POST", body: { batch, tag, people: p.people.slice(i, i + CHUNK) } })).ids);
        }
        const links = p.links.map((l) => ({ ...l, a: ids[l.a], b: ids[l.b] })).filter((l) => l.a && l.b && l.a !== l.b);
        for (let i = 0; i < links.length; i += CHUNK) {
          summary.textContent = `Saving links: ${i} of ${links.length}…`;
          const r = await api("/api/admin/family/import/links", { method: "POST", body: { batch, links: links.slice(i, i + CHUNK) } });
          made += r.changed;
          skipped.push(...r.skipped);
        }
      } catch (e) {
        toast(`${e.message}. What was saved so far can be undone below.`, { error: true });
        drawPast();
        go.disabled = false;
        return;
      }
      await loadPeople({ fresh: true }); state.family = null;
      const name = (id) => state.people.find((x) => x.id === id)?.name || `#${id}`;
      clear(work, h("section.card", h("h2", "Imported"),
        h("p", `${p.match} linked, ${p.add} added, ${made} links made.`),
        skipped.length ? [h("p.warn", `${skipped.length} link${skipped.length === 1 ? " was" : "s were"} left out:`),
          h("ul", skipped.slice(0, 50).map((s) => h("li", `${name(s.a)} → ${name(s.b)} (${s.kind}): ${s.why}`)))] : null));
      drawPast();
    }
    recompute();
    draw();
  }
}

/** Pick someone already on the site by typing their name. Resolves their id, or null. */
async function findPerson(start) {
  const input = h("input", { type: "search", value: start.split(" ")[0], placeholder: "Name" });
  const list = h("div.find-list");
  let picked = null, dlg = null;
  const draw = () => clear(list, matchPeople(input.value).map((p) => h("button", { type: "button", onclick: () => { picked = p.id; dlg?.close("ok"); } }, `${p.name} (${p.n} photo${p.n === 1 ? "" : "s"})`)));
  input.addEventListener("input", draw);
  draw();
  await dialog("Same as who?", h("div", input, list), [{ label: "Cancel", value: false }], { onOpen: (d) => { dlg = d; input.focus(); } });
  return picked;
}
