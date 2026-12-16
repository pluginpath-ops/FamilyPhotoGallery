-- An album's own "About" text: one story (stories PR) shown above the album's photos. NULL = none. The story is an ordinary story
-- (history, drafts, links, search) that also links to the album.
ALTER TABLE albums ADD COLUMN story_id INTEGER REFERENCES stories(id);
