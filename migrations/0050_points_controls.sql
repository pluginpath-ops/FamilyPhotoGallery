-- Per-person admin points controls: score reset (start from base_points after reset_at)
-- and optional exclusion of upload age bonuses. Keyed by `who` ('g:<sync_id>' or 'd:<device_id>').
CREATE TABLE points_controls (
  who             TEXT PRIMARY KEY,
  reset_at        TEXT,                       -- SQLite UTC 'YYYY-MM-DD HH:MM:SS': ignore points before this
  base_points     INTEGER NOT NULL DEFAULT 0, -- starting score after reset_at
  exclude_uploads INTEGER NOT NULL DEFAULT 0, -- 1 = skip upload age bonuses for this person
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
