-- A level can gain settings when the catalog changes. A phone gets them only once its
-- person has agreed, unless they asked for updates to apply by themselves. agreed_keys is
-- the level's own settings as last agreed; NULL means "from before this existed" and is
-- filled in with the level as it stands the next time the phone is looked at.
ALTER TABLE shade.enrollments ADD COLUMN agreed_keys text[];
ALTER TABLE shade.enrollments ADD COLUMN auto_update boolean NOT NULL DEFAULT false;

-- Pro: a level plus the person's own switches, kept under a name to come back to.
CREATE TABLE shade.saved_setups (
  id text PRIMARY KEY,
  enrollment_id text NOT NULL REFERENCES shade.enrollments (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  preset text NOT NULL CHECK (preset IN ('basic', 'enhanced', 'maximum')),
  turned_on text[] NOT NULL DEFAULT '{}',
  turned_off text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, name)
);
CREATE INDEX saved_setups_enrollment ON shade.saved_setups (enrollment_id, created_at);
