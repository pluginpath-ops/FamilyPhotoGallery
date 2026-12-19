-- Gamification fixes after review (PR #124): points per person by browser or sync group (never by typed name),
-- once per outcome, and a weekly freeze that runs from the cron only.

-- Who answered a question, as a browser (answered_by stays the name shown). Older answers fall back to the name.
ALTER TABLE photo_questions ADD COLUMN answered_device TEXT;

-- Stories per frozen week, so the all-time Stories board needs no query of its own.
ALTER TABLE leaderboard_weeks ADD COLUMN stories INTEGER NOT NULL DEFAULT 0;

-- The first edit that put each person on a photo, for the frozen weeks ("first photo of someone who had none").
CREATE TABLE first_tags (
  person_id INTEGER PRIMARY KEY,
  edit_id   INTEGER NOT NULL
);
CREATE INDEX first_tags_edit ON first_tags(edit_id);

-- Frozen weeks were keyed by typed name ('n:...') before this: they are derived data, so the cron rebuilds them
-- with the new keys (src/gamification.js freezeWeeks). Only sites that ran the earlier branch have any.
DELETE FROM leaderboard_weeks;
DELETE FROM settings WHERE key = 'leaderboard_frozen_through';
