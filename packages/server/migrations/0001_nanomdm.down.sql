DROP VIEW IF EXISTS view_queue;
DROP TABLE IF EXISTS cert_auth_associations, push_certs, enrollment_queue, command_results, commands, enrollments, users, devices CASCADE;
DROP FUNCTION IF EXISTS update_current_timestamp();
