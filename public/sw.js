// Service Worker: only here so that Android's Share Sheet can hand photos to the installed app (the manifest's
// share_target). It caches nothing and leaves every other request alone, so the site works exactly as without it.
//
// A share arrives as a form POST to /api/share-upload. The photos are kept in this browser (lib/sharing.js) and the
// Upload page is opened, which takes them into the normal upload. Nothing goes to the server until then, and the
// server never has to handle the raw files. (Without this worker, e.g. right after installing, the POST reaches the
// Worker, which keeps them for a while instead: see src/share.js.)
import { addShared } from "/js/lib/sharing.js";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const go = (params) => Response.redirect(`/#/upload?${new URLSearchParams(params)}`, 303);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // The Shortcut (iPhone) sends a Share code; that's never this worker's business.
  if (req.method !== "POST" || url.origin !== self.location.origin || url.pathname !== "/api/share-upload" || req.headers.has("authorization")) return;
  event.respondWith((async () => {
    let form;
    try { form = await req.formData(); } catch { return go({ share_error: "Couldn't read the shared photos. Try sharing them again." }); }
    const files = [...form.values()].filter((v) => v instanceof File && v.size > 0);
    if (!files.length) return go({ share_error: "Nothing was shared. Choose some photos, then Share." });
    try { await addShared(files); }
    catch { return go({ share_error: "The phone had no room to keep the shared photos. Free some space, or upload from the Upload page." }); }
    return go({ shared: String(files.length) });
  })());
});
