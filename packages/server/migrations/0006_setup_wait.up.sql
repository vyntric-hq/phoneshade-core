-- When iPhone's security delay most likely started: the download that began it. Lets the
-- app and setup page say when the wait should be over. Set again by a download more than
-- two hours later (the earlier delay and the hour after it have passed).
ALTER TABLE shade.enrollments ADD COLUMN setup_wait_started_at timestamptz;
