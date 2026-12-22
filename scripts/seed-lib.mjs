// Filling a site through its own API from a manifest (the format is described in scripts/seed-site.mjs). Used by
// scripts/seed-site.mjs for a deployed test site and by scripts/test-site.mjs for the local one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseGedcom, decodeGedcom, sourceTag } from "../public/js/lib/gedcom.js";

/** A signed-in caller: `api(path, { method, body })`. A Uint8Array body is sent as it is, anything else as JSON. `api.cookie` is the sign-in. */
export function apiClient(url, cookie = "") {
  async function api(path, { method = "GET", body, type } = {}) {
    const raw = body instanceof Uint8Array;
    const headers = { "x-requested-with": "photos", cookie: api.cookie, ...(body !== undefined ? { "content-type": type || (raw ? "image/jpeg" : "application/json") } : {}) };
    const res = await fetch(url + path, { method, headers, body: body === undefined || raw ? body : JSON.stringify(body) });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length) api.cookie = set.map((c) => c.split(";")[0]).join("; ");
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.status === 204 ? null : res.json();
  }
  api.cookie = cookie;
  return api;
}

export const listPeople = async (api) => { const r = await api("/api/people"); return r.people || r; };

/** Dates, places, captions, people, tags and albums of the manifest's photos. `ids` maps each file name to its photo. */
export async function seedDetails(api, manifest, ids) {
  const albums = new Map((await api("/api/collections")).albums.map((a) => [a.name, a.id]));
  const members = new Map();
  for (const p of manifest.photos) {
    const id = ids[p.file];
    if (!id) continue;
    const e = {};
    for (const f of ["date_text", "place", "city", "state", "country", "caption"]) if (p[f]) e[f] = { value: p[f] };
    if (p.geo) e.geo = { value: p.geo };
    if (p.people?.length) e.people = { add: p.people.map((name) => ({ name })) };
    if (p.tags?.length) e.tags = { add: p.tags };
    if (Object.keys(e).length) await api(`/api/photos/${id}/edit`, { method: "POST", body: e });
    for (const a of p.albums || []) members.set(a, [...(members.get(a) || []), id]);
  }
  for (const [name, photos] of members) {
    if (!albums.has(name)) albums.set(name, (await api("/api/albums", { method: "POST", body: { name } })).id);
    await api(`/api/albums/${albums.get(name)}/photos`, { method: "POST", body: { add: photos } });
  }
  return { photos: Object.keys(ids).length, albums: members.size };
}

/** The manifest's family tree (a GEDCOM file in `base`) and friend links. Returns null when it has no tree. */
export async function seedFamily(api, manifest, base, log = console.log) {
  if (!manifest.gedcom) return null;
  const { text } = decodeGedcom(new Uint8Array(readFileSync(join(base, manifest.gedcom))));
  const g = parseGedcom(text), tag = sourceTag(g);
  const existing = new Map((await listPeople(api)).map((p) => [p.name.toLowerCase(), p.id]));
  const people = g.people.map((p) => ({ ref: p.ref, ...(existing.has(p.name.toLowerCase()) ? { id: existing.get(p.name.toLowerCase()) } : { name: p.name, aliases: p.aliases.join(", ") }), born: p.born, died: p.died, sex: p.sex }));
  const batch = `ged-${Date.now().toString(36)}-seed`, ids = {};
  for (let i = 0; i < people.length; i += 50) Object.assign(ids, (await api("/api/admin/family/import/people", { method: "POST", body: { batch, tag, people: people.slice(i, i + 50) } })).ids);
  const links = g.links.map((l) => ({ ...l, a: ids[l.a], b: ids[l.b] })).filter((l) => l.a && l.b && l.a !== l.b);
  let made = 0;
  for (let i = 0; i < links.length; i += 50) {
    const r = await api("/api/admin/family/import/links", { method: "POST", body: { batch, links: links.slice(i, i + 50) } });
    made += r.changed;
    for (const s of r.skipped) log("  link skipped:", s.why);
  }
  const byName = new Map((await listPeople(api)).map((p) => [p.name.toLowerCase(), p.id]));
  for (const [a, b, label] of manifest.friends || []) {
    const [x, y] = [byName.get(a.toLowerCase()), byName.get(b.toLowerCase())];
    if (x && y) await api("/api/family/links", { method: "POST", body: { kind: "friend", a: x, b: y, label } });
    else log(`  friend link skipped (no such person): ${a} / ${b}`);
  }
  return { people: people.length, links: made };
}
