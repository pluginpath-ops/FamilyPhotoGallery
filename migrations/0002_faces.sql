-- Automatic face detection and grouping (detection runs in the browser; see public/js/faces.js).

-- detected = found, not confirmed (a suggestion if its group has a name) | named = confirmed | rejected = not a face / ignored
ALTER TABLE faces ADD COLUMN status TEXT NOT NULL DEFAULT 'detected';
ALTER TABLE faces ADD COLUMN cluster_id INTEGER;
ALTER TABLE faces ADD COLUMN crop_key TEXT;         -- f/<hash>.jpg, a small square crop for the UI
ALTER TABLE faces ADD COLUMN score REAL;            -- detector confidence
CREATE INDEX faces_cluster ON faces(cluster_id, status);

-- A group of similar faces: the running average of its members' descriptors.
CREATE TABLE face_clusters (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  centroid   BLOB NOT NULL,                       -- float32[128], little-endian
  count      INTEGER NOT NULL DEFAULT 0,
  person_id  INTEGER REFERENCES people(id),       -- who this group is (faces in it become suggestions)
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Which detector scanned the photo (NULL = not scanned yet).
ALTER TABLE photos ADD COLUMN faces_scanned TEXT;
CREATE INDEX photos_unscanned ON photos(faces_scanned) WHERE faces_scanned IS NULL;
