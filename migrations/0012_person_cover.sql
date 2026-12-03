-- A person's picture on the People page: one of their named faces, chosen by someone who knows which one is good.
-- NULL (or a face that's no longer theirs) = automatic: the clearest of their named faces.
ALTER TABLE people ADD COLUMN cover_face_id INTEGER;
