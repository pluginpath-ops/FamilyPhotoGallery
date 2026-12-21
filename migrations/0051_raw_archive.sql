-- The raw archive: the camera RAW (or slide capture) a photo was made from, kept in a separate R2 bucket (binding RAW_BUCKET,
-- default storage class Infrequent Access) that the Worker can only read. The offline script (npm run raw-archive) uploads the
-- files with the admin's own wrangler login and records them here through POST /api/admin/raw-archive, which checks the object
-- exists with this size first. Several photos made from one RAW share its key.
ALTER TABLE photos ADD COLUMN raw_archive_key TEXT;      -- raw/<sha256>.<ext> in RAW_BUCKET
ALTER TABLE photos ADD COLUMN raw_archive_name TEXT;     -- the file's name as found on disk: the download name
ALTER TABLE photos ADD COLUMN raw_archive_bytes INTEGER;
ALTER TABLE photos ADD COLUMN raw_archive_at TEXT;       -- when it was recorded
CREATE INDEX IF NOT EXISTS photos_raw_archive ON photos(raw_archive_key) WHERE raw_archive_key IS NOT NULL;
