-- Where someone is in a photo when no face was found for them (back of a head, a profile, a tiny or blurry face, a
-- baby): one point per person per photo, normalised (0..1) in the stored original's frame like face boxes, so it
-- survives rotation. Kept apart from `faces` so grouping, crops, look-alikes and face counts never see them.
-- x and y are NULL once the point has been removed: the row stays so its edits (entity 'point') keep pointing at it.
CREATE TABLE photo_points (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id  INTEGER NOT NULL REFERENCES people(id),
  x          REAL,
  y          REAL,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (photo_id, person_id)
);
CREATE INDEX photo_points_person ON photo_points(person_id);
