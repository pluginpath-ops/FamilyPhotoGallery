-- Face groups learn from names: unconfirmed faces are grouped with the person whose NAMED faces they look like
-- (see regroup() in public/js/lib/faces.js, which runs in a signed-in browser and posts the result).

-- "Not this person": a face left out of an "Are these X?" group is never suggested as X again.
CREATE TABLE face_not (
  face_id    INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  device_id  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (face_id, person_id)
);

-- faces_n counts naming changes; grouped_n is the faces_n the groups were last worked out from.
-- grouped_n starts behind so the first browser to open People regroups the faces found so far.
INSERT OR IGNORE INTO settings (key, value) VALUES ('faces_n', '1'), ('faces_grouped_n', '0');

