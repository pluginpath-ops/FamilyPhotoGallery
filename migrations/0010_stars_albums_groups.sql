-- Stars, albums and people groups.

-- Stars are personal: `who` is the starrer's name in lower case ("n:greg"), so every browser signed in under one
-- name shares them (a browser with no name yet uses its own id, "d:<id>"). photos.stars counts them for the grid.
CREATE TABLE stars (
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  who        TEXT NOT NULL,
  device_id  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (photo_id, who)
);
CREATE INDEX stars_who ON stars(who);
ALTER TABLE photos ADD COLUMN stars INTEGER NOT NULL DEFAULT 0;

-- Albums: named collections of photos that anyone signed in can make and fill.
CREATE TABLE albums (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  cover_photo_id INTEGER,                -- NULL = the most recently added photo
  created_by     TEXT,                   -- device id
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE album_photos (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  added_by  TEXT,
  added_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (album_id, photo_id)
);
CREATE INDEX album_photos_photo ON album_photos(photo_id);

-- People groups: a saved set of people ("The dogs" = Barley, Marzen). Filtering by a group finds photos with ANY of them.
CREATE TABLE person_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE person_group_members (
  group_id  INTEGER NOT NULL REFERENCES person_groups(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, person_id)
);
