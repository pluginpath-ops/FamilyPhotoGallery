// Biographies (docs/plans/attachments-stories-bios.md §3): a property of the person, not a story. The text is a markdown field,
// people.bio, saved through the edit log as entity 'person', field 'bio' (so a person's history, Undo, revert and the admin's Edit
// log work as for a name or a life date), and what it links to is in text_links (src_kind 'person', the same table stories use).
// A person's documents are their files (file_links, target 'person'). The reading page is #/people/<id>/about.
//
// Who: the same people as stories (requireWriter: uploaders, trusted browsers, the admin; an untrusted uploader's edit is provisional).
// Members who can't write can read; view-only visitors see nothing until the share-link PR.
import { HttpError, json, body, placeholders, parseJson } from "./util.js";
import { editStatus, checkRate } from "./edits.js";
import { requireWriter, storyVisibility, planLinks, insertFreshLinks, cleanLinkList, editStmt, recomputeTextLinks } from "./stories.js";
import { MAX_LEN, firstParagraph } from "../public/js/lib/markdown.js";
import { refreshBioIndex } from "./edits.js";

const requireMember = (device) => { if (device.viewer) throw new HttpError(403, "View only"); };
const canWrite = (device) => !device.viewer && (!!device.is_admin || !!device.can_upload || device.status === "trusted");
const fold = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function loadPerson(env, id) {
  const p = await env.DB.prepare("SELECT id, name, aliases, bio, bio_ver, hidden, merged_into, born_text, died_text, died_from FROM people WHERE id = ?").bind(id).first();
  if (!p || (p.hidden && !p.merged_into)) throw new HttpError(404, "No such person");
  return p;
}

/** What a biography links to: photos (with thumbnails), people, albums and stories (the ones this browser may read). */
async function linksOf(env, device, id) {
  const db = env.DB;
  const vis = storyVisibility(device);
  const [photos, people, albums, stories] = await db.batch([
    db.prepare(`SELECT p.id, substr(p.thumb_key, 3, 20) AS thumb, p.thumb_w AS w, p.thumb_h AS h, p.caption, l.inline FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1 ORDER BY l.id`).bind(id),
    db.prepare(`SELECT pe.id, pe.name, MIN(l.inline) AS inline FROM text_links l JOIN people p0 ON p0.id = l.target_id JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1 GROUP BY pe.id ORDER BY MIN(l.id)`).bind(id),
    db.prepare(`SELECT a.id, a.name, l.inline FROM text_links l JOIN albums a ON a.id = l.target_id
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'album' AND l.live = 1 ORDER BY l.id`).bind(id),
    db.prepare(`SELECT s.id, s.title, l.inline FROM text_links l JOIN stories s ON s.id = l.target_id AND ${vis.sql}
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'story' AND l.live = 1 ORDER BY l.id`).bind(...vis.binds, id),
  ]);
  return { photos: photos.results, people: people.results, albums: albums.results, stories: stories.results };
}

/**
 * GET /api/people/:id/about — the person's page: their biography (text, version, who last changed it) and what it links to.
 * Life dates are shown only for someone who has died: a living person's birth year isn't ours to publish.
 */
export async function getAbout(env, device, id) {
  requireMember(device);
  const p = await loadPerson(env, id);
  if (p.merged_into) return json({ merged_into: p.merged_into });
  const { results: edits } = await env.DB.prepare(`SELECT e.created_at, e.author_name, e.status FROM edits e WHERE e.entity = 'person' AND e.entity_id = ? AND e.field = 'bio' ORDER BY e.id DESC LIMIT 5`).bind(id).all();
  const last = edits.find((e) => e.status !== "reverted");
  const gone = !!(p.died_text || p.died_from);
  return json({
    person: { id: p.id, name: p.name, aliases: p.aliases || "", life: gone ? [p.born_text, p.died_text].filter(Boolean).join(" – ") || null : null },
    bio: { body: p.bio || "", ver: p.bio_ver, updated: last?.created_at ?? null, updated_by: last?.author_name ?? null, provisional: last?.status === "provisional" ? last.author_name || "someone" : null },
    links: await linksOf(env, device, id), can_write: canWrite(device),
  });
}

/**
 * POST /api/people/:id/bio { body?, ver?, add?, remove? } — write or change the biography, and the links beside it. Edits sharing one batch;
 * answers { id, edits, changed, moved, ver }. `ver` (the version the editor loaded) makes a save refuse when someone else saved since: nothing is overwritten.
 * The text's own mentions ([Ann](person:12), [the farm](photo:345)) keep their links in step, as in a story.
 */
export async function saveBio(env, device, id, b) {
  requireWriter(device);
  const db = env.DB;
  const p = await loadPerson(env, id);
  if (p.merged_into) throw new HttpError(409, "This person was merged into someone else. Write on their page.");
  let text;
  if (b.body !== undefined) {
    text = String(b.body ?? "").replace(/\r\n?/g, "\n");
    if (text.length > MAX_LEN) throw new HttpError(400, `A biography can be up to ${MAX_LEN.toLocaleString("en-US")} characters`);
    if (!text.trim()) text = "";
  }
  const add = cleanLinkList(b.add), remove = cleanLinkList(b.remove);
  const self = { kind: "person", id };
  if ([...add, ...remove].some((l) => l.kind === self.kind && l.id === self.id)) throw new HttpError(400, "A biography can't link to its own person");
  const changed = text !== undefined && text !== (p.bio || "");
  const { linkChanges, linkRow } = await planLinks(db, "person", id, { add, remove, body: text, self });
  if (changed && b.ver !== undefined && Number(b.ver) !== p.bio_ver) throw new HttpError(409, "This biography was changed by someone else since you opened it, so nothing was saved.");
  if (!changed && !linkChanges.length) return { id, edits: [], changed: 0, moved: false, ver: p.bio_ver };
  await checkRate(env, device, (changed ? 1 : 0) + linkChanges.length);
  const batch = `bio-${crypto.randomUUID()}`;
  const linkIds = await insertFreshLinks(db, device, "person", id, linkChanges, linkRow);
  const stmts = [
    ...(changed ? [editStmt(db, device, "person", id, "bio", p.bio || "", text, batch)] : []),
    ...linkChanges.map((c) => editStmt(db, device, "text_link", linkIds.get(`${c.kind}:${c.id}`), "link", c.old, c.next, batch)),
  ];
  const out = await db.batch(stmts);
  const edits = out.map((r) => (r.results?.[0] ?? r).id).filter(Number.isInteger);
  if (changed) await db.prepare("UPDATE people SET bio = ?, bio_ver = bio_ver + 1 WHERE id = ?").bind(text.trim() ? text : null, id).run();
  if (linkChanges.length) await recomputeTextLinks(env, linkChanges.map((c) => linkIds.get(`${c.kind}:${c.id}`)));
  else await refreshBioIndex(env, [id]);
  const { bio_ver: ver } = await db.prepare("SELECT bio_ver FROM people WHERE id = ?").bind(id).first();
  return { id, edits, changed: (changed ? 1 : 0) + linkChanges.length, moved: changed, ver };
}

/** POST /api/people/:id/bio — see saveBio. */
export async function editBio(request, env, device, id) {
  return json(await saveBio(env, device, id, await body(request)));
}

/**
 * GET /api/bios?q= — people whose biography has all of these words (at most 12): { people: [{ id, name, snippet }] }. For search.
 */
export async function searchBios(env, device, url) {
  requireMember(device);
  const terms = fold(url.searchParams.get("q") || "").split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
  if (!terms.length) return json({ people: [] });
  const { results } = await env.DB.prepare(`SELECT pe.id, pe.name, substr(pe.bio, 1, 1500) AS bio FROM people pe
    WHERE pe.hidden = 0 AND pe.bio IS NOT NULL AND pe.id IN (SELECT rowid FROM bios_fts WHERE bios_fts MATCH ?) ORDER BY pe.name COLLATE NOCASE LIMIT 12`).bind(terms.map((t) => `"${t}"*`).join(" AND ")).all();
  return json({ people: results.map((r) => ({ id: r.id, name: r.name, snippet: firstParagraph(r.bio, 140) })) });
}
