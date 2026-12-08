-- Commands are written first and sent to NanoMDM after the transaction commits (an outbox),
-- so a command is never queued on a phone without a record to match its reply.
ALTER TABLE shade.commands ADD COLUMN seq bigserial;
ALTER TABLE shade.commands ADD COLUMN udid text;
ALTER TABLE shade.commands ADD COLUMN sent_at timestamptz;
-- The command's bytes, kept only until NanoMDM has them.
ALTER TABLE shade.commands ADD COLUMN xml text;
UPDATE shade.commands SET sent_at = created_at;
CREATE INDEX commands_unsent ON shade.commands (enrollment_id, seq) WHERE sent_at IS NULL;

-- When the current setup link was issued; setup must finish within 7 days of it.
ALTER TABLE shade.enrollments ADD COLUMN link_issued_at timestamptz;
UPDATE shade.enrollments SET link_issued_at = created_at WHERE status = 'waiting';
