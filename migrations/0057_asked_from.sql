-- Where a browser asked to be let in, or to do more than look, from: the same two things 0056 keeps for "which person are they?", roughly
-- where ("Springfield, Oregon, US") and whose internet connection, as Cloudflare reports them. Never the IP address. Shown to
-- admins only. The row is deleted when the request is answered or settled any other way, and after 30 days (src/asking.js).
-- A table of its own, so nothing that reads a browser's row carries it along. Additive: older code ignores it.
CREATE TABLE asked_from (
  device_id TEXT PRIMARY KEY,
  place TEXT,
  network TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
