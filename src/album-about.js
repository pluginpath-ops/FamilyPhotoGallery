// An album's About story: one story shown above the album's photos, made with "Write about this album". It is an ordinary story that links to
// the album (so it also appears among "stories that mention this album"). Docs: docs/plans/attachments-stories-bios.md §2.
import { json, HttpError } from "./util.js";
import { requireWriter, saveStory, storyVisibility, MAX_TITLE } from "./stories.js";

const canWrite = (device) => { try { requireWriter(device); return true; } catch { return false; } };
const requireMember = (device) => { if (device.viewer) throw new HttpError(403, "View only"); };

async function albumRow(env, id) {
  const a = await env.DB.prepare("SELECT id, name, story_id FROM albums WHERE id = ?").bind(id).first();
  if (!a) throw new HttpError(404, "No such album");
  return a;
}

/** GET /api/albums/:id/about — { album, about: story | null, stories: [other stories linking to the album], can_write }. */
export async function getAlbumAbout(env, device, id) {
  requireMember(device);
  const a = await albumRow(env, id);
  const vis = storyVisibility(device);
  const about = a.story_id ? await env.DB.prepare(`SELECT s.id, s.title, s.body, s.draft, s.ver, s.updated_at AS updated, d.name AS author FROM stories s LEFT JOIN devices d ON d.id = s.created_by
    WHERE s.id = ? AND ${vis.sql}`).bind(a.story_id, ...vis.binds).first() : null;
  const { results } = await env.DB.prepare(`SELECT s.id, s.title, s.draft FROM stories s WHERE ${vis.sql} AND s.id != ?
    AND s.id IN (SELECT src_id FROM text_links WHERE src_kind = 'story' AND target_kind = 'album' AND target_id = ? AND live = 1)
    ORDER BY s.updated_at DESC, s.id DESC LIMIT 50`).bind(...vis.binds, a.story_id ?? 0, id).all();
  return json({
    album: { id: a.id, name: a.name },
    about: about ? { id: about.id, title: about.title, body: about.body, draft: !!about.draft, updated: about.updated, author: about.author || null } : null,
    stories: results.map((s) => ({ id: s.id, title: s.title, draft: !!s.draft })),
    can_write: canWrite(device),
  });
}

/** POST /api/albums/:id/about — start the album's About story (a draft linked to the album), or return the one it has. { id } */
export async function startAlbumAbout(env, device, id) {
  requireWriter(device);
  const a = await albumRow(env, id);
  if (a.story_id) {
    const vis = storyVisibility(device);
    const have = await env.DB.prepare(`SELECT s.id FROM stories s WHERE s.id = ? AND ${vis.sql}`).bind(a.story_id, ...vis.binds).first();
    if (have) return json({ id: have.id, existing: true });
    // The About story was deleted (or is somebody's draft): this one starts a new one.
  }
  const title = `About ${a.name}`.slice(0, MAX_TITLE);
  const r = await saveStory(env, device, null, { title, body: "", draft: true, add: [{ kind: "album", id }] });
  await env.DB.prepare("UPDATE albums SET story_id = ?, updated_at = datetime('now') WHERE id = ?").bind(r.id, id).run();
  return json({ id: r.id, existing: false });
}
