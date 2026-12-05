-- "Taken around then" (a photo's details, and the dnear filter) finds the photos just before and after one in date
-- order by walking this index from where the photo sits, so it reads about a dozen rows instead of every dated photo.
CREATE INDEX photos_taken_order ON photos(date_from, date_to, COALESCE(scanned_at, uploaded_at), id)
  WHERE deleted_at IS NULL AND date_from IS NOT NULL;
