-- Face crops (the small round pictures) are cut from the upright display copy, so they show the photo the way it
-- stood then. The boxes themselves don't depend on rotation, but the crops do: remember which orientation each crop
-- was cut at, so a browser that can upload re-cuts the crops of photos turned since (see /api/faces/recrop).
ALTER TABLE faces ADD COLUMN crop_o INTEGER;
-- Existing crops: the photo's orientation just before it was first rotated after the face was found, or, if it hasn't
-- been rotated since, its orientation now.
UPDATE faces SET crop_o = COALESCE(
  (SELECT CAST(json_extract(e.old_value, '$.o') AS INTEGER) FROM edits e
    WHERE e.entity = 'photo' AND e.entity_id = faces.photo_id AND e.field = 'rotation' AND e.created_at > faces.created_at
    ORDER BY e.id LIMIT 1),
  (SELECT p.orientation FROM photos p WHERE p.id = faces.photo_id));
