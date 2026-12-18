-- Structured names (issue #112). Three things per person, all optional but the display name (people.name, unchanged):
--   birth_name   the full name at birth, one free-text box ("Susan B. Palmer"); its surname is its last word.
--   other_names  a JSON list of { n: text, k: kind }: kind is married, nickname, spelled, legal or aka ("Also known as").
-- people.aliases stays: it is now the comma-separated names of kind 'aka' only, kept in step by the Worker, because those are the
-- names every browser has always been sent. The other kinds (a maiden or married name says something about someone's life) and the birth
-- name go only to trusted browsers and the admin (src/privacy.js). Existing aliases become 'aka' entries; nothing is guessed.
ALTER TABLE people ADD COLUMN birth_name TEXT;
ALTER TABLE people ADD COLUMN other_names TEXT NOT NULL DEFAULT '[]';
UPDATE people SET other_names = (
  SELECT json_group_array(json_object('n', n, 'k', 'aka')) FROM (
    SELECT trim(value) AS n FROM json_each('["' || replace(replace(replace(aliases, '\', ''), '"', ''), ',', '","') || '"]') WHERE trim(value) != ''))
WHERE trim(aliases) != '';
