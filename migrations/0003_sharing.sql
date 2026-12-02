-- View-only sharing: secret links made by signed-in people, revocable by the admin,
-- and a per-site switch for public (no password) viewing.
CREATE TABLE share_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token       TEXT NOT NULL UNIQUE,               -- the secret in /s/<token>
  device_id   TEXT NOT NULL REFERENCES devices(id),
  author_name TEXT,                               -- the creator's name at the time
  label       TEXT,                               -- "for Aunt Sue"
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at  TEXT,
  revoked_by  TEXT,
  last_used   TEXT,
  uses        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX share_links_device ON share_links(device_id);

-- 'link' = viewing needs the family password or a share link; 'public' = anyone can view.
INSERT OR IGNORE INTO settings (key, value) VALUES ('view_mode', 'link');
