-- Duplicates by appearance: the same photo after editing, re-scanning or re-exporting (see public/js/lib/phash.js).
-- Fingerprints are made in the uploading browser; older photos are fingerprinted from their thumbnails by an
-- uploader's browser (Admin → Duplicates).

-- 32 hex digits (128 bits) of the photo's central part. NULL = not fingerprinted yet; '' = couldn't be (bad image).
ALTER TABLE photos ADD COLUMN phash TEXT;
CREATE INDEX photos_unhashed ON photos(id) WHERE phash IS NULL;

-- Pairs that look like the same photo. `b` is the newer one ("possible duplicate of #a").
CREATE TABLE dupe_pairs (
  a          INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  dist       INTEGER NOT NULL,                  -- fingerprint bits apart (0 = identical look)
  source     TEXT NOT NULL,                     -- 'upload' (uploaded anyway after the warning) | 'scan' (found later)
  status     TEXT NOT NULL DEFAULT 'open',      -- open | kept (someone looked and kept both)
  found_by   TEXT,                              -- device that found it
  decided_by TEXT,                              -- device that kept both
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
CREATE INDEX dupe_pairs_b ON dupe_pairs(b);
CREATE INDEX dupe_pairs_status ON dupe_pairs(status);
