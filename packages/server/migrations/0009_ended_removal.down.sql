DELETE FROM shade.timers WHERE kind = 'ended-removal';
ALTER TABLE shade.timers DROP CONSTRAINT timers_kind_check;
ALTER TABLE shade.timers ADD CONSTRAINT timers_kind_check CHECK (kind IN ('shades-down', 'drift-check', 'housekeeping', 'plan-end'));
