-- Requests: anyone signed in can ask for a better copy of a photo (blurry, faded, crooked, cut off: re-scan or
-- re-edit it) or for the slide or print itself to be found and kept. Anyone who can upload works through them on
-- the Requests page: upload a better copy over the top, mark it found, or ignore it (it moves to the bottom).
CREATE TABLE photo_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('better', 'keep')),
  note        TEXT,
  who         TEXT NOT NULL,                       -- the asker's name in lower case (as for stars)
  device_id   TEXT,
  author_name TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'ignored', 'done')),
  state_at    TEXT,
  state_by    TEXT                                 -- name of whoever ignored it or did it
);
CREATE INDEX photo_requests_photo ON photo_requests(photo_id, state);
CREATE INDEX photo_requests_state ON photo_requests(state, created_at);
-- Open requests on the photo (for the grid badge and the filter).
ALTER TABLE photos ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
-- When the photo's file was last replaced by a better copy (same photo, same details).
ALTER TABLE photos ADD COLUMN replaced_at TEXT;
ALTER TABLE photos ADD COLUMN replaced_by TEXT;  -- the browser that did it (it, and the admin, see the new file's name)
