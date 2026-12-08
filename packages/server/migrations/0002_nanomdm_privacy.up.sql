-- NanoMDM keeps the raw check-in messages a phone sends, which include its serial number,
-- device name, and on supervised phones an unlock token. Phone Shade needs none of them:
-- NanoMDM itself only needs the UDID, the identity certificate, and the push token (kept
-- in the enrollments table). This trigger drops the rest before it is ever written.
CREATE FUNCTION shade_redact_device() RETURNS TRIGGER AS $$
BEGIN
    NEW.serial_number = NULL;
    NEW.unlock_token = NULL;
    NEW.unlock_token_at = NULL;
    NEW.authenticate = 'redacted';
    NEW.token_update = NULL;
    NEW.bootstrap_token_b64 = NULL;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER shade_redact_device BEFORE INSERT OR UPDATE ON devices
    FOR EACH ROW EXECUTE PROCEDURE shade_redact_device();
