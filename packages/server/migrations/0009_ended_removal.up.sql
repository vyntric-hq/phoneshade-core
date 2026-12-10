-- A phone whose plan has ended keeps nothing of Phone Shade's settings, and two weeks later
-- it stops being managed at all: the 'ended-removal' timer takes Phone Shade off it.
ALTER TABLE shade.timers DROP CONSTRAINT timers_kind_check;
ALTER TABLE shade.timers ADD CONSTRAINT timers_kind_check CHECK (kind IN ('shades-down', 'drift-check', 'housekeeping', 'plan-end', 'ended-removal'));
-- Phones already ended get the same two weeks, counted from now.
INSERT INTO shade.timers (key, kind, enrollment_id, due_at)
SELECT 'ended-removal:' || id, 'ended-removal', id, now() + interval '14 days'
FROM shade.enrollments WHERE status = 'active' AND plan_tier = 'ended'
ON CONFLICT (key) DO NOTHING;
