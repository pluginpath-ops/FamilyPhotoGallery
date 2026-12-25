// People page: everyone with a cover photo and count; rename, aliases, merge (the admin or a trusted uploader: canFix).
import { api, state, loadPeople, loadFacets, loadFamily, imgUrl, untilDone, personSuggestions, personName } from "./api.js";
import { editFamilyDialog } from "./family-edit.js";
import { peopleViews } from "./family-page.js";
import { indexLinks, parentsOf, childrenOf, siblingsOf } from "./lib/family.js";
import { h, clear, dialog, toast, confirmDialog, chipInput, pickerField, removeX, icon } from "./ui.js";
import { nameHaystack, foldName, KINDS, cleanOthers, othersFromAliases, nameLine, matchedName } from "./lib/pnames.js";
import { nameLikeness, possibleDuplicates } from "./lib/names.js";
import { canFix, canManage, canSeeTree, TRUSTED_ONLY } from "./lib/manage-tabs.js";
import { reviewGroup, scanAll, onScanProgress, regroupNow, canRegroup, choosePicture, recheckAll } from "./faces.js";
import { groupsSection, groupDialog } from "./collections.js";
import { syncFromBoard } from "./provisional.js";
import { segmented } from "./lib/rows.js";
import { NO_ONE, NO_ONE_NAME } from "./lib/noone.js";

export async function renderPeoplePage(root) {
  const grid = h("div.people-grid", h("p.muted", "Loading…"));
  const filter = h("input.search-people", { type: "search", placeholder: "Find a person", oninput: () => draw() });
  const facesEl = h("section.faces-sec");
  // "Pick several": tap people, then see the photos they're all in together.
  const picked = [];
  let picking = false;
  const pickBtn = h("button", { type: "button", onclick: () => { picking = !picking; picked.length = 0; draw(); } });
  const pickBar = h("div.people-pick-bar", { hidden: true });
  const leadersBtn = state.me.viewer ? null : h("button", { type: "button", onclick: leaderboardDialog }, icon("star"), "Leaderboard");
  const groupsEl = groupsSection();
  const canMerge = canFix(state.me); // the admin or a trusted uploader (warm-up makes every trusted browser one); the server checks too
  let dupesEl = null;
  clear(root, h("div.page.wide", h("div.page-head", h("h1", "People"), peopleViews("pictures"), filter, pickBtn, leadersBtn), pickBar, groupsEl, facesEl, grid));
  await Promise.all([loadPeople(), loadFacets().catch(() => {})]); // the counts say how many photos have no one to name
  // Someone with a view-only link sees "About" only under people whose biography they may read.
  const aboutIds = state.me.viewer ? new Set((await api("/api/bios/ids").catch(() => ({ ids: [] }))).ids) : null;
  if (canMerge) { dupesEl = duplicatesSection(() => draw()); facesEl.before(dupesEl); }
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
    const list = state.people.filter((p) => !q || nameHaystack(p).includes(foldName(q)));
    // "No one to name" comes last: not a person (no About or Edit, and not to be picked), only the way back to those photos.
    const none = !picking && !state.me.viewer && (!q || foldName(NO_ONE_NAME).includes(foldName(q))) && state.facets.no_one > 0 ? noOneCard(state.facets.no_one) : null;
    clear(grid, list.map(card), none, list.length || none ? null : h("p.muted", state.people.length ? "Nobody matches." : state.me.viewer ? "No people yet." : "No people yet. Open a photo and add who's in it."));
  }
  function noOneCard(n) {
    return h("div.person.no-one-tile", h("a.person-link", { href: `#/?person=${NO_ONE}` },
      h("div.avatar", h("span", icon("photos"))), h("strong", NO_ONE_NAME), h("small", `${n} photo${n === 1 ? "" : "s"}`)));
  }
  // The small line after the photo count, where "aka" has always been: for a trusted browser the full name at birth (when it differs)
  // and the other names ("Born Susan B. Palmer · also Johnson (married), Susie"); for everyone else the Also known as names, as before.
  const cardNames = (p) => { const t = p.others || p.birth_name !== undefined ? nameLine(p) : ""; return t ? ` · ${t}` : p.aliases ? ` · aka ${p.aliases}` : ""; };
  function card(p) {
    const on = picked.includes(p.id);
    const inner = [
      h("div.avatar", p.cover ? h("img", { src: imgUrl(p.cover), loading: "lazy", alt: "" }) : h("span", p.name[0])),
      h("strong", p.name),
      h("small", `${p.n} photo${p.n === 1 ? "" : "s"}${cardNames(p)}`)];
    if (picking) return h(`div.person${on ? ".picked" : ""}`,
      h("button.person-link", { type: "button", "aria-pressed": String(on), onclick: () => { on ? picked.splice(picked.indexOf(p.id), 1) : picked.push(p.id); draw(); } }, inner));
    return h("div.person",
      h("a.person-link", { href: `#/?person=${p.id}` }, inner),
      state.me.viewer && !aboutIds.has(p.id) ? null : h("span.person-links",
        h("a.link", { href: `#/people/${p.id}/about`, title: `What's written about ${p.name}` }, "About"),
        state.me.viewer ? null : h("button.link", { type: "button", onclick: () => editPerson(p).then(() => { draw(); dupesEl?.refresh(); }) }, "Edit")));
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
        h("button.link", { type: "button", onclick: () => scanAll() }, "Find faces now"), " (runs on this device; keep the tab open)")
    : null;
  const recheckNote = data.recheck && canFix(state.me) && !batch
    ? h("p.muted", `${data.recheck} photo${data.recheck === 1 ? " was" : "s were"} turned since faces were found in them. `,
        h("button.link", { type: "button", onclick: async () => { if (await recheckAll()) { await loadPeople({ fresh: true }); onNamed(); drawFaces(el, onNamed, { batch }); } } }, "Re-check faces"),
        " (about a minute the first time; keep the tab open)")
    : null;
  if (!data.groups.length) { clear(el, scanNote, recheckNote, batch ? h("p.muted", "No faces left to name in this upload.") : null); return; }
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
      : "Similar faces are grouped. Name a group once and the person is added to all those photos.")), scanNote, recheckNote, list, more);
}

/** Who has helped most (a "Treat as one person" group counts as one; the server marks your own rows `you`). */
export async function leaderboardDialog() {
  const boards = h("div.leaders");

  const board = (title, hint, rows, valKey = "n", opts = {}) => {
    const top = Math.max(1, ...rows.map((r) => r[valKey] || 0));
    return h("section.leader",
      h("h3", title, " ", h("small.muted", hint)),
      rows.length ? h("ol", rows.map((r, i) => {
        const isYou = !!r.you;
        const streak = opts.streaks && r.streak_len >= 1
          ? h("span.streak-badge", { title: r.qualifies_this_week ? `${r.streak_len}-week streak (+${r.streak_bonus} bonus)` : `${r.streak_len}-week streak (hit ${opts.threshold} pts this week to keep it)` }, `🔥 ${r.streak_len}`)
          : null;
        const whoName = h("span.who-name", {
          title: r.name,
          onclick: (e) => {
            const el = e.currentTarget;
            if (el.scrollWidth <= el.clientWidth) return;
            const host = el.closest("dialog") || document.body;
            host.querySelectorAll(".name-tip").forEach((n) => n.remove());
            const tip = h("div.name-tip", { role: "status" }, r.name);
            host.appendChild(tip);
            const er = el.getBoundingClientRect();
            const hr = host.getBoundingClientRect();
            tip.style.left = `${Math.max(8, Math.min(er.left - hr.left, hr.width - tip.offsetWidth - 8))}px`;
            tip.style.top = `${Math.max(8, er.top - hr.top - tip.offsetHeight - 6)}px`;
            setTimeout(() => tip.remove(), 2500);
          },
        }, r.name);
        return h(`li${isYou ? ".you" : ""}`,
          h("span.rank", ["🥇", "🥈", "🥉"][i] || `${i + 1}`),
          h("span.who", { title: r.name }, whoName, streak),
          h("span.bar", h("span", { style: { width: `${Math.max(2, (100 * (r[valKey] || 0)) / top)}%` } })),
          h("b", (r[valKey] || 0).toLocaleString()));
      }))
        : h("p.muted", "Nobody yet."));
  };

  const render = async (range) => {
    let data;
    try { data = await api(`/api/leaderboard?range=${range}`); } catch (e) { toast(e.message, { error: true }); return false; } // the choice goes back
    syncFromBoard(data);
    const rules = data.rules || {};
    const threshold = data.streak_threshold || 100;
    const mine = data.me;
    const myWeek = mine?.week_points || 0;
    const remaining = Math.max(0, threshold - myWeek);
    const progress = range === "week"
      ? h("p.muted.leader-progress", remaining > 0
          ? `Your week: ${myWeek.toLocaleString()} / ${threshold} pts (${remaining} more for a streak week).`
          : `You hit ${myWeek.toLocaleString()} pts this week — streak secured!${mine?.streak_bonus ? ` (+${mine.streak_bonus} bonus)` : ""}`)
      : null;
    const legend = h("details.leader-rules",
      h("summary", "How points work"),
      h("ul.muted",
        h("li", `Name or pin a person: ${rules.name ?? 10} pts, once per face or photo (+${rules.firstPhoto ?? 100} bonus if they had no photos yet)`),
        h("li", `Fill in a date, place, caption or tag: ${rules.detail ?? 6} pts (${rules.correct ?? 1} for changing one), once per photo`),
        h("li", `Answer someone else's question: ${rules.answer ?? 20} pts`),
        h("li", `Write a story or album about-text: ${rules.story ?? 20} pts`),
        h("li", `Upload an old photo (once dated): +${rules.agePerDecade ?? 10} pts per decade old`),
        h("li", `Confirm / vouch (cap ${rules.confirmCapPerDay ?? 50}/day): ${rules.confirm ?? 1} pt`),
        h("li", `Bounty albums: ${rules.bountyMultiplier ?? 2}× points on edits, names and answers`),
        h("li", `Weekly streak (${threshold}+ pts/wk): +${rules.streakStep ?? 20} per consecutive week, capped at +${rules.streakCap ?? 60}`),
        h("li", "Past weeks stay open for 1 week so reverts and new dates still count before freezing.")));

    boards.replaceChildren(...[
      progress,
      board("Points", range === "week" ? `this week (since ${data.week_start})` : "all time (incl. streak bonuses)", data.scores || [], "points", { streaks: true, threshold }),
      board("Faces", "named or pinned", data.faces || []),
      board("Details", "dates, places, captions and tags", data.details || []),
      board("Uploads", "photos uploaded", data.uploads || []),
      board("Stories", "published stories & album notes", data.stories || []),
      legend,
    ].filter(Boolean));
  };

  await render("week");
  const period = segmented({ options: [["week", "This week"], ["all", "All time"]], value: "week", label: "Points for", onChange: render });
  await dialog("Leaderboard", h("div.leaders", period, boards), [{ label: "Close", value: true }], { backdropClose: true });
}

/**
 * Rename someone, or change their aliases, picture, or merge/delete them. Used from the People page, a named face's
 * dialog and the person filter chip. `p` is a row of state.people. Resolves true if anything changed.
 */
export async function editPerson(p) {
  // Asked for each time, names and all: the copy in this page may be without them, or from before someone else's change. If they
  // can't be had it doesn't open, since empty boxes would look like the truth.
  let life;
  try { life = await api(`/api/people/${p.id}/life`); } catch { toast("Couldn't load their details. Try again.", { error: true }); return false; }
  p = { ...(state.people.find((x) => x.id === p.id) || p), ...("birth_name" in life ? { birth_name: life.birth_name, others: life.others } : {}) };
  // A new name keeps the old one as an alias (so searches for it still work), unless only case or spacing changed.
  const renamed = () => squash(name.value) && squash(name.value) !== squash(p.name);
  const renameHint = h("p.muted", { hidden: true }, "The old name is kept under More names (Also known as), so searches for it still work; remove it there if it was just a typo.");
  const name = h("input", { type: "text", value: p.name, oninput: () => { renameHint.hidden = !renamed(); } });
  const names = namesEditor(p);
  const tree = canSeeTree(state.me); // who is related to whom is for trusted browsers; everyone else gets this one person's dates only
  if (tree) try { await loadFamily(); } catch {}
  const mine = [p.id, life.born ?? null, life.died ?? null, life.sex ?? null, life.in_tree ?? 1];
  const born = h("input", { type: "text", value: mine[1] || "", placeholder: "e.g. 1890, about 1890, before 1900", disabled: !tree });
  const died = h("input", { type: "text", value: mine[2] || "", placeholder: "Leave blank if living", disabled: !tree });
  const sex = h("select", h("option", { value: "" }, "—"), h("option", { value: "F", selected: mine[3] === "F" }, "Female (mother, daughter…)"), h("option", { value: "M", selected: mine[3] === "M" }, "Male (father, son…)"));
  const inTree = h("input", { type: "checkbox", checked: mine[4] !== 0 });
  // What Save sends: only what is different from what was shown, so nothing is written over that wasn't touched here.
  const now = () => ({ name: name.value, birth_name: names.birth.value, other_names: names.value(), sex: sex.value || null, in_tree: inTree.checked, ...(tree ? { born: born.value, died: died.value } : {}) });
  const shown = now();
  const buttons = [];
  if (state.me.is_admin || state.me.status === "trusted") buttons.push({ label: "Delete…", value: "delete", danger: true });
  if (canFix(state.me)) buttons.push({ label: "Merge into…", value: "merge" });
  // An untrusted uploader is told why there is no Merge, in the same words as Manage; other members see nothing.
  const mergeNote = !canFix(state.me) && canManage(state.me) ? h("p.muted.merge-note", `Merging people: ${TRUSTED_ONLY}`) : null;
  buttons.push({ label: "Cancel", value: false }, { label: "Save", value: true, primary: true });
  let dlg = null;
  const r = await dialog(`Edit ${p.name}`, h("div",
    h("div.field.cover-row", h("span.lbl", "Picture"),
      h("span.cover-now", h("span.avatar.small", p.cover ? h("img", { src: imgUrl(p.cover), alt: "" }) : h("span", p.name[0])),
        h("button", { type: "button", onclick: () => dlg?.close("picture") }, "Choose picture…"))),
    h("label.field", h("span.lbl", "Display name"), name), renameHint,
    h("label.field", h("span.lbl", "Full name at birth"), names.birth, h("small.muted", "Optional. One box, however you like: “Susan B. Palmer”.")),
    names.more,
    h("div.family-grid", h("label.field", h("span.lbl", "Born"), born), h("label.field", h("span.lbl", "Died"), died)),
    !tree ? h("small.muted", "Birth and death dates can only be changed from trusted devices.") : null,
    h("label.field", h("span.lbl", "Sex"), sex),
    h("label.tree-check", inTree, " Part of the family tree ", h("small.muted", "(untick for pets, animals or places tagged like people)")),
    tree ? familyList(p.id, () => dlg?.close("family")) : null, mergeNote), [...buttons, { label: "Picture", value: "picture", hidden: true }, { label: "Family", value: "family", hidden: true }],
    { check: (v) => (v === true && !name.value.trim() ? ["A person needs a name", name] : null),
      onOpen: (d) => { dlg = d; for (const v of ["picture", "family"]) d.querySelector(`.dlg-actions button[value="${v}"]`).hidden = true; } });
  if (r === "picture") return choosePicture(p);
  if (r === "family") return editFamilyDialog(p.id);
  if (r === "merge") return mergePerson(p);
  if (r === "delete") return deletePerson(p);
  if (!r) return false;
  const filled = now(), others = filled.other_names;
  const old = p.name.trim().replace(/\s+/g, " ");
  if (renamed() && !others.some((o) => foldName(o.n) === foldName(old))) others.push({ n: old, k: "aka" });
  try {
    const changed = Object.fromEntries(Object.entries(filled).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(shown[k])));
    if (Object.keys(changed).length) await api(`/api/people/${p.id}`, { method: "POST", body: changed });
    await loadPeople();
    toast("Saved");
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}
/**
 * The names part of Edit person: the "Full name at birth" box, and "More names" (closed unless asked) with one row per other name:
 * free text, a small kind picker and a remove button, plus "Add a name". Rows are added and removed in place, so a box never
 * loses focus. value() reads the rows as [{ n, k }]; the server drops empty ones.
 */
function namesEditor(p) {
  const birth = h("input", { type: "text", value: p.birth_name || "", placeholder: "Optional", autocomplete: "off" });
  const rows = h("div.name-rows");
  const count = h("span.muted");
  const sync = () => { const n = rows.children.length; count.textContent = n ? ` (${n})` : ""; };
  const add = (o = { n: "", k: "married" }, focus = false) => {
    const input = h("input", { type: "text", value: o.n, "aria-label": "Name", placeholder: "e.g. Johnson", autocomplete: "off" });
    const kind = h("select", { "aria-label": "Kind of name" }, KINDS.map(([k, label]) => h("option", { value: k, selected: k === o.k }, label)));
    const row = h("div.name-row", input, kind, removeX("Remove this name", () => { row.remove(); sync(); }));
    rows.append(row); sync();
    if (focus) input.focus();
  };
  for (const o of p.others || othersFromAliases(p.aliases)) add(o);
  const more = h("details.more-names", { open: false },
    h("summary", "More names", count),
    h("p.muted", "Married name, nickname, another spelling. A last name alone is fine. Searching for any of them finds this person."),
    rows, h("button.name-add", { type: "button", onclick: () => add(undefined, true) }, "+ Add a name"));
  return { birth, more, value: () => cleanOthers([...rows.children].map((r) => ({ n: r.querySelector("input").value, k: r.querySelector("select").value }))) };
}
/** Who someone is related to, from the family tree, with "Edit family…" (onEdit) and a way to the Family page. */
function familyList(id, onEdit) {
  const ix = indexLinks(state.family?.links || []);
  const named = (ids) => ids.map((x) => h("a", { href: `#/?person=${x}` }, personName(x))).flatMap((a, i) => (i ? [", ", a] : [a]));
  const partners = (ix.partners.get(id) || []).map(({ id: x, link }) => [h("a", { href: `#/?person=${x}` }, personName(x)), link.subtype && link.subtype !== "married" ? ` (${link.subtype === "former" ? "former" : link.subtype})` : ""]);
  const friends = (ix.friends.get(id) || []).map(({ id: x, link }) => [h("a", { href: `#/?person=${x}` }, personName(x)), link.label ? ` (${link.label})` : ""]);
  const { full, half } = siblingsOf(ix, id);
  const rows = [["Parents", named(parentsOf(ix, id))], ["Partners", partners.flatMap((x, i) => (i ? [", ", ...x] : x))], ["Children", named(childrenOf(ix, id))],
    ["Siblings", named(full)], ["Half-siblings", named(half)], ["Friends", friends.flatMap((x, i) => (i ? [", ", ...x] : x))]].filter(([, v]) => v.length);
  const actions = h("div.row-buttons",
    onEdit ? h("button", { type: "button", onclick: onEdit }, "Edit family…") : null,
    h("a", { href: `#/people/family?focus=${id}`, onclick: () => document.querySelector("dialog.dlg[open]")?.close() }, "See on the family tree"));
  return h("div.field", h("span.lbl", "Family"), rows.length ? h("ul.family-list", rows.map(([k, v]) => h("li", h("b", k), v))) : h("small.muted", "No family links yet."), actions);
}

/** For "only differs by case or spacing": lower case, no spaces. */
const squash = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");

/** Merge p into someone else: type to find them, or tap one of the similar names offered. Resolves true if merged. */
async function mergePerson(p, preset = null) {
  const others = state.people.filter((x) => x.id !== p.id);
  let into = preset, okBtn = null, dlg = null;
  const target = h("p.merge-target");
  const show = () => {
    clear(target, into ? [`${p.name} → `, h("strong", into.name), ` (${into.n} photo${into.n === 1 ? "" : "s"})`] : h("span.muted", "Nobody picked yet."));
    if (okBtn) okBtn.disabled = !into;
  };
  const pick = (x) => { into = x; show(); };
  const picker = chipInput({ values: [], placeholder: "Type a name", onRemove: () => {},
    suggest: (q) => personSuggestions(q, { without: [p.id], hint: (x) => `${x.n} photo${x.n === 1 ? "" : "s"}${matchedName(x, q) ? ` · ${matchedName(x, q)}` : x.aliases ? ` · aka ${x.aliases}` : ""}` }),
    onAdd: (it) => pick(others.find((x) => x.id === it.id)) });
  const likely = others.filter((x) => nameLikeness(p, x)).sort((a, b) => b.n - a.n).slice(0, 6);
  const ok = await dialog(`Merge ${p.name}`, h("div",
    h("p", `Move all of ${p.name}'s photos and faces to another person. “${p.name}” becomes one of their aliases, so searching for it still works.`),
    likely.length ? h("div.merge-likely", h("span.lbl", "Similar names"), likely.map((x) => h("button", { type: "button", onclick: () => pick(x) }, `${x.name} (${x.n})`))) : null,
    pickerField("Merge into", picker),
    target),
    [{ label: "Cancel", value: false }, { label: "Merge", value: true, danger: true }],
    { onOpen: (d) => { dlg = d; okBtn = d.querySelector('.dlg-actions button[value="true"]'); show(); setTimeout(() => d.querySelector(".chip-input input")?.focus(), 50); } });
  if (!ok || !into) return false;
  if (!(await confirmDialog("Are you sure?", `${p.name} → ${into.name}. The merge is logged: the admin can undo all of it from the Edit log.`, "Merge", true))) return false;
  try {
    await untilDone("/api/people/merge", { from: p.id, into: into.id }, (r) => toast(`Merging… ${r.remaining} left`));
    await loadPeople({ fresh: true });
    toast(`Merged into ${into.name}`);
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

// ---------- possible duplicates (the admin or a trusted uploader) ----------
const NOT_SAME = "people.notSame"; // pairs this browser was told are different people: ["3-17", …]
function notSame() { try { return new Set(JSON.parse(localStorage.getItem(NOT_SAME) || "[]")); } catch { return new Set(); } }
function markNotSame(a, b) { const s = notSame(); s.add(`${Math.min(a, b)}-${Math.max(a, b)}`); try { localStorage.setItem(NOT_SAME, JSON.stringify([...s])); } catch {} }

/** Pairs like "Bob" / "Bob Smith" or "Stveen" / "Steven", each with Keep this one / Keep that one / Different people. */
function duplicatesSection(onChange) {
  const el = h("section.dupes-sec");
  let open = false;
  const draw = () => {
    const skip = notSame();
    const pairs = possibleDuplicates(state.people).filter(({ a, b }) => !skip.has(`${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`));
    if (!pairs.length) { clear(el); return; }
    const who = (x) => h("span.dupe-who", h("span.avatar.small", x.cover ? h("img", { src: imgUrl(x.cover), alt: "", loading: "lazy" }) : h("span", x.name[0])),
      h("span", h("strong", x.name), h("small.muted", `${x.n} photo${x.n === 1 ? "" : "s"}${x.aliases ? ` · aka ${x.aliases}` : ""}`)));
    const merge = async (from, into) => { if (await mergeConfirmed(from, into)) { onChange(); draw(); } };
    clear(el,
      h("div.sec-title", h("h2", "Possible duplicates ", h("small.muted", `${pairs.length}`)),
        h("button.link", { type: "button", onclick: () => { open = !open; draw(); } }, open ? "Hide" : "Show")),
      open ? h("div.dupe-list", pairs.slice(0, 40).map(({ a, b }) => {
        // Suggest keeping the fuller name (or the one with more photos).
        const [keep, other] = a.name.length > b.name.length || (a.name.length === b.name.length && a.n >= b.n) ? [a, b] : [b, a];
        return h("div.dupe", who(keep), who(other),
          h("div.dupe-actions",
            h("button.primary", { type: "button", onclick: () => merge(other, keep) }, `Keep “${keep.name}”`),
            h("button", { type: "button", onclick: () => merge(keep, other) }, `Keep “${other.name}”`),
            h("button.link", { type: "button", onclick: () => { markNotSame(a.id, b.id); draw(); } }, "Different people")));
      })) : null);
  };
  el.refresh = draw;
  draw();
  return el;
}

async function mergeConfirmed(from, into) {
  if (!(await confirmDialog(`Merge ${from.name} into ${into.name}?`,
    `${from.name}'s ${from.n} photo${from.n === 1 ? "" : "s"} and named faces move to ${into.name}, and “${from.name}” becomes one of ${into.name}'s aliases. The merge is logged: the admin can undo all of it from the Edit log.`, "Merge", true))) return false;
  try {
    await untilDone("/api/people/merge", { from: from.id, into: into.id }, (r) => toast(`Merging… ${r.remaining} left`));
    await loadPeople({ fresh: true });
    toast(`Merged into ${into.name}`);
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

async function deletePerson(p) {
  const photos = `${p.n} photo${p.n === 1 ? "" : "s"}`;
  const ok = await confirmDialog(`Delete ${p.name}?`,
    `${p.name} will be removed from ${p.n ? `all ${photos} they're tagged in` : "the People list"}${p.n ? " and from the People list" : ""}. ` +
    "The photos themselves are not deleted. If this is a duplicate of someone else, use Merge instead so their photos keep a name. " +
    "An admin can undo this from the Admin page.", "Delete person", true);
  if (!ok) return false;
  try {
    await untilDone(`/api/people/${p.id}/delete`, {}, (r) => toast(`Removing ${p.name}… ${r.remaining} photos left`));
    await loadPeople();
    toast(`${p.name} deleted`);
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}
