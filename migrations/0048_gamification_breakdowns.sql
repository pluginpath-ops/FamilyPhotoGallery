-- Store weekly breakdown counts in leaderboard_weeks so all-time Faces / Details / Uploads
-- never drop history after weeks freeze, and index edits(entity, field, status, created_at) for fast scoring.
ALTER TABLE leaderboard_weeks ADD COLUMN faces INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leaderboard_weeks ADD COLUMN details INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leaderboard_weeks ADD COLUMN uploads INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS edits_scoring ON edits(entity, field, status, created_at);
