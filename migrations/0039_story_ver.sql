-- A story's version: goes up by one each time its title, text, date, draft state or deletion changes. A browser sends the
-- version it last saw with a save, and the server refuses the save if the story has changed since (nobody's work is
-- quietly overwritten by someone else's older copy). Link changes don't move it.
ALTER TABLE stories ADD COLUMN ver INTEGER NOT NULL DEFAULT 0;
