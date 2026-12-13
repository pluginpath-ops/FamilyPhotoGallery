-- Which orientation a photo had when its faces were last looked for (the detector runs on the upright copy, so a photo scanned
-- sideways can miss faces and give weaker descriptors). When this differs from the photo's orientation now, the site suggests
-- "Re-check faces". Additive: one column and one small partial index (only photos that are flagged are in it).
ALTER TABLE photos ADD COLUMN faces_scan_o INTEGER;
-- Scanned photos: the orientation just before the first rotation after their faces were found (as in 0014), or, if never
-- rotated since, the one they have now.
UPDATE photos SET faces_scan_o = COALESCE(
  (SELECT CAST(json_extract(e.old_value, '$.o') AS INTEGER) FROM edits e
    WHERE e.entity = 'photo' AND e.entity_id = photos.id AND e.field = 'rotation'
      AND e.created_at > (SELECT MIN(f.created_at) FROM faces f WHERE f.photo_id = photos.id)
    ORDER BY e.id LIMIT 1),
  orientation)
WHERE faces_scanned IS NOT NULL AND EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = photos.id);
CREATE INDEX photos_recheck ON photos(id) WHERE faces_scan_o IS NOT NULL AND faces_scan_o <> orientation;
