-- The newest question a person has seen in Needs info, for its dot: open questions other people asked after it are new to them.
-- Goes with the other marks (0052): shared by a person's joined devices, and it only moves forward. Additive: older code ignores it.
-- Everyone starts from today, so questions asked before this don't all turn up as new.
ALTER TABLE seen_marks ADD COLUMN question_id INTEGER;
UPDATE seen_marks SET question_id = (SELECT COALESCE(MAX(id), 0) FROM photo_questions);
