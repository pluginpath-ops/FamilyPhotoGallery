-- "Show my face on my circle": NULL = not answered (ask), 0 = no, 1 = yes. Goes with me_person_id: a different person, or none,
-- sets it back to NULL (linkPersonStmt in src/alertme.js). Additive: older code ignores it.
ALTER TABLE alert_prefs ADD COLUMN show_face INTEGER;
