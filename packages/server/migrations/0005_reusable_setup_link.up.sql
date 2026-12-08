-- A setup link can be downloaded again until the phone finishes setup: iPhone's security
-- delay discards the first download, so the person downloads again when the wait is over.
-- This counts downloads of the current link, to cap them and to tell the app which step it's on.
ALTER TABLE shade.enrollments ADD COLUMN profile_downloads integer NOT NULL DEFAULT 0;
-- Links already used under the one-download rule were downloaded once.
UPDATE shade.enrollments SET profile_downloads = 1 WHERE status = 'waiting' AND enroll_secret_hash IS NULL;
