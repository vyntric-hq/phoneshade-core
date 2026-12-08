DROP TABLE IF EXISTS shade.link_codes;
DROP TABLE IF EXISTS shade.trials;
DELETE FROM shade.timers WHERE kind = 'plan-end';
ALTER TABLE shade.timers DROP CONSTRAINT timers_kind_check;
ALTER TABLE shade.timers ADD CONSTRAINT timers_kind_check CHECK (kind IN ('shades-down', 'drift-check', 'housekeeping'));
ALTER TABLE shade.enrollments
    DROP CONSTRAINT IF EXISTS enrollments_dns_pair,
    DROP COLUMN IF EXISTS dns_id,
    DROP COLUMN IF EXISTS dns_provider,
    DROP COLUMN IF EXISTS turned_off,
    DROP COLUMN IF EXISTS turned_on,
    DROP COLUMN IF EXISTS plan_until,
    DROP COLUMN IF EXISTS plan_tier;
