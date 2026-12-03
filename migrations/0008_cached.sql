-- Computed answers that every open tab asks for (the facet counts and the people list), kept for a few minutes so
-- each request reads one row instead of scanning every photo. D1's free plan allows 5M rows read a day.
CREATE TABLE cached (
  key   TEXT PRIMARY KEY,
  at    INTEGER NOT NULL,   -- ms since epoch when computed
  value TEXT NOT NULL       -- the JSON answer
);
