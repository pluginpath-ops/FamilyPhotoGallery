// A person's biography: the page (#/people/<id>/about) and its editor (#/people/<id>/about/edit). The biography is a field of the person
// (people.bio, saved through the edit log), written in the same markdown subset and editor as a story; docs/plans/attachments-stories-bios.md §3.
import { api, state, thumbUrl, matchPeople, nameHint, loadPeople, imgUrl } from "./api.js";
import { h, clear, toast, chipInput, icon, dotted } from "./ui.js";
import { renderMarkdown } from "./lib/markdown-dom.js";
import { textEditor, editorSaved } from "./text-editor.js";
import { pickPhotosDialog, when } from "./stories-page.js";
import { filesSection } from "./files.js";
import { viewersToggle } from "./viewers-toggle.js";
import { editPerson } from "./people-page.js";
import { nameLine } from "./lib/pnames.js";
import { canSeeTree } from "./lib/manage-tabs.js";

const aboutHref = (id) => `#/people/${id}/about`;
const notFound = (root, e) => clear(root, h("div.page", h("h1", "Not found"), h("p.error", e.message), h("a.back", { href: "#/people" }, icon("left"), "People")));
const edited = (b) => (b.updated ? `last edited ${when(b.updated)}${b.updated_by ? ` by ${b.updated_by}` : ""}` : "");

// ---------- the page ----------
/** The admin's one line: is this biography shown on view-only links, and if not, what is missing. */
const bioStatus = (name, sh) => (!sh.on ? "Not shown on view-only links: biographies are off for the site (Admin → General)."
  : !sh.living ? "Shown on view-only links."
  : sh.optin ? `${name} is living and has agreed, so it is shown on view-only links.`
  : `${name} is living, so it is shown on view-only links only once they agree (they choose who they are under Profile → Profile & Theme, then “Make my bio public” here).`);

export async function renderAboutPage(root, id) {
  clear(root, h("div.page", h("p.muted", "Loading…")));
  let r;
  await editorSaved(); // just left its editor? then show what was typed there
  try { r = await api(`/api/people/${id}/about`); } catch (e) { notFound(root, e); return; }
  if (r.merged_into) { location.replace(aboutHref(r.merged_into)); return; }
  const { person: p, bio, links: l } = r;
  await loadPeople().catch(() => {});
  const row = state.people.find((x) => x.id === id); // the People list's row: the picture, and what "Edit biodata" works on
  const filesBox = h("div");
  filesSection({ kind: "person", id }, { canWrite: r.can_write }).then((el) => filesBox.replaceWith(el), () => {});
  const storiesBox = h("div");
  api(`/api/stories?person=${id}`).then((s) => {
    if (!s.stories.length) { storiesBox.remove(); return; }
    storiesBox.replaceWith(h("section.story-links", h("h2", `Stories about ${p.name} (${s.stories.length})`),
      h("ul.rows.about-stories", s.stories.map((x) => h("li", h("a", { href: `#/story/${x.id}` }, x.title), x.when ? h("small.muted", ` · ${x.when}`) : null, x.draft ? h("small.muted", " · draft") : null)))));
  }, () => storiesBox.remove());
  const has = !!bio.body.trim();
  const write = r.can_write ? h("a.button.primary", { href: `${aboutHref(id)}/edit` }, icon("edit"), has ? "Edit About" : `Write about ${p.name}`) : null;
  // The dates, nicknames, sex, family and picture: the same dialog as Edit on the People page.
  const biodata = row && !state.me.viewer ? h("button", { type: "button", onclick: async () => { await editPerson(row); renderAboutPage(root, id); } }, icon("edit"), "Dates and Names") : null;
  // What people with a view-only link may read: the admin marks it; for someone living, they also have to agree themself.
  const sh = r.sharing;
  const sharing = sh && has ? h("div.bio-sharing",
    state.me.is_admin ? h("p.muted", { role: "status" }, bioStatus(p.name, sh)) : null,
    sh.is_me && sh.living ? viewersToggle({ checked: sh.optin, label: "Show my About page on view-only links", save: (on) => api(`/api/people/${id}/bio-optin`, { method: "POST", body: { on } }),
      hint: "Only if enabled by the site administrator. Dates of living members are not published." }) : null) : null;
  clear(root, h("div.page.story-page",
    h("div.page-head", h("a.back", { href: "#/people" }, icon("left"), "People"),
      h("div.head-acts",
        h("a.button", { href: `${aboutHref(id)}/print` }, icon("print"), "Print"),
        biodata,
        write)),
    h("div.about-head",
      h("span.avatar.about-avatar", row?.cover ? h("img", { src: imgUrl(row.cover), alt: "" }) : h("span", p.name[0])),
      h("div.about-id",
        h("h1", p.name),
        nameLine(p) ? h("p.muted.aka.name-line", nameLine(p)) : p.aliases ? h("p.muted.aka", `aka ${p.aliases}`) : null,
        p.life ? h("p.about-life", p.life) : null,
        has && edited(bio) ? h("p.muted.story-meta", edited(bio)) : null,
        h("p.about-links", dotted(h("a", { href: `#/?person=${id}` }, `See ${p.name}'s photos`), canSeeTree(state.me) ? h("a", { href: `#/people/family?focus=${id}` }, "See on Family Tree") : null)))),
    h("div.story-pills", bio.provisional ? h("span.status-chip.attention", "Waiting for the admin to review") : null),
    sharing,
    has ? renderMarkdown(bio.body) : h("p.muted", r.can_write ? `Nobody has written about ${p.name} yet. A few lines is a good start: where they lived, what they were like, what the family remembers.` : `Nobody has written about ${p.name} yet.`),
    l.photos.length ? h("section.story-links", h("h2", `Photos (${l.photos.length})`), h("div.story-strip", l.photos.map((x) => h("a", { href: `#/?photo=${x.id}`, "aria-label": x.caption || `Photo ${x.id}` }, h("img", { src: thumbUrl(x.thumb), alt: x.caption || "", loading: "lazy" }))))) : null,
    l.people.length ? h("section.story-links", h("h2", "People"), h("div.chip-row", l.people.map((x) => h("a.chip", { href: aboutHref(x.id) }, x.name)))) : null,
    l.albums.length ? h("section.story-links", h("h2", "Albums"), h("div.chip-row", l.albums.map((a) => h("a.chip", { href: `#/?album=${a.id}` }, a.name)))) : null,
    l.stories.length ? h("section.story-links", h("h2", "Related stories"), h("div.chip-row", l.stories.map((x) => h("a.chip", { href: `#/story/${x.id}` }, x.title)))) : null,
    storiesBox, filesBox));
}

// ---------- the editor ----------
export async function renderBioEditor(root, id) {
  let r;
  try { r = await api(`/api/people/${id}/about`); } catch (e) { notFound(root, e); return; }
  if (r.merged_into) { location.replace(`${aboutHref(r.merged_into)}/edit`); return; }
  if (!r.can_write) { location.replace(aboutHref(id)); return; }
  const name = r.person.name;
  let ver = r.bio.ver, sent = r.bio.body, links = r.links, meta = r.bio, staleWarned = false;
  const metaLine = h("p.muted.story-meta");
  const drawMeta = () => { metaLine.textContent = edited(meta); };
  async function refreshLinks() { const x = await api(`/api/people/${id}/about`); links = x.links; drawLinks(); }
  const editor = textEditor({ value: sent, rows: 18, label: `About ${name}`, thing: `what's written about ${name}`,
    placeholder: `Write about ${name}: where they lived, what they were like, what the family remembers. Use the buttons above for bold, italic, headings and lists.`,
    here: () => `${aboutHref(id)}/edit`,
    changed: () => (editor.ta.value !== sent ? { body: editor.ta.value } : null),
    send: async ({ body }, { keepalive }) => {
      const x = await api(`/api/people/${id}/bio`, { method: "POST", body: { body, ver }, keepalive });
      if (x.moved) { ver = x.ver; meta = { ...meta, updated: new Date().toISOString(), updated_by: state.me.name || meta.updated_by }; drawMeta(); }
      sent = body;
      await refreshLinks().catch(() => {}); // it is saved, whatever this says
      return x.edits;
    },
    reload: async () => { const x = await api(`/api/people/${id}/about`); editor.ta.value = sent = x.bio.body; ver = x.bio.ver; links = x.links; meta = x.bio; drawLinks(); drawMeta(); },
    latest: async () => { const theirs = (await api(`/api/people/${id}/about`)).bio.ver; return () => { ver = theirs; }; } });

  const change = async (body) => {
    try { const x = await api(`/api/people/${id}/bio`, { method: "POST", body }); await refreshLinks(); editor.saved(x.edits); } catch (e) { toast(e.message, { error: true }); }
  };
  // The people box and the photo strip are made once and only updated in place, so typing a name isn't interrupted.
  const peopleValues = [];
  const peopleBox = chipInput({ values: peopleValues, placeholder: "Add a person…",
    suggest: (q) => matchPeople(q).filter((p) => p.id !== id && !links.people.some((x) => x.id === p.id)).map((p) => ({ id: p.id, label: p.name, hint: nameHint(p, q) })),
    onAdd: (it) => change({ add: [{ kind: "person", id: it.id }] }), onRemove: (v) => change({ remove: [{ kind: "person", id: v.id }] }),
    extra: (v) => (v.inline ? h("span.sr-only", " (mentioned in the text)") : null) });
  const photoLabel = h("span.lbl");
  const strip = h("div.story-strip.editing");
  const addPhotos = h("button.add-photos", { type: "button", onclick: async () => { const picked = await pickPhotosDialog(links.photos.map((p) => p.id), `Link photos to ${name}`); if (picked.length) await change({ add: picked.map((p) => ({ kind: "photo", id: p })) }); } }, "+ Photos");
  function drawLinks() {
    peopleValues.splice(0, peopleValues.length, ...links.people.map((p) => ({ id: p.id, label: p.name, inline: p.inline })));
    // A tab left open across an update can hold an older ui.js next to this newer file: say so instead of failing.
    if (typeof peopleBox.refresh === "function") peopleBox.refresh();
    else if (!staleWarned) { staleWarned = true; toast("The app was updated while this page was open. What you wrote is saved; reload the page to see the people.", { error: true }); }
    photoLabel.textContent = `Photos linked to ${name}'s page (${links.photos.length})`;
    clear(strip, links.photos.map((p) => h("span.strip-item", h("a", { href: `#/?photo=${p.id}`, "aria-label": `Open photo ${p.id}` }, h("img", { src: thumbUrl(p.thumb), alt: "", loading: "lazy" })),
      h("button", { type: "button", "aria-label": `Take photo ${p.id} off this page`, onclick: () => change({ remove: [{ kind: "photo", id: p.id }] }) }, icon("close")))), addPhotos);
  }
  const filesBox = h("div.field");
  filesSection({ kind: "person", id }, { canWrite: true }).then((el) => filesBox.replaceChildren(el), () => {});

  const go = (e) => { e.preventDefault(); editor.leave(aboutHref(id)); };
  clear(root, h("div.page.story-editor",
    h("div.page-head", h("a.back", { href: aboutHref(id), onclick: go }, icon("left"), "Back"), h("h1", `About ${name}`),
      h("a.button.primary", { href: aboutHref(id), onclick: go }, "Done")),
    editor.saveLine, editor.conflictBox, metaLine,
    editor.pane,
    h("div.story-links-edit",
      h("div.field", h("span.lbl", `Other people in ${name}'s story`), peopleBox),
      h("div.field", photoLabel, strip, h("small.muted", "Photos are optional. Add them now or any time later."))),
    filesBox));
  drawLinks(); editor.redraw(); drawMeta();
}
