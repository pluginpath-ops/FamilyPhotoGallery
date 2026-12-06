// Photos shared into the installed app from Android's Share Sheet. The Service Worker (public/sw.js) receives them and
// keeps them in this browser's IndexedDB (the "inbox"); the Upload page takes them out into the normal upload.
// Used by the page, the Service Worker and the Worker (ACCEPT only), so no DOM APIs here.

/** What the Share Sheet offers the app for (the manifest's share_target). Others never reach it. */
export const ACCEPT = ["image/jpeg", "image/heic", "image/heif", "image/png", "image/gif", "image/webp", "image/avif",
  ".jpg", ".jpeg", ".heic", ".heif", ".png", ".gif", ".webp", ".avif"];

/** The installed app's short name, which Android shows under its icon in the Share Sheet: the title, or its first word
 * (12 characters at most) if the title is longer than that. Used by the manifest and the steps on the Upload page. */
export const shortName = (title) => (title.length > 12 ? title.split(/\s+/)[0].slice(0, 12) : title);

/** Shared photos not taken within this long are dropped (they're copies; the originals are still on the phone). */
export const INBOX_DAYS = 2;

const DB = "share-inbox", STORE = "files";
function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const done = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error); });
const all = (store) => new Promise((resolve, reject) => { const r = store.getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** Keep shared files (File objects) in the inbox. Returns how many. */
export async function addShared(files, now = Date.now()) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const s = tx.objectStore(STORE);
    for (const f of files) s.add({ at: now, name: f.name || "shared photo", type: f.type || "", lastModified: f.lastModified || now, blob: f });
    await done(tx);
    return files.length;
  } finally { db.close(); }
}

/** How many shared files are waiting (dropping ones older than INBOX_DAYS). */
export async function countShared(now = Date.now()) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const s = tx.objectStore(STORE);
    let n = 0;
    for (const r of await all(s)) { if (now - r.at > INBOX_DAYS * 86400e3) s.delete(r.id); else n++; }
    await done(tx);
    return n;
  } finally { db.close(); }
}

/** Take up to `max` shared files out of the inbox, oldest first, as File objects. */
export async function takeShared(max, now = Date.now()) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const s = tx.objectStore(STORE);
    const out = [];
    for (const r of await all(s)) {
      if (now - r.at > INBOX_DAYS * 86400e3) { s.delete(r.id); continue; }
      if (out.length >= max) continue;
      out.push(new File([r.blob], r.name, { type: r.type || r.blob.type, lastModified: r.lastModified }));
      s.delete(r.id);
    }
    await done(tx);
    return out;
  } finally { db.close(); }
}

/** Empty the inbox (signing out, or "Don't upload these"). */
export async function clearShared() {
  const db = await open();
  try { const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).clear(); await done(tx); } finally { db.close(); }
}
