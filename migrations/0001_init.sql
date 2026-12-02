-- Family photo archive schema. Apply with:
--   npm run db:migrate:local    (wrangler dev copy)
--   npm run db:migrate:remote   (live database)

CREATE TABLE devices (
  id          TEXT PRIMARY KEY,                 -- random, set in the signed cookie
  name        TEXT,                             -- display name, asked once
  status      TEXT NOT NULL DEFAULT 'trusted',  -- trusted | untrusted | blocked
  can_upload  INTEGER NOT NULL DEFAULT 0,
  is_admin    INTEGER NOT NULL DEFAULT 0,
  ua          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE photos (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256            TEXT NOT NULL UNIQUE,       -- of the stripped original; de-duplication
  orig_key          TEXT NOT NULL,              -- R2 keys, content-hashed
  display_key       TEXT NOT NULL,
  thumb_key         TEXT NOT NULL,
  width             INTEGER NOT NULL,           -- stored pixels of the original (before orientation)
  height            INTEGER NOT NULL,
  thumb_w           INTEGER NOT NULL,           -- upright thumbnail size, for the grid layout
  thumb_h           INTEGER NOT NULL,
  bytes             INTEGER NOT NULL,
  orientation       INTEGER NOT NULL DEFAULT 1, -- EXIF orientation (the "rotation")
  original_filename TEXT,                       -- private: never exported
  scanned_at        TEXT,                       -- private: when the print/slide was photographed
  uploaded_by       TEXT REFERENCES devices(id),
  uploaded_at       TEXT NOT NULL DEFAULT (datetime('now')),
  batch_id          TEXT,
  -- Current metadata. Always derived from the edits table (latest non-reverted edit per field).
  caption           TEXT,
  date_text         TEXT,
  date_from         TEXT,                       -- YYYY-MM-DD, for sorting and filtering
  date_to           TEXT,
  date_precision    TEXT,                       -- day | month | season | year | circa | decade | range
  date_iso          TEXT,                       -- partial ISO date for XMP, e.g. 1978-07
  place             TEXT,
  city              TEXT,
  state             TEXT,
  country           TEXT,
  lat               REAL,
  lng               REAL,
  people_json       TEXT NOT NULL DEFAULT '[]', -- ordered person ids
  tags_json         TEXT NOT NULL DEFAULT '[]',
  provisional_json  TEXT NOT NULL DEFAULT '{}', -- field -> author name, for values not yet accepted
  deleted_at        TEXT,                       -- in the Trash (accepted deletion)
  delete_flagged_by TEXT,                       -- provisional deletion: still visible, flagged
  rev               INTEGER NOT NULL DEFAULT 0, -- global rev when last changed (live updates)
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX photos_date ON photos(date_from, date_to);
CREATE INDEX photos_rev ON photos(rev);
CREATE INDEX photos_batch ON photos(batch_id);
CREATE INDEX photos_place ON photos(place COLLATE NOCASE);

CREATE TABLE people (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  aliases     TEXT NOT NULL DEFAULT '',        -- comma-separated: nicknames, maiden names
  hidden      INTEGER NOT NULL DEFAULT 0,      -- creation reverted, or merged into another person
  merged_into INTEGER REFERENCES people(id),
  created_by  TEXT REFERENCES devices(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE photo_people (
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id),
  pos       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (photo_id, person_id)
);
CREATE INDEX photo_people_person ON photo_people(person_id);

CREATE TABLE photo_tags (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  tag      TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (photo_id, tag)
);
CREATE INDEX photo_tags_tag ON photo_tags(tag);

-- Faces: empty until face detection is added. Boxes are normalised (0..1) to the stored original.
CREATE TABLE faces (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id  INTEGER REFERENCES people(id),
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  embedding  BLOB,
  source     TEXT,                              -- which detector/model produced it
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX faces_photo ON faces(photo_id);
CREATE INDEX faces_person ON faces(person_id);

-- Append-only edit log. The current value of a field is its latest non-reverted edit.
CREATE TABLE edits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity      TEXT NOT NULL,                    -- photo | person
  entity_id   INTEGER NOT NULL,
  field       TEXT NOT NULL,
  old_value   TEXT,                             -- JSON
  new_value   TEXT,                             -- JSON
  device_id   TEXT NOT NULL REFERENCES devices(id),
  author_name TEXT,
  status      TEXT NOT NULL,                    -- provisional | accepted | reverted
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX edits_entity ON edits(entity, entity_id, field);
CREATE INDEX edits_device ON edits(device_id, created_at);
CREATE INDEX edits_status ON edits(status);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key, value) VALUES ('rev', '1'), ('trust_mode', 'auto');

CREATE TABLE login_attempts (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX login_attempts_ip ON login_attempts(ip, at);

-- Full-text search: one document per photo (rowid = photo id), rebuilt on every edit.
CREATE VIRTUAL TABLE photos_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
