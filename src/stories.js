// Stories: family anecdotes with one headline, a body in the markdown subset (public/js/lib/markdown.js) and links to photos
// and people (docs/plans/attachments-stories-bios.md). A story is its own item: it links out, and can have no links at all.
//
// Like a photo, a story's current values come from the edit log, so Undo, revert, provisional edits and the admin's Edit log
// all work as they do elsewhere:
//   entity 'story'      fields title, body, when { t, f, to } | null, draft, deleted, created (and viewers, from the share-link PR)
//   entity 'text_link'  field 'link'  { i: inline? } | null   (the link row's id is the entity id; the row is never deleted)
// The stories row and text_links rows hold what the latest edits say; recomputeStories / recomputeTextLinks rebuild them.
//
// Who: anyone who can upload, and trusted browsers, may write (an untrusted uploader's edits are provisional, as everywhere);
// members who can't upload and aren't trusted may only read; view-only visitors see nothing yet (the share-link PR).
import { HttpError, json, body, placeholders, parseJson, runBatches } from "./util.js";
import { isTrusted } from "./auth.js";
import { editStatus, checkRate, bumpRev, refreshBioIndex } from "./edits.js";
import { parseDate } from "../public/js/lib/dates.js";
import { MAX_LEN, internalLinks, plainText, firstParagraph } from "../public/js/lib/markdown.js";

export const STORY_ENTITIES = ["story", "text_link"];
export const MAX_TITLE = 120;
export const LINK_KINDS = ["photo", "person", "album", "story"]; // files join with the files PR
const MAX_LINKS_PER_SAVE = 200;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Who may write: uploaders, trusted browsers and the admin. Viewers never. */
export function requireWriter(device) {
  if (device.viewer) throw new HttpError(403, "View only. Sign in with the family password to write stories.");
  if (!device.is_admin && !device.can_upload && device.status !== "trusted") throw new HttpError(403, "Only contributors and trusted browsers can write stories. Ask the admin.");
}

/** SQL for "this story's author is me, or in my sync group". Binds: device id twice. */
const MINE = "s.created_by IN (SELECT ? UNION SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?))";
/**
 * Which stories this browser may read: not reverted, not deleted, and a draft only for its author (their browsers in a sync group), not even
 * the admin. View-only visitors (share links, a public site, view-only approvals) get only what the admin
 * marked "Show on view-only links", published, with no change waiting for review; everyone else as below.
 */
export const storyVisibility = (device) => device.viewer
  ? { sql: "s.hidden = 0 AND s.deleted_at IS NULL AND s.draft = 0 AND s.viewers = 1 AND s.provisional_json = '{}'", binds: [] }
  : { sql: `s.hidden = 0 AND s.deleted_at IS NULL AND (s.draft = 0 OR ${MINE})`, binds: [device.id, device.id] };

const fold = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const cleanTitle = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const cleanWhen = (v) => { const t = String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 80); return t || null; };

// ---------- reading ----------
const ROW = `s.id, s.title, s.date_text, s.draft, s.provisional_json, s.delete_flagged_by, s.updated_at, s.published_at, s.created_by, d.name AS author,
  (SELECT COUNT(*) FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL WHERE l.src_kind = 'story' AND l.src_id = s.id AND l.target_kind = 'photo' AND l.live = 1) AS photos,
  (SELECT substr(p.thumb_key, 3, 20) FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL WHERE l.src_kind = 'story' AND l.src_id = s.id AND l.target_kind = 'photo' AND l.live = 1 ORDER BY l.id LIMIT 1) AS cover`;

const listItem = (r, device) => ({
  id: r.id, title: r.title, when: r.date_text, draft: !!r.draft, photos: r.photos, cover: r.cover, author: device.viewer ? null : r.author || null, updated: r.updated_at, published: r.published_at,
  snippet: firstParagraph(r.body || "", 180), provisional: Object.keys(parseJson(r.provisional_json, {})).length > 0, flagged: !!r.delete_flagged_by,
  mine: r.created_by === device.id,
});

/**
 * GET /api/stories?q=&person=<id>&photo=<id> — the stories this browser may read, most recently changed first (at most 200).
 * `q` searches titles, text and the names of linked people; `person` and `photo` are the stories linking to them.
 */
export async function listStories(env, device, url) {
  const sp = url.searchParams;
  const vis = storyVisibility(device);
  const where = [vis.sql], binds = [...vis.binds];
  const q = sp.get("q")?.trim();
  if (q) {
    const terms = fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
    if (terms.length) { where.push("s.id IN (SELECT rowid FROM stories_fts WHERE stories_fts MATCH ?)"); binds.push(terms.map((t) => `"${t}"*`).join(" AND ")); }
  }
  const album = Number(sp.get("album"));
  if (album) { where.push("s.id IN (SELECT src_id FROM text_links WHERE src_kind = 'story' AND target_kind = 'album' AND target_id = ? AND live = 1)"); binds.push(album); }
  for (const kind of ["person", "photo"]) {
    const id = Number(sp.get(kind));
    // A person merged into another is still what older stories link to: asking for the kept person finds those stories too.
    if (id && kind === "person") { where.push("s.id IN (SELECT src_id FROM text_links WHERE src_kind = 'story' AND target_kind = 'person' AND target_id IN (SELECT id FROM people WHERE id = ? OR merged_into = ?) AND live = 1)"); binds.push(id, id); }
    else if (id) { where.push("s.id IN (SELECT src_id FROM text_links WHERE src_kind = 'story' AND target_kind = ? AND target_id = ? AND live = 1)"); binds.push(kind, id); }
  }
  const { results } = await env.DB.prepare(`SELECT ${ROW}, substr(s.body, 1, 1500) AS body FROM stories s LEFT JOIN devices d ON d.id = s.created_by
    WHERE ${where.join(" AND ")} ORDER BY s.updated_at DESC, s.id DESC LIMIT 200`).bind(...binds).all();
  return json({ stories: results.map((r) => listItem(r, device)), can_write: canWrite(device) });
}
const canWrite = (device) => !device.viewer && (!!device.is_admin || !!device.can_upload || device.status === "trusted");

async function loadStory(env, device, id) {
  const vis = storyVisibility(device);
  const row = await env.DB.prepare(`SELECT s.*, d.name AS author FROM stories s LEFT JOIN devices d ON d.id = s.created_by WHERE s.id = ? AND ${vis.sql}`).bind(id, ...vis.binds).first();
  if (!row) throw new HttpError(404, "No such story");
  return row;
}

/** What a story links to, as the page needs it: photos (with thumbnails), people, albums and other stories, each with whether the text itself mentions it. */
async function linksOf(env, device, id) {
  const db = env.DB;
  const vis = storyVisibility(device);
  const okLink = device.viewer ? " AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.entity = 'text_link' AND e.entity_id = l.id AND e.status = 'provisional')" : "";
  const [photos, people, albums, stories] = await db.batch([
    db.prepare(`SELECT p.id, substr(p.thumb_key, 3, 20) AS thumb, p.thumb_w AS w, p.thumb_h AS h, p.caption, l.inline FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL
      WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1${okLink} ORDER BY l.id`).bind(id),
    db.prepare(`SELECT pe.id, pe.name, l.inline FROM text_links l JOIN people p0 ON p0.id = l.target_id JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
      WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1${okLink} GROUP BY pe.id ORDER BY MIN(l.id)`).bind(id),
    db.prepare(`SELECT a.id, a.name, l.inline FROM text_links l JOIN albums a ON a.id = l.target_id
      WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'album' AND l.live = 1${okLink} ORDER BY l.id`).bind(id),
    db.prepare(`SELECT s.id, s.title, l.inline FROM text_links l JOIN stories s ON s.id = l.target_id AND ${vis.sql}
      WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'story' AND l.live = 1${okLink} ORDER BY l.id`).bind(...vis.binds, id),
  ]);
  return { photos: photos.results, people: people.results, albums: albums.results, stories: stories.results };
}

/** GET /api/stories/:id */
export async function getStory(env, device, id) {
  const s = await loadStory(env, device, id);
  // A view-only visitor gets the story itself: no author or editing history, nothing about drafts or review.
  if (device.viewer) {
    return json({ story: { id: s.id, title: s.title, body: s.body, when: s.date_text, draft: false, author: null, created: null, published: s.published_at, updated: null, edited_by: null, mine: false, provisional: {}, flagged: null },
      links: await linksOf(env, device, id), history: [], can_write: false });
  }
  const trusted = isTrusted(device);
  const history = trusted ? (await env.DB.prepare(`SELECT e.created_at, e.author_name, e.field, e.status FROM edits e WHERE e.entity = 'story' AND e.entity_id = ? AND e.field != 'created' ORDER BY e.id DESC LIMIT 5`).bind(id).all()).results : [];
  return json({
    story: { id: s.id, ver: s.ver, title: s.title, body: s.body, when: s.date_text, draft: !!s.draft, author: s.author || null, created: s.created_at, published: s.published_at, updated: s.updated_at, edited_by: trusted ? history.find((e) => e.status !== "reverted" && e.field !== "draft")?.author_name ?? null : null, mine: s.created_by === device.id,
      provisional: parseJson(s.provisional_json, {}), flagged: s.delete_flagged_by || null, ...(device.is_admin ? { viewers: !!s.viewers } : {}) },
    links: await linksOf(env, device, id), history, can_write: canWrite(device),
  });
}

// ---------- writing ----------
export const editStmt = (db, device, entity, id, field, old, next, batch) =>
  db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(entity, id, field, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device), batch);

const storyValue = (s, field) => {
  switch (field) {
    case "title": return s.title;
    case "body": return s.body;
    case "when": return s.date_text ? { t: s.date_text } : null;
    case "draft": return !!s.draft;
    case "deleted": return !!(s.deleted_at || s.delete_flagged_by);
    case "viewers": return !!s.viewers;
    default: return null;
  }
};

export function cleanLinkList(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const kind = String(x?.kind || ""), id = Number(x?.id);
    if (!LINK_KINDS.includes(kind) || !Number.isInteger(id) || id <= 0) throw new HttpError(400, "That link isn't something a story can link to");
    out.push({ kind, id });
  }
  if (out.length > MAX_LINKS_PER_SAVE) throw new HttpError(400, `At most ${MAX_LINKS_PER_SAVE} links at once`);
  return out;
}

/** Which of these targets exist (and may be linked): photos not in the Trash, people not hidden, albums, stories this browser may read. */
export async function existing(db, links, device = null) {
  const ok = new Set();
  for (const kind of LINK_KINDS) {
    const ids = [...new Set(links.filter((l) => l.kind === kind).map((l) => l.id))];
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      if (kind === "story" && device) {
        const vis = storyVisibility(device);
        const { results } = await db.prepare(`SELECT s.id FROM stories s WHERE ${vis.sql} AND s.id IN (${placeholders(part.length)})`).bind(...vis.binds, ...part).all();
        for (const r of results) ok.add(`${kind}:${r.id}`);
        continue;
      }
      const sql = { photo: "SELECT id FROM photos WHERE deleted_at IS NULL AND id", person: "SELECT id FROM people WHERE hidden = 0 AND id", album: "SELECT id FROM albums WHERE id", story: "SELECT id FROM stories WHERE hidden = 0 AND deleted_at IS NULL AND id" }[kind];
      const { results } = await db.prepare(`${sql} IN (${placeholders(part.length)})`).bind(...part).all();
      for (const r of results) ok.add(`${kind}:${r.id}`);
    }
  }
  return ok;
}

/**
 * The link changes a save makes to what `srcKind` `srcId` (a story, or a person's biography; null id = new) links to: the ones asked for
 * (`add`, `remove`), the ones the text mentions ([Ann](person:12)) and the mentions that are gone. `self` can't be linked to itself.
 * Returns { linkChanges: [{ kind, id, old, next }], linkRow: Map of the existing rows by "kind:id" }.
 */
export async function planLinks(db, srcKind, srcId, { add, remove, body, self = null, device = null }) {
  const rows = srcId ? (await db.prepare("SELECT * FROM text_links WHERE src_kind = ? AND src_id = ?").bind(srcKind, srcId).all()).results : [];
  const linkRow = new Map(rows.map((r) => [`${r.target_kind}:${r.target_id}`, r]));
  const isSelf = (l) => self && l.kind === self.kind && l.id === self.id;
  const wanted = new Map(); // key -> { kind, id, value: { i } | null }
  for (const l of add) wanted.set(`${l.kind}:${l.id}`, { ...l, value: { i: 0 } });
  for (const l of remove) wanted.set(`${l.kind}:${l.id}`, { ...l, value: null });
  if (body !== undefined) {
    const mentioned = internalLinks(body).filter((l) => LINK_KINDS.includes(l.kind) && !isSelf(l));
    const keys = new Set(mentioned.map((l) => `${l.kind}:${l.id}`));
    for (const l of mentioned) { const k = `${l.kind}:${l.id}`; if (!wanted.has(k) && !linkRow.get(k)?.live) wanted.set(k, { ...l, value: { i: 1 } }); }
    for (const r of rows) { const k = `${r.target_kind}:${r.target_id}`; if (r.live && r.inline && !keys.has(k) && !wanted.has(k)) wanted.set(k, { kind: r.target_kind, id: r.target_id, value: null }); }
  }
  const alive = await existing(db, [...wanted.values()].filter((l) => l.value), device);
  const linkChanges = [];
  for (const [k, l] of wanted) {
    const r = linkRow.get(k);
    const old = r?.live ? { i: r.inline } : null;
    if (l.value && !alive.has(k)) { if (add.some((x) => `${x.kind}:${x.id}` === k)) throw new HttpError(404, "One of the things you linked isn't there any more"); continue; }
    if (!same(old, l.value)) linkChanges.push({ kind: l.kind, id: l.id, old, next: l.value });
  }
  return { linkChanges, linkRow };
}

/** Make the (not yet live) rows for new links and answer each change's row id ("kind:id" -> id); the edits that follow switch them on. */
export async function insertFreshLinks(db, device, srcKind, srcId, linkChanges, linkRow) {
  const fresh = linkChanges.filter((c) => !linkRow.has(`${c.kind}:${c.id}`));
  if (fresh.length) await runBatches(db, fresh.map((c) => db.prepare("INSERT OR IGNORE INTO text_links (src_kind, src_id, target_kind, target_id, inline, live, added_by) VALUES (?, ?, ?, ?, ?, 0, ?)").bind(srcKind, srcId, c.kind, c.id, c.next?.i ?? 0, device.id)));
  const linkIds = new Map();
  if (linkChanges.length) {
    const { results } = await db.prepare("SELECT id, target_kind, target_id FROM text_links WHERE src_kind = ? AND src_id = ?").bind(srcKind, srcId).all();
    for (const r of results) linkIds.set(`${r.target_kind}:${r.target_id}`, r.id);
  }
  return linkIds;
}

/**
 * Save a story: create (id null) or change one. `b`: { title?, body?, when?, draft?, delete?, add: [{ kind, id }], remove: [{ kind, id }] }.
 * Everything is edits sharing one batch id; returns { id, edits: [edit ids], changed }.
 */
export async function saveStory(env, device, id, b) {
  requireWriter(device);
  const db = env.DB;
  const row = id === null ? null : await loadStory(env, device, id);
  const next = {};
  if (b.title !== undefined) { next.title = cleanTitle(b.title); if (!next.title) throw new HttpError(400, "A story needs a headline"); if (next.title.length > MAX_TITLE) throw new HttpError(400, `The headline can be up to ${MAX_TITLE} characters`); }
  if (b.body !== undefined) { next.body = String(b.body ?? "").replace(/\r\n?/g, "\n"); if (next.body.length > MAX_LEN) throw new HttpError(400, `A story can be up to ${MAX_LEN.toLocaleString("en-US")} characters`); }
  if (b.when !== undefined) next.when = cleanWhen(b.when);
  if (b.draft !== undefined) {
    next.draft = !!b.draft;
    // Turning a published story back into a private draft hides it from everyone but its author: only its author (on a trusted browser) or the admin may do that.
    if (row && !row.draft && next.draft) {
      const isAuthor = row.created_by === device.id || !!(await db.prepare(`SELECT 1 AS x FROM stories s WHERE s.id = ? AND ${MINE}`).bind(row.id, device.id, device.id).first());
      if (!device.is_admin && !(isAuthor && isTrusted(device))) throw new HttpError(403, "Only the author (on a trusted browser) or the admin can turn a published story back into a draft.");
    }
  }
  if (b.delete !== undefined) next.deleted = !!b.delete;
  if (b.viewers !== undefined) {
    // What view-only links show is the admin's call alone (and only on a story that exists, published or not: a draft stays private regardless).
    if (!device.is_admin) throw new HttpError(403, "Only the admin chooses what view-only links show.");
    if (!row) throw new HttpError(400, "Make the story first, then choose whether view-only links show it.");
    next.viewers = !!b.viewers;
  }
  if (!row && next.title === undefined) throw new HttpError(400, "A story needs a headline");
  const add = cleanLinkList(b.add), remove = cleanLinkList(b.remove);
  if (row) for (const l of [...add, ...remove]) if (l.kind === "story" && l.id === row.id) throw new HttpError(400, "A story can't link to itself");

  // What changes in the story itself.
  const changes = [];
  if (!row) {
    changes.push({ field: "created", old: null, next: true });
    for (const field of ["title", "body", "when", "draft"]) {
      const v = field === "title" ? next.title : field === "body" ? next.body ?? "" : field === "when" ? (next.when ? { t: next.when } : null) : next.draft ?? true;
      if (field === "title" || field === "body" || field === "draft" || v) changes.push({ field, old: field === "draft" ? true : field === "body" ? "" : null, next: v });
    }
  } else {
    for (const field of ["title", "body", "when", "draft", "deleted", "viewers"]) {
      const key = field === "when" ? "when" : field;
      if (next[key] === undefined) continue;
      const v = field === "when" ? (next.when ? { t: next.when } : null) : next[key];
      const old = storyValue(row, field);
      if (!same(old, v)) changes.push({ field, old, next: v });
    }
  }

  const { linkChanges, linkRow } = await planLinks(db, "story", row?.id ?? null, { add, remove, body: next.body, self: row ? { kind: "story", id: row.id } : null, device });
  if (row && b.ver !== undefined && changes.length && Number(b.ver) !== row.ver) {
    throw new HttpError(409, "This story was changed by someone else since you opened it, so nothing was saved.");
  }
  if (!changes.length && !linkChanges.length) return { id: row?.id ?? null, edits: [], changed: 0, moved: false, ver: row?.ver ?? null };
  await checkRate(env, device, changes.length + linkChanges.length);

  const batch = `story-${crypto.randomUUID()}`;
  let storyId = row?.id ?? null;
  if (!row) storyId = (await db.prepare("INSERT INTO stories (title, body, draft, hidden, created_by) VALUES (?, ?, 1, 1, ?) RETURNING id").bind(next.title, next.body ?? "", device.id).first()).id;
  // Rows for new links, made not live: the edit that follows (and the recompute) switches them on.
  const linkIds = await insertFreshLinks(db, device, "story", storyId, linkChanges, linkRow);
  const stmts = [
    ...changes.map((c) => editStmt(db, device, "story", storyId, c.field, c.old, c.next, batch)),
    ...linkChanges.map((c) => editStmt(db, device, "text_link", linkIds.get(`${c.kind}:${c.id}`), "link", c.old, c.next, batch)),
  ];
  const out = await db.batch(stmts);
  const edits = out.map((r) => (r.results?.[0] ?? r).id).filter(Number.isInteger);
  await recomputeTextLinks(env, linkChanges.map((c) => linkIds.get(`${c.kind}:${c.id}`)));
  if (changes.length) await recomputeStories(env, [storyId]);
  else await refreshStoryIndex(env, [storyId]);
  // A gallery of this story's photos (story=<id>) is a list other browsers hold: link changes bump the revision in
  // recomputeTextLinks; publishing, hiding as a draft and deleting change who may see it, so they do too.
  if (changes.some((c) => c.field === "draft" || c.field === "deleted" || c.field === "viewers")) await bumpRev(db).run();
  const { ver } = await db.prepare("SELECT ver FROM stories WHERE id = ?").bind(storyId).first();
  return { id: storyId, edits, changed: changes.length + linkChanges.length, moved: changes.length > 0, ver };
}

/** POST /api/stories { title, body?, when?, add? } — a new story (a draft, until it is published). */
export async function createStory(request, env, device) {
  const b = await body(request);
  const r = await saveStory(env, device, null, { ...b, draft: b.draft ?? true });
  return json(r);
}
/** POST /api/stories/:id — see saveStory. */
export async function editStory(request, env, device, id) {
  return json(await saveStory(env, device, id, await body(request)));
}

// ---------- rebuilding rows from the edit log ----------
/** Per entity id, per field: the latest edit not reverted (`last`), and the first edit (`first`, whose old value is the baseline). */
export async function editState(db, entity, ids) {
  const state = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT entity_id, field, old_value, new_value, status, author_name FROM edits WHERE entity = ? AND entity_id IN (${placeholders(part.length)}) ORDER BY id`).bind(entity, ...part).all();
    for (const e of results) {
      const byField = state.get(e.entity_id) || new Map();
      const s = byField.get(e.field) || { first: e, last: null };
      if (e.status !== "reverted") s.last = e;
      byField.set(e.field, s);
      state.set(e.entity_id, byField);
    }
  }
  return state;
}
export const valueOf = (s) => parseJson(s.last ? s.last.new_value : s.first.old_value, null);

/** After a save, an undo, a revert or an accept: the stories rows say what their latest edits say, and the search index follows. */
export async function recomputeStories(env, ids) {
  ids = [...new Set(ids)].filter(Number.isInteger);
  if (!ids.length) return;
  const db = env.DB;
  const state = await editState(db, "story", ids);
  const stmts = [];
  for (const [id, fields] of state) {
    const sets = ["updated_at = datetime('now')", "ver = ver + 1"], binds = [];
    const set = (col, v) => { sets.push(`${col} = ?`); binds.push(v); };
    const prov = {};
    for (const [field, s] of fields) {
      const v = valueOf(s);
      if (s.last?.status === "provisional") prov[field] = s.last.author_name || "someone";
      switch (field) {
        case "title": if (typeof v === "string" && v) set("title", v); break;
        case "body": set("body", typeof v === "string" ? v : ""); break;
        case "when": { const d = v?.t ? parseDate(v.t) : null; set("date_text", v?.t ?? null); set("date_from", d?.from ?? null); set("date_to", d?.to ?? null); break; }
        case "draft":
          if (v === true && s.last?.status === "provisional") break; // provisional edits never un-publish a story into a private draft
          set("draft", v === false ? 0 : 1);
          if (v === false) sets.push("published_at = COALESCE(published_at, datetime('now'))");
          break;
        case "viewers": set("viewers", v ? 1 : 0); break;
        case "created": set("hidden", v ? 0 : 1); break;
        case "deleted":
          if (!v) { set("deleted_at", null); set("delete_flagged_by", null); }
          else if (s.last?.status === "provisional") { set("deleted_at", null); set("delete_flagged_by", s.last.author_name || "someone"); }
          else { set("deleted_at", new Date().toISOString()); set("delete_flagged_by", null); }
          break;
      }
    }
    set("provisional_json", JSON.stringify(prov));
    stmts.push(db.prepare(`UPDATE stories SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id));
  }
  if (stmts.length) stmts.push(db.prepare("DELETE FROM cached WHERE key IN ('leaderboard', 'leaderboard:week', 'leaderboard:all')"));
  await runBatches(db, stmts, 50);
  await refreshStoryIndex(env, ids);
}

/** After a revert or an accept of link edits: each link row is live as its latest edit not reverted says; their stories' search text follows. */
export async function recomputeTextLinks(env, ids) {
  ids = [...new Set(ids)].filter(Number.isInteger);
  if (!ids.length) return;
  const db = env.DB;
  const state = await editState(db, "text_link", ids);
  const stmts = [];
  for (const [id, fields] of state) {
    const s = fields.get("link");
    if (!s) continue;
    const v = valueOf(s);
    stmts.push(v ? db.prepare("UPDATE text_links SET live = 1, inline = ? WHERE id = ?").bind(v.i ? 1 : 0, id) : db.prepare("UPDATE text_links SET live = 0 WHERE id = ?").bind(id));
  }
  await runBatches(db, stmts, 50);
  const stories = [], bios = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT DISTINCT src_kind, src_id FROM text_links WHERE id IN (${placeholders(part.length)})`).bind(...part).all();
    for (const r of results) (r.src_kind === "story" ? stories : bios).push(r.src_id);
  }
  if (stories.length) await refreshStoryIndex(env, stories);
  if (bios.length) await refreshBioIndex(env, bios);
  await bumpRev(db).run();
}

/** The search document of each story: headline, the words of the text, and the names (and aliases) of the people it links to. */
export async function refreshStoryIndex(env, ids) {
  const db = env.DB;
  const stmts = [];
  for (const id of [...new Set(ids)]) {
    const s = await db.prepare("SELECT title, body, hidden, deleted_at FROM stories WHERE id = ?").bind(id).first();
    stmts.push(db.prepare("DELETE FROM stories_fts WHERE rowid = ?").bind(id));
    if (!s || s.hidden || s.deleted_at) continue;
    const { results: names } = await db.prepare(`SELECT pe.name, pe.aliases FROM text_links l JOIN people pe ON pe.id = l.target_id AND pe.hidden = 0
      WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1`).bind(id).all();
    const text = [s.title, plainText(s.body), ...names.map((n) => `${n.name} ${n.aliases || ""}`)].join("\n");
    stmts.push(db.prepare("INSERT INTO stories_fts (rowid, body) VALUES (?, ?)").bind(id, fold(text)));
  }
  await runBatches(db, stmts, 50);
}
