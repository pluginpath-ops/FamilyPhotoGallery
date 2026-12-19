-- Gamification: weekly leaderboard snapshots (lagging 1-week closeout),
-- bounty albums, admin points mute, and per-field boolean vouching on photos.

-- Frozen weekly scores once a week has passed its 1-week grace/closeout period.
CREATE TABLE leaderboard_weeks (
  week_start   TEXT NOT NULL,     -- ISO Monday YYYY-MM-DD (UTC)
  who          TEXT NOT NULL,     -- 'g:<sync_id>' or 'n:<lower_name>'
  name         TEXT NOT NULL,     -- display name when frozen
  points       INTEGER NOT NULL,  -- points earned during week (excl. streak bonus)
  streak_len   INTEGER NOT NULL,  -- consecutive qualifying weeks ending this week
  streak_bonus INTEGER NOT NULL,  -- 0 | 20 | 40 | 60
  frozen_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (week_start, who)
);
CREATE INDEX leaderboard_weeks_who ON leaderboard_weeks(who);

-- Optional bounty album flag: edits/names/answers inside earn 2x points.
ALTER TABLE albums ADD COLUMN is_bounty INTEGER NOT NULL DEFAULT 0;

-- Admin points mute: device keeps full edit/upload access, excluded from scoring/leaderboard.
ALTER TABLE devices ADD COLUMN points_muted INTEGER NOT NULL DEFAULT 0;

-- Per-field vouching on photos (private 'by' key stripped before API responses).
-- Cleared automatically whenever the field is edited.
ALTER TABLE photos ADD COLUMN vouches_json TEXT NOT NULL DEFAULT '{}';

-- Append-only event log for vouch/confirmation points & daily cap enforcement.
CREATE TABLE vouch_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field      TEXT NOT NULL,
  device_id  TEXT NOT NULL REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX vouch_events_device ON vouch_events(device_id, created_at);
CREATE INDEX vouch_events_photo ON vouch_events(photo_id, field);

-- Configurable daily upload age-bonus points cap (0 = unlimited).
INSERT OR IGNORE INTO settings (key, value) VALUES ('upload_points_cap_per_day', '0');
