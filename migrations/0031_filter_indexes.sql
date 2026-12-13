-- Small partial indexes so the star, thumbs-down, request, question and waiting-for-approval filters look up only the photos
-- that have one (a handful), instead of reading every photo. The WHERE here must match the filter's text in src/photos.js.
CREATE INDEX photos_starred ON photos(id) WHERE stars > 0;
CREATE INDEX photos_downed ON photos(id) WHERE downs > 0;
CREATE INDEX photos_requested ON photos(id) WHERE requests > 0;
CREATE INDEX photos_asked ON photos(id) WHERE asked IS NOT NULL;
CREATE INDEX photos_provisional ON photos(id) WHERE provisional_json != '{}';
-- The admin's "flagged for deletion" count (src/nudge.js), recounted every few minutes: now it reads only the flagged photos.
CREATE INDEX photos_flagged ON photos(id) WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL;
