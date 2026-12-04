-- Questions: anyone signed in can ask for help with one of a photo's details (when, who, where, caption, tags), with
-- an optional note ("Is this the old house?"). A question closes by itself when someone fills in or changes that
-- detail; the asker is then told it was answered (until they look), so they can ask again if it isn't right.
CREATE TABLE photo_questions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field       TEXT NOT NULL CHECK (field IN ('date', 'people', 'place', 'caption', 'tags')),
  note        TEXT,
  who         TEXT NOT NULL,                        -- the asker's name in lower case (as for stars)
  device_id   TEXT,
  author_name TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered')),
  answered_at TEXT,
  answered_by TEXT,                                 -- name of whoever filled it in
  seen_at     TEXT                                  -- when the asker saw the answer (NULL: still to tell them)
);
CREATE INDEX photo_questions_photo ON photo_questions(photo_id, state);
CREATE INDEX photo_questions_who ON photo_questions(who, state, seen_at);
-- The details asked about on the photo, comma-separated in a fixed order ("date,people"), or NULL: for the grid's
-- labels, the filter and the Needs info count.
ALTER TABLE photos ADD COLUMN asked TEXT;
