-- Photos that start as a HEIC. The HEIC is kept as uploaded (the "source", s/<sha>.heic); the photo's own file (orig_key)
-- is a full-size JPEG the Worker made from it with Cloudflare Images, so downloads can have the details written in.
-- source_sha256 lets "already uploaded?" recognise the HEIC itself, not just the JPEG made from it.
-- Other formats (PNG, GIF, WebP, AVIF) need none of this: their file is orig_key itself (o/<sha>.png and so on).
ALTER TABLE photos ADD COLUMN source_key TEXT;
ALTER TABLE photos ADD COLUMN source_sha256 TEXT;
ALTER TABLE photos ADD COLUMN source_bytes INTEGER;
CREATE UNIQUE INDEX photos_source_sha ON photos(source_sha256) WHERE source_sha256 IS NOT NULL;
