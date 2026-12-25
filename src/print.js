// Print data for stories and albums (#100): one read-only fetch returning the text and photos (with mid/display/original keys,
// captions, dates, places and people names) so the browser can lay out and print or save as PDF with no server compute.
// Enforces the exact same visibility rules as stories.js and album-about.js: view-only visitors never see drafts, unpublished
// stories, provisional changes, deleted photos, author names or face data.
import { HttpError, json, placeholders, parseJson } from "./util.js";
import { storyVisibility } from "./stories.js";
import { bioIsPublic } from "./bios.js";
import { safeBorn, safeNames, trustLevel, ownDates } from "./privacy.js";
import { swapsAxes } from "../public/js/lib/jpeg.js";
import { MAX_PRINT_PHOTOS } from "../public/js/lib/print-layout.js";

/** Resolve a map of person id -> display name for all non-hidden people referenced by `rows`, following merges. */
async function peopleNamesFor(db, rows) {
  const ids = new Set();
  for (const r of rows) {
    for (const id of parseJson(r.people_json, [])) {
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
  }
  const names = new Map();
  const list = [...ids];
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    const { results } = await db.prepare(
      `SELECT p0.id, pe.name FROM people p0
       JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
       WHERE p0.id IN (${placeholders(part.length)})`
    ).bind(...part).all();
    for (const r of results) names.set(r.id, r.name);
  }
  return names;
}

/** Shape photo rows for the print layout: image keys (mid, display, orig), dimensions, caption, date, place, and people names. */
function shapePhotos(rows, names) {
  return rows.map((p) => {
    const seen = new Set();
    const people = [];
    for (const id of parseJson(p.people_json, [])) {
      const name = names.get(id);
      if (name && !seen.has(name)) { seen.add(name); people.push(name); }
    }
    const sw = swapsAxes(p.orientation || 1);
    const w = p.width && p.height ? (sw ? p.height : p.width) : (p.thumb_w || 0);
    const h = p.width && p.height ? (sw ? p.width : p.height) : (p.thumb_h || 0);
    return {
      id: p.id,
      mid: p.mid_key || null,
      display: p.display_key,
      orig: p.orig_key,
      w,
      h,
      caption: p.caption || "",
      when: p.date_text || "",
      place: p.place || "",
      people,
    };
  });
}

/** Year span across photos ("1978" or "1978 – 1984"), or null if none are dated. */
function yearSpan(rows) {
  let min = Infinity, max = -Infinity;
  for (const r of rows) {
    for (const d of [r.date_from, r.date_to]) {
      const m = /^(\d{4})/.exec(d || "");
      if (!m) continue;
      const y = Number(m[1]);
      if (y < min) min = y;
      if (y > max) max = y;
    }
  }
  if (!Number.isFinite(min)) return null;
  return min === max ? String(min) : `${min} – ${max}`;
}

const PHOTO_COLS = `p.id, p.mid_key, p.display_key, p.orig_key, p.width, p.height, p.orientation, p.thumb_w, p.thumb_h,
  p.caption, p.date_text, p.date_from, p.date_to, p.place, p.people_json`;

/** GET /api/print/story/:id */
export async function getStoryPrint(env, device, id) {
  const db = env.DB;
  const vis = storyVisibility(device);
  const s = await db.prepare(
    `SELECT s.*, d.name AS author FROM stories s LEFT JOIN devices d ON d.id = s.created_by WHERE s.id = ? AND ${vis.sql}`
  ).bind(id, ...vis.binds).first();
  if (!s) throw new HttpError(404, "No such story");

  const linkVis = device.viewer ? " AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.entity = 'text_link' AND e.entity_id = l.id AND e.status = 'provisional')" : "";
  const [photos, people, albums, stories] = await db.batch([
    db.prepare(
      `SELECT ${PHOTO_COLS} FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL
       WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(id),
    db.prepare(
      `SELECT pe.id, pe.name FROM text_links l JOIN people p0 ON p0.id = l.target_id
       JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
       WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1${linkVis}
       GROUP BY pe.id ORDER BY MIN(l.id)`
    ).bind(id),
    db.prepare(
      `SELECT a.id, a.name FROM text_links l JOIN albums a ON a.id = l.target_id AND a.deleted_at IS NULL
       WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'album' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(id),
    db.prepare(
      `SELECT s.id, s.title FROM text_links l JOIN stories s ON s.id = l.target_id AND ${vis.sql}
       WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'story' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(...vis.binds, id),
  ]);

  const names = await peopleNamesFor(db, photos.results);
  return json({
    kind: "story",
    story: {
      id: s.id,
      title: s.title,
      body: s.body || "",
      when: s.date_text || null,
      draft: device.viewer ? false : !!s.draft,
      author: device.viewer ? null : s.author || null,
      published: s.published_at || null,
      updated: device.viewer ? null : s.updated_at || null,
    },
    photos: shapePhotos(photos.results, names),
    links: {
      people: people.results.map((x) => x.name),
      albums: albums.results.map((x) => x.name),
      stories: stories.results.map((x) => x.title),
    },
  });
}

/** GET /api/print/album/:id */
export async function getAlbumPrint(env, device, id) {
  const db = env.DB;
  const a = await db.prepare("SELECT id, name, story_id FROM albums WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!a) throw new HttpError(404, "No such album");

  const vis = storyVisibility(device);
  const about = a.story_id
    ? await db.prepare(
        `SELECT s.id, s.title, s.body, s.date_text, s.draft, s.published_at, s.updated_at, d.name AS author
         FROM stories s LEFT JOIN devices d ON d.id = s.created_by WHERE s.id = ? AND ${vis.sql}`
      ).bind(a.story_id, ...vis.binds).first()
    : null;

  const { results: photoRows } = await db.prepare(
    `SELECT ${PHOTO_COLS} FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL
     WHERE ap.album_id = ?
     ORDER BY p.date_from IS NULL, p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id`
  ).bind(id).all();

  const names = await peopleNamesFor(db, photoRows);
  return json({
    kind: "album",
    album: {
      id: a.id,
      name: a.name,
      span: yearSpan(photoRows),
    },
    about: about
      ? {
          id: about.id,
          title: about.title,
          body: about.body || "",
          when: about.date_text || null,
          draft: device.viewer ? false : !!about.draft,
          author: device.viewer ? null : about.author || null,
          published: about.published_at || null,
        }
      : null,
    photos: shapePhotos(photoRows, names),
  });
}

const lifeText = (p) => (p.born_text ? `${p.born_text} –${p.died_text ? ` ${p.died_text}` : ""}` : p.died_text ? `– ${p.died_text}` : null);

/** Cover picture for a person's biography: matches computePeople() in people.js for signed-in members, and viewer-safe photo thumbnail (never f/) for viewers. */
async function personCover(db, device, personId) {
  const row = await db.prepare(
    `SELECT
       COALESCE(
         (SELECT f.crop_key FROM faces f JOIN photos p4 ON p4.id = f.photo_id AND p4.deleted_at IS NULL
          WHERE f.id = pe.cover_face_id AND f.person_id = pe.id AND f.status = 'named'),
         (SELECT f.crop_key FROM faces f JOIN photos p3 ON p3.id = f.photo_id AND p3.deleted_at IS NULL
          WHERE f.person_id = pe.id AND f.status = 'named' ORDER BY f.score DESC LIMIT 1)) AS face_cover,
       (SELECT p2.thumb_key FROM photo_people pp2 JOIN photos p2 ON p2.id = pp2.photo_id
        WHERE pp2.person_id = pe.id AND p2.deleted_at IS NULL ORDER BY pp2.pos, p2.date_from LIMIT 1) AS thumb_cover
     FROM people pe WHERE pe.id = ?`
  ).bind(personId).first();
  if (!row) return null;
  if (device.viewer) return row.thumb_cover || null;
  return row.face_cover || row.thumb_cover || null;
}

/** GET /api/print/person/:id — printable biography, following bios.js privacy rules. */
export async function getBioPrint(env, device, id) {
  const db = env.DB;
  let p = await db.prepare(
    "SELECT id, name, aliases, birth_name, other_names, bio, hidden, merged_into, born_text, born_from, died_text, died_from FROM people WHERE id = ?"
  ).bind(id).first();
  if (!p || (p.hidden && !p.merged_into)) throw new HttpError(404, "No such person");

  if (device.viewer) {
    if (p.merged_into) {
      p = await db.prepare(
        "SELECT id, name, aliases, birth_name, other_names, bio, hidden, merged_into, born_text, born_from, died_text, died_from FROM people WHERE id = ?"
      ).bind(p.merged_into).first();
      if (!p || p.hidden) throw new HttpError(404, "No such person");
    }
    if (!(await bioIsPublic(env, p.id))) throw new HttpError(404, "No such person");
  } else if (p.merged_into) {
    return json({ merged_into: p.merged_into });
  }

  const vis = storyVisibility(device);
  const linkVis = device.viewer ? " AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.entity = 'text_link' AND e.entity_id = l.id AND e.status = 'provisional')" : "";
  const [photos, people, albums, linkedStories, mentioningStories] = await db.batch([
    db.prepare(
      `SELECT ${PHOTO_COLS} FROM text_links l JOIN photos p ON p.id = l.target_id AND p.deleted_at IS NULL
       WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(p.id),
    db.prepare(
      `SELECT pe.id, pe.name FROM text_links l JOIN people p0 ON p0.id = l.target_id
       JOIN people pe ON pe.id = COALESCE(p0.merged_into, p0.id) AND pe.hidden = 0
       WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1${linkVis}
       GROUP BY pe.id ORDER BY MIN(l.id)`
    ).bind(p.id),
    db.prepare(
      `SELECT a.id, a.name FROM text_links l JOIN albums a ON a.id = l.target_id AND a.deleted_at IS NULL
       WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'album' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(p.id),
    db.prepare(
      `SELECT s.id, s.title, s.date_text FROM text_links l JOIN stories s ON s.id = l.target_id AND ${vis.sql}
       WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'story' AND l.live = 1${linkVis} ORDER BY l.id`
    ).bind(...vis.binds, p.id),
    db.prepare(
      `SELECT s.id, s.title, s.date_text FROM stories s WHERE ${vis.sql}
       AND s.id IN (SELECT l.src_id FROM text_links l WHERE l.src_kind = 'story' AND l.target_kind = 'person'
         AND l.target_id IN (SELECT id FROM people WHERE id = ? OR merged_into = ?) AND l.live = 1${linkVis})
       ORDER BY s.updated_at DESC, s.id DESC LIMIT 50`
    ).bind(...vis.binds, p.id, p.id),
  ]);

  const [names, cover] = await Promise.all([
    peopleNamesFor(db, photos.results),
    personCover(db, device, p.id),
  ]);

  // Combine linked stories and stories mentioning this person, deduplicated by id.
  const seenStory = new Set();
  const relatedStories = [];
  for (const s of [...linkedStories.results, ...mentioningStories.results]) {
    if (seenStory.has(s.id)) continue;
    seenStory.add(s.id);
    relatedStories.push({ title: s.title, when: s.date_text || null });
  }

  let personOut;
  if (device.viewer) {
    const gone = !!(p.died_text || p.died_from);
    personOut = { id: p.id, name: p.name, aliases: p.aliases || "", life: gone ? lifeText(p) : null, cover };
  } else {
    const level = trustLevel(device);
    const own = (await ownDates(env, device)).has(p.id);
    personOut = {
      id: p.id,
      name: p.name,
      aliases: p.aliases || "",
      ...(safeNames(p, level) || {}),
      life: lifeText({ ...p, born_text: safeBorn(p, level, own) }),
      cover,
    };
  }

  return json({
    kind: "bio",
    person: personOut,
    bio: { body: p.bio || "" },
    photos: shapePhotos(photos.results, names),
    links: {
      people: people.results.map((x) => x.name),
      albums: albums.results.map((x) => x.name),
      stories: relatedStories,
    },
  });
}

/** GET /api/print/photos?ids=1,2,3 — printable arbitrary selection of up to 200 non-deleted photos. */
export async function getPhotosPrint(env, device, url) {
  void device;
  const raw = (url.searchParams.get("ids") || "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const ids = [...new Set(raw)];
  if (!ids.length) throw new HttpError(400, "Choose at least one photo to print");
  if (ids.length > MAX_PRINT_PHOTOS) throw new HttpError(400, `You can print up to ${MAX_PRINT_PHOTOS} photos at a time. Choose fewer.`);

  const db = env.DB;
  const rows = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(
      `SELECT ${PHOTO_COLS}, COALESCE(p.scanned_at, p.uploaded_at) AS sort_at
       FROM photos p WHERE p.deleted_at IS NULL AND p.id IN (${placeholders(part.length)})`
    ).bind(...part).all();
    rows.push(...results);
  }

  // Chronological order (same tie-breakers as listPhotos).
  rows.sort((a, b) => {
    const an = a.date_from == null ? 1 : 0, bn = b.date_from == null ? 1 : 0;
    if (an !== bn) return an - bn;
    const f = String(a.date_from || "").localeCompare(String(b.date_from || ""));
    if (f) return f;
    const t = String(a.date_to || "").localeCompare(String(b.date_to || ""));
    if (t) return t;
    const s = String(a.sort_at || "").localeCompare(String(b.sort_at || ""));
    if (s) return s;
    return a.id - b.id;
  });

  const names = await peopleNamesFor(db, rows);
  return json({
    kind: "photos",
    span: yearSpan(rows),
    photos: shapePhotos(rows, names),
  });
}
