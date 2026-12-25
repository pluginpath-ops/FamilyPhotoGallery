-- Album changes are in the edit log, like a photo's details (src/collections.js, "albums").
-- A deleted album keeps its row, so that the Edit log can bring it back.
ALTER TABLE albums ADD COLUMN deleted_at TEXT;
-- One lasting row per photo and album that ever changed: what the log's 'album_photo' edits are about. What is in an album now is
-- still album_photos. added_by and added_at are kept here while the photo is out, for putting it back where it was.
CREATE TABLE album_entries (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  added_by  TEXT,
  added_at  TEXT,
  UNIQUE (photo_id, album_id)
);
