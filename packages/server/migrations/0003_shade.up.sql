-- Phone Shade's own tables. Everything about one phone hangs off shade.enrollments and is
-- deleted with it.

CREATE TABLE shade.enrollments (
    id                       text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,128}$'),
    -- sha256 of the app's bearer token; the token itself is never stored.
    token_hash               bytea NOT NULL UNIQUE,
    -- sha256 of the one-time link the enrollment profile is downloaded from.
    enroll_secret_hash       bytea UNIQUE,
    enroll_secret_expires_at timestamptz,
    status                   text NOT NULL CHECK (status IN ('waiting', 'active', 'removed')),
    -- NanoMDM's ID for the phone. Set at the first check-in, cleared when Phone Shade is removed.
    udid                     text UNIQUE,
    preset                   text NOT NULL CHECK (preset IN ('basic', 'enhanced', 'maximum')),
    camera_off               boolean NOT NULL DEFAULT false,
    bluetooth_off            boolean NOT NULL DEFAULT false,
    -- Shades Up: paused_at set means paused; pause_until null means until turned back on.
    paused_at                timestamptz,
    pause_until              timestamptz,
    supervised               boolean,
    os_version               text,
    model                    text,
    passcode_present         boolean,
    activation_lock          boolean,
    last_seen_at             timestamptz,
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),
    CHECK (pause_until IS NULL OR paused_at IS NOT NULL)
);

-- What Phone Shade believes is installed on the phone, per profile.
CREATE TABLE shade.device_profiles (
    enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    identifier    text NOT NULL,
    content_hash  text NOT NULL,
    payload_uuid  text NOT NULL,
    state         text NOT NULL CHECK (state IN ('installing', 'installed', 'removing', 'failed')),
    command_uuid  text,
    error         text,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (enrollment_id, identifier)
);

-- Commands sent through NanoMDM, so a phone's reply can be matched to what was asked.
CREATE TABLE shade.commands (
    uuid          text PRIMARY KEY,
    enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    request_type  text NOT NULL,
    identifier    text,
    content_hash  text,
    status        text NOT NULL DEFAULT 'queued',
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commands_enrollment ON shade.commands (enrollment_id, created_at DESC);

CREATE TABLE shade.checklist (
    enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    key           text NOT NULL,
    state         text NOT NULL CHECK (state IN ('todo', 'done', 'skipped', 'later')),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (enrollment_id, key)
);

-- Work due at a time. Every replica polls; a row is claimed with FOR UPDATE SKIP LOCKED,
-- so each timer runs on exactly one replica.
CREATE TABLE shade.timers (
    key           text PRIMARY KEY,
    kind          text NOT NULL CHECK (kind IN ('shades-down', 'drift-check', 'housekeeping')),
    enrollment_id text REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    due_at        timestamptz NOT NULL,
    attempts      integer NOT NULL DEFAULT 0,
    last_error    text
);
CREATE INDEX timers_due ON shade.timers (due_at);

-- Everything Phone Shade did to a phone, and why. Shown to the user.
CREATE TABLE shade.audit_log (
    id            bigserial PRIMARY KEY,
    enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
    at            timestamptz NOT NULL DEFAULT now(),
    actor         text NOT NULL CHECK (actor IN ('you', 'phone-shade', 'your-phone', 'support')),
    action        text NOT NULL,
    detail        jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_enrollment ON shade.audit_log (enrollment_id, at DESC);

-- Fixed-window request counters for rate limits, shared by every replica.
CREATE TABLE shade.rate_limits (
    bucket       text NOT NULL,
    window_start timestamptz NOT NULL,
    count        integer NOT NULL,
    PRIMARY KEY (bucket, window_start)
);

INSERT INTO shade.timers (key, kind, due_at) VALUES ('housekeeping', 'housekeeping', now());
