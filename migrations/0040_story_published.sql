-- When a story was first published (set once, the first time it stops being a draft; later changes back to a draft and
-- publishing again don't move it). Stories already published get their last-changed date as the best guess.
ALTER TABLE stories ADD COLUMN published_at TEXT;
UPDATE stories SET published_at = updated_at WHERE draft = 0 AND published_at IS NULL;
