-- Duplicate check by file name: the uploaded file's name without .jpg/.jpeg, ASCII-lowercased
-- (the same rule as nameKey() in public/js/lib/names.js).
ALTER TABLE photos ADD COLUMN name_key TEXT;
UPDATE photos SET name_key = CASE
    WHEN lower(original_filename) LIKE '%.jpeg' THEN substr(lower(original_filename), 1, length(original_filename) - 5)
    WHEN lower(original_filename) LIKE '%.jpg' THEN substr(lower(original_filename), 1, length(original_filename) - 4)
    ELSE lower(original_filename) END
  WHERE original_filename IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_name_key ON photos(name_key);
