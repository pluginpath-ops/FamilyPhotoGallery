-- Alerts (issue #6), PR 5: "Ask an admin to link me to this person" for someone with no confirmed email. Additive (one new table).
-- One pending request per sync group; the admin approves (which sets "this is me" for that group) or denies. Holds a person id and
-- nothing else about the asker: no address, no typed text.
CREATE TABLE alert_me_requests (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_id    TEXT NOT NULL UNIQUE REFERENCES device_syncs(id) ON DELETE CASCADE,
  person_id  INTEGER NOT NULL REFERENCES people(id),
  device_id  TEXT,                                  -- the browser that asked (its name is shown to the admin)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
