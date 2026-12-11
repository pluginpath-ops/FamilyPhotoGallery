-- Alerts (issue #6), PR 4: the hourly sweep. Additive only (one nullable column); old code ignores it.
-- `since` is when this group's alert state was created or an admin switch was last turned on: the floor for "newly flagged" and
-- "newly overdue" admin news, so turning a switch on never brings a backlog of old items.
ALTER TABLE alert_state ADD COLUMN since TEXT;
