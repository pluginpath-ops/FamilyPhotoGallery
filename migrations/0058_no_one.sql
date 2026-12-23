-- "No one to name": one built-in entry in People, with a fixed id the code knows (public/js/lib/noone.js), for a photo where there is
-- nobody to name. Data only; no new table or column. hidden = 1 keeps it out of everywhere people are listed or picked, since all of
-- those read hidden = 0. Real people are numbered from 1, so -1 is free on every site and nobody is renumbered.
INSERT INTO people (id, name, hidden, in_tree) VALUES (-1, 'No one to name', 1, 0);

-- Photos where every face found has already been marked "Not a face", and nobody is named, have their answer: from here on the app
-- gives it when the last face is marked. (Not while someone is asking who is in one. There is no edit to log these under: an edit
-- needs the browser that made it.) 'qqpm1' is how the search index writes person -1.
UPDATE photos SET people_json = '[-1]', rev = (SELECT CAST(value AS INTEGER) + 1 FROM settings WHERE key = 'rev')
 WHERE deleted_at IS NULL AND people_json = '[]' AND (asked IS NULL OR asked NOT LIKE '%people%')
   AND EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = photos.id)
   AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = photos.id AND f.status <> 'rejected');
INSERT OR IGNORE INTO photo_people (photo_id, person_id, pos) SELECT id, -1, 0 FROM photos WHERE people_json = '[-1]';
UPDATE photos_fts SET body = body || ' qqpm1' WHERE rowid IN (SELECT id FROM photos WHERE people_json = '[-1]');
UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev';
DELETE FROM cached WHERE key IN ('facets', 'people', 'collections', 'together');
