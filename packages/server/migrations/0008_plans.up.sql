-- Plans: which tier a phone is on and until when. A new phone starts on a seven-day trial
-- before any account exists; the website backend extends, changes or ends it.
ALTER TABLE shade.enrollments
    ADD COLUMN plan_tier    text NOT NULL DEFAULT 'trial' CHECK (plan_tier IN ('trial', 'starter', 'pro', 'ended')),
    ADD COLUMN plan_until   timestamptz,
    -- The person's own switches on top of the level (Pro), as catalog keys.
    ADD COLUMN turned_on    text[] NOT NULL DEFAULT '{}',
    ADD COLUMN turned_off   text[] NOT NULL DEFAULT '{}',
    -- Their own encrypted lookup service (Pro); Phone Shade's filtering steps aside for it.
    ADD COLUMN dns_provider text CHECK (dns_provider IN ('nextdns', 'controld')),
    ADD COLUMN dns_id       text,
    ADD CONSTRAINT enrollments_dns_pair CHECK ((dns_provider IS NULL) = (dns_id IS NULL));

-- Phones set up before plans existed get a full trial from today.
UPDATE shade.enrollments SET plan_until = now() + interval '7 days' WHERE status <> 'removed';

ALTER TABLE shade.timers DROP CONSTRAINT timers_kind_check;
ALTER TABLE shade.timers ADD CONSTRAINT timers_kind_check CHECK (kind IN ('shades-down', 'drift-check', 'housekeeping', 'plan-end'));
INSERT INTO shade.timers (key, kind, enrollment_id, due_at)
    SELECT 'plan-end:' || id, 'plan-end', id, plan_until FROM shade.enrollments WHERE plan_until IS NOT NULL;

-- One trial per phone: a one-way hash of the phone's hardware ID and when its trial began.
-- Kept after the phone is removed, so setting up again doesn't start another trial.
CREATE TABLE shade.trials (
    phone_hash text PRIMARY KEY,
    started_at timestamptz NOT NULL
);

-- Phones already set up have started theirs today (the same hash the server computes).
INSERT INTO shade.trials (phone_hash, started_at)
    SELECT encode(sha256(convert_to('phoneshade:phone:' || udid, 'UTF8')), 'hex'), now()
    FROM shade.enrollments WHERE udid IS NOT NULL
    ON CONFLICT (phone_hash) DO NOTHING;

-- Short-lived, single-use codes the app hands to the website so it learns which phone a
-- signed-in person is holding, without the app sharing its token. Only the hash is stored.
CREATE TABLE shade.link_codes (
    code_hash     bytea PRIMARY KEY,
    enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    expires_at    timestamptz NOT NULL
);
CREATE INDEX link_codes_expiry ON shade.link_codes (expires_at);
