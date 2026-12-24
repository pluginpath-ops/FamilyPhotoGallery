-- The photos in the trash, without looking at every photo: the trash itself, and the tag counts (all tags, less the ones in the trash).
CREATE INDEX photos_trashed ON photos(id) WHERE deleted_at IS NOT NULL;
