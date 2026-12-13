-- Face recrop marker (performance). The recrop check ran a full scan of every face on every visit by any browser that can upload,
-- even when nothing needed fixing. Now recrop_n is bumped by triggers whenever a photo's orientation changes, a photo comes back
-- from the bin, or a face is added; recrop_clean_n is the recrop_n at which a full scan last found nothing to fix. While they
-- are equal the check is answered from the two settings rows alone. Additive: two settings rows and three triggers.
INSERT OR IGNORE INTO settings (key, value) VALUES ('recrop_n', '1'), ('recrop_clean_n', '0');

CREATE TRIGGER photos_recrop_rotated AFTER UPDATE OF orientation ON photos
WHEN NEW.orientation IS NOT OLD.orientation
BEGIN
  UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'recrop_n';
END;

CREATE TRIGGER photos_recrop_restored AFTER UPDATE OF deleted_at ON photos
WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'recrop_n';
END;

CREATE TRIGGER faces_recrop_added AFTER INSERT ON faces
BEGIN
  UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'recrop_n';
END;
