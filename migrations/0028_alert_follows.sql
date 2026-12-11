-- Alerts (issue #6), PR 5: follows and the request classes. Additive only (two nullable columns); old code ignores them.
-- `tags_since` / `asks_since` are when the "tags" class (a_tags, a_me_tagged) or the "asks" class (a_answers, a_about_me, a_mine,
-- a_all_asks) last became active for this group (the first switch of the class turned on). They are the floor for event-based news, so
-- turning a switch on never brings a backlog, and turning a second switch of a class on never drops what the first one was holding.
ALTER TABLE alert_state ADD COLUMN tags_since TEXT;
ALTER TABLE alert_state ADD COLUMN asks_since TEXT;
