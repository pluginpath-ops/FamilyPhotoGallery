-- Before a picture file is deleted from storage, the app looks up whether another photo or face shows it too (src/stored.js).
-- Indexes only, so that is one quick lookup per file.
CREATE INDEX IF NOT EXISTS photos_display_key ON photos(display_key);
CREATE INDEX IF NOT EXISTS photos_mid_key ON photos(mid_key) WHERE mid_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_thumb_key ON photos(thumb_key);
CREATE INDEX IF NOT EXISTS faces_crop_key ON faces(crop_key) WHERE crop_key IS NOT NULL;
