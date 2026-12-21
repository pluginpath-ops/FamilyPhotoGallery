-- What a person has already seen, so a dot clears on all their devices. who: 'g:<sync_id>' or 'd:<device_id>', as in stars.
-- Written only when something is looked at (POST /api/seen), never on an ordinary visit. Additive: older code ignores it.
CREATE TABLE seen_marks (
  who         TEXT PRIMARY KEY,
  photo_id    INTEGER,   -- the newest photo id when they last looked at the new photos
  photo_at    TEXT,      -- when that was ("since Tue, Dec 15"); NULL when only known from what a browser kept before this table
  change_id   INTEGER,   -- the newest What's new entry seen
  points_week TEXT       -- the week (its Monday) whose points dot they've seen
);
