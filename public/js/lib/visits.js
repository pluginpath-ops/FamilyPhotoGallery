// When the page tells the server "a real visit" (POST /api/visit), which cancels email alerts about what the person already saw.
// Pure, so the tests can run it. Rules: only a VISIBLE tab counts (an idle background tab never clears anything), and only while the
// person is on a page an alert can be about: the gallery (new photos, a photo, questions), People, Albums, Alerts, or the Admin pages.
// Upload, About, My devices and the other More pages are not "news", so passing through them clears nothing.
export const VISIT_GAP_MS = 300_000; // the server writes at most once in 5 minutes per browser, so asking more often is pointless

/** Is this route a place an alert is about? `path` is the route path ("/", "/alerts", "/admin/access"...). */
export const newsPath = (path) => path === "/" || path === "/alerts" || path === "/albums" || path.startsWith("/people") || path.startsWith("/admin");

// Coming back to the page (another tab or app, the phone unlocked) asks what changed meanwhile, so the dots don't wait for a reload.
export const RETURN_GAP_MS = 15_000; // at most this often, however often someone switches back and forth
/** Back on the page at `now`: how long to wait before asking (0: ask now). `last`: when it last asked, or was opened. */
export const recheckIn = (now, last) => Math.max(0, last + RETURN_GAP_MS - now);

/** Should the page tell the server about a visit right now? */
export function shouldPing({ visible, viewer, path, now, last }) {
  return !!visible && !viewer && newsPath(path || "/") && now - last >= VISIT_GAP_MS;
}
