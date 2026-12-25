// Biographies (docs/plans/attachments-stories-bios.md §3): a property of the person, not a story. The text is a markdown field,
// people.bio, saved through the edit log as entity 'person', field 'bio' (so a person's history, Undo, revert and the admin's Edit
// log work as for a name or a life date), and what it links to is in text_links (src_kind 'person', the same table stories use).
// A person's documents are their files (file_links, target 'person'). The reading page is #/people/<id>/about.
//
// Who: the same people as stories (requireWriter: uploaders, trusted browsers, the admin; an untrusted uploader's edit is provisional).
// Members who can't write can read. View-only visitors read a biography only when the admin has turned on the site setting "bios_viewers"
// (Admin → General, off by default), the person has died or has agreed themself (people.bio_optin, from "this is me"), and no change waits for review:
// a living person's life isn't ours to publish. (people.bio_viewers, a per-person mark from an earlier version, is no longer used.)
import { HttpError, json, body, placeholders, parseJson } from "./util.js";
import { editStatus, checkRate } from "./edits.js";
import { siteSetting, requireTrusted, isTrusted } from "./auth.js";
import { safeBorn, safeNames, trustLevel, ownDates } from "./privacy.js";
import { requireWriter, storyVisibility, planLinks, insertFreshLinks, cleanLinkList, editStmt, recomputeTextLinks } from "./stories.js";
import { MAX_LEN, firstParagraph } from "../public/js/lib/markdown.js";
import { refreshBioIndex } from "./edits.js";
import { signal } from "./urgent.js";

const requireMember = (device) => { if (device.viewer) throw new HttpError(403, "View only"); };
const canWrite = (device) => !device.viewer && (!!device.is_admin || !!device.can_upload || device.status === "trusted");
/** A biography a view-only visitor may read (SQL over `pe`, a people row). */
const BIO_PUBLIC = `pe.hidden = 0 AND pe.merged_into IS NULL AND pe.bio IS NOT NULL
  AND (COALESCE(pe.died_text, '') != '' OR COALESCE(pe.died_from, '') != '' OR pe.bio_optin = 1)
  AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.entity = 'person' AND e.entity_id = pe.id AND e.field = 'bio' AND e.status = 'provisional')`;
/** Whether a view-only visitor may read this person's biography (used by the file routes too). */
/** The admin's master switch: biographies of people who have died or agreed are shown on view-only links. Off until the admin turns it on. */
export const biosViewersOn = async (env) => (await siteSetting(env, "bios_viewers", "off")) === "on";
export const bioIsPublic = async (env, id) => (await biosViewersOn(env)) && !!(await env.DB.prepare(`SELECT 1 AS x FROM people pe WHERE pe.id = ? AND ${BIO_PUBLIC}`).bind(id).first());
const fold = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** "2003 –" (living), "1931 – 1990", "– 1990": the biographical dates as written, or null. */
const lifeText = (p) => (p.born_text ? `${p.born_text} –${p.died_text ? ` ${p.died_text}` : ""}` : p.died_text ? `– ${p.died_text}` : null);

async function loadPerson(env, id) {
  const p = await env.DB.prepare("SELECT id, name, aliases, birth_name, other_names, bio, bio_ver, bio_optin, hidden, merged_into, born_text, born_from, died_text, died_from FROM people WHERE id = ?").bind(id).first();
  if (!p || (p.hidden && !p.merged_into)) throw new HttpError(404, "No such person");
  return p;
}

/** What a biography links to: photos (with thumbnails), people, albums and stories (the ones this browser may read). */
async function linksOf(env, device, id) {
  const db = env.DB;
  const vis = storyVisibility(device);
  const okLink = device.viewer ? " AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.entity = 'text_link' AND e.entity_id = l.id AND e.status = 'provisional')" : "";
  const [photos, people, albums, stories] = await db.batch([
    db.prepare(`SELECT p.id, substr(p.thumb_key, 3, 20) AS thumb, p.thumb_w AS w, p.thumb_h AS h, p.caption, l.inline FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1${okLink} ORDER BY l.id`).bind(id),
    db.prepare(`SELECT pe.id, pe.name, MIN(l.inline) AS inline FROM text_links l JOIN people p0 ON p0.id = l.target_id JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1${okLink} GROUP BY pe.id ORDER BY MIN(l.id)`).bind(id),
    db.prepare(`SELECT a.id, a.name, l.inline FROM text_links l JOIN albums a ON a.id = l.target_id AND a.deleted_at IS NULL
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'album' AND l.live = 1${okLink} ORDER BY l.id`).bind(id),
    db.prepare(`SELECT s.id, s.title, l.inline FROM text_links l JOIN stories s ON s.id = l.target_id AND ${vis.sql}
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'story' AND l.live = 1${okLink} ORDER BY l.id`).bind(...vis.binds, id),
  ]);
  return { photos: photos.results, people: people.results, albums: albums.results, stories: stories.results };
}

/**
 * GET /api/people/:id/about — the person's page: their biography (text, version, who last changed it) and what it links to.
 * Life dates are shown only for someone who has died: a living person's birth year isn't ours to publish.
 */
export async function getAbout(env, device, id) {
  let p = await loadPerson(env, id);
  if (device.viewer) {
    // Nothing tells a view-only visitor whether a biography exists but isn't theirs: it is simply not there.
    if (p.merged_into) p = await loadPerson(env, p.merged_into);
    if (!(await bioIsPublic(env, p.id))) throw new HttpError(404, "No such person");
    const goneV = !!(p.died_text || p.died_from);
    return json({
      person: { id: p.id, name: p.name, aliases: p.aliases || "", life: goneV ? lifeText(p) : null },
      bio: { body: p.bio || "", ver: 0, updated: null, updated_by: null, provisional: null },
      links: await linksOf(env, device, p.id), can_write: false,
    });
  }
  if (p.merged_into) return json({ merged_into: p.merged_into });
  const trusted = isTrusted(device);
  const { results: edits } = await env.DB.prepare(`SELECT e.created_at, e.author_name, e.status FROM edits e WHERE e.entity = 'person' AND e.entity_id = ? AND e.field = 'bio' ORDER BY e.id DESC LIMIT 5`).bind(id).all();
  const last = edits.find((e) => e.status !== "reverted");
  const gone = !!(p.died_text || p.died_from);
  return json({
    person: { id: p.id, name: p.name, aliases: p.aliases || "", ...(safeNames(p, trustLevel(device)) || {}), life: lifeText({ ...p, born_text: safeBorn(p, trustLevel(device), (await ownDates(env, device)).has(p.id)) }) }, // trusted browsers see the dates of someone living too; a view-only visitor never does (above), an untrusted one sees the year (privacy.js)
    bio: { body: p.bio || "", ver: p.bio_ver, updated: trusted ? last?.created_at ?? null : null, updated_by: trusted ? last?.author_name ?? null : null, provisional: last?.status === "provisional" ? last.author_name || "someone" : null },
    links: await linksOf(env, device, id), can_write: canWrite(device),
    // For the page's own controls: the admin's master switch, whether the person has died (a living person also has to agree), and whether this browser is them.
    sharing: { living: !gone, optin: !!p.bio_optin, is_me: trusted && (await isMe(env, device, id)), on: await biosViewersOn(env) },
  });
}

/** Whether this browser's group chose "this is me" for this person (Profile & Theme), the only way to agree to a living person's biography being shown. */
const isMe = async (env, device, id) => !!(await env.DB.prepare("SELECT 1 AS x FROM alert_prefs a JOIN device_sync_members m ON m.sync_id = a.sync_id WHERE m.device_id = ? AND a.me_person_id = ?").bind(device.id, id).first());

/** POST /api/people/:id/bio-optin { on } — the person themself (on a trusted browser signed in as "this is me") agrees, or stops agreeing, to their biography being shown on view-only links. */
export async function setBioOptin(request, env, device, id, ctx = null) {
  requireMember(device);
  requireTrusted(device);
  const b = await body(request);
  const p = await loadPerson(env, id);
  if (!(await isMe(env, device, id))) throw new HttpError(403, "Only this person can choose that. Under Profile → Profile & Theme, “This is me” links a browser to a person.");
  const next = !!b.on, prev = !!p.bio_optin;
  if (next !== prev) {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'bio_optin', ?, ?, ?, ?, 'accepted')")
        .bind(id, JSON.stringify(prev), JSON.stringify(next), device.id, device.name),
      env.DB.prepare("UPDATE people SET bio_optin = ? WHERE id = ?").bind(next ? 1 : 0, id),
    ]);
    if (!device.is_admin) await signal(env, ctx, request, "visibility", { deviceId: device.id });
  }
  return json({ ok: true, optin: next });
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
  const { linkChanges, linkRow } = await planLinks(db, "person", id, { add, remove, body: text, self, device });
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

/** GET /api/bios/ids — who has a biography this browser may read (for the People page's About links): { ids: [person id] }. */
export async function bioIds(env, device) {
  if (device.viewer && !(await biosViewersOn(env))) return json({ ids: [] });
  const { results } = await env.DB.prepare(`SELECT pe.id FROM people pe WHERE ${device.viewer ? BIO_PUBLIC : "pe.hidden = 0 AND pe.bio IS NOT NULL"}`).all();
  return json({ ids: results.map((r) => r.id) });
}

/**
 * GET /api/bios?q= — people whose biography has all of these words (at most 12): { people: [{ id, name, snippet }] }. For search.
 */
export async function searchBios(env, device, url) {
  const terms = fold(url.searchParams.get("q") || "").split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
  if (!terms.length || (device.viewer && !(await biosViewersOn(env)))) return json({ people: [] });
  const { results } = await env.DB.prepare(`SELECT pe.id, pe.name, substr(pe.bio, 1, 1500) AS bio FROM people pe
    WHERE ${device.viewer ? BIO_PUBLIC : "pe.hidden = 0 AND pe.bio IS NOT NULL"} AND pe.id IN (SELECT rowid FROM bios_fts WHERE bios_fts MATCH ?) ORDER BY pe.name COLLATE NOCASE LIMIT 12`).bind(terms.map((t) => `"${t}"*`).join(" AND ")).all();
  return json({ people: results.map((r) => ({ id: r.id, name: r.name, snippet: firstParagraph(r.bio, 140) })) });
}
