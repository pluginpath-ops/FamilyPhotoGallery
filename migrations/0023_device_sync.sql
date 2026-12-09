-- Device sync (see src/sync.js): one person's browsers put in a "sync group". A group shares one leaderboard identity
-- (and, later, alert settings). It never shares permissions, uploads, sign-in or the edit-log name. Additive only:
-- old code ignores these tables.
CREATE TABLE device_syncs (
  id         TEXT PRIMARY KEY,
  name       TEXT,                           -- optional "show me on the leaderboard as…"; empty = the most recently active member's name
  forced     INTEGER NOT NULL DEFAULT 0,     -- 1 once the admin has put devices together (the members are told, and can Leave)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE device_sync_members (
  device_id  TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,   -- a device is in at most one group
  sync_id    TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  joined_at  TEXT NOT NULL DEFAULT (datetime('now')),
  via        TEXT NOT NULL                   -- first | code | email | admin
);
CREATE INDEX device_sync_members_sync ON device_sync_members(sync_id);
-- A pairing code shown on a device already in the group: 6 characters, 5 minutes, single use. Only a salted hash is kept.
CREATE TABLE device_sync_codes (
  code_hash  TEXT PRIMARY KEY,
  sync_id    TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX device_sync_codes_expiry ON device_sync_codes(expires_at);
