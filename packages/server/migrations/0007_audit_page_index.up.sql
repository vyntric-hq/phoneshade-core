-- History pages read by id within a phone, newest first.
CREATE INDEX audit_log_enrollment_id ON shade.audit_log (enrollment_id, id DESC);
