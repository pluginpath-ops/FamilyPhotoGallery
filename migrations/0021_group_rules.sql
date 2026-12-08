-- People groups as rules (issue #20; alerts, issue #6, will follow the same groups). A group is its hand-picked people
-- (person_group_members, as before) plus an optional rule: JSON { branches: [{ k, of }], partners }, worked out from the
-- family links every time it's used (public/js/lib/group.js), so people added to the tree later are included.
-- Additive: older code ignores the column and sees only the hand-picked people.
ALTER TABLE person_groups ADD COLUMN rule TEXT;
