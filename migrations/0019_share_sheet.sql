-- Sharing photos into the site from a phone's Share Sheet (see src/share.js).
--
-- share_codes: a "Share code" lets the iPhone Shortcut send photos without the browser's cookie. It acts for the browser
-- that made it (device_id), so blocking that browser or taking away its uploads stops the code too. Only a hash is kept.
CREATE TABLE share_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id   TEXT NOT NULL,
  hash        TEXT NOT NULL UNIQUE,             -- SHA-256 of the code, hex
  label       TEXT,                             -- "Mum's iPhone"
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_used   TEXT,
  revoked_at  TEXT
);
CREATE INDEX share_codes_device ON share_codes(device_id);

-- share_claims: photos sent by the Shortcut wait in R2 (share/<id>/<n>) until the Upload page takes them and puts them
-- through the normal upload, then they're deleted. Expired ones are deleted by the cleanup (src/share.js).
CREATE TABLE share_claims (
  id          TEXT PRIMARY KEY,                 -- random, 32 hex characters; it is the claim link's secret
  device_id   TEXT NOT NULL,                    -- who sent them
  created_at  INTEGER NOT NULL,                 -- ms
  expires_at  INTEGER NOT NULL,                 -- ms
  bytes       INTEGER NOT NULL,
  files       TEXT NOT NULL                     -- JSON [{ n, name, type, size }]
);
CREATE INDEX share_claims_expiry ON share_claims(expires_at);
CREATE INDEX share_claims_device ON share_claims(device_id);
