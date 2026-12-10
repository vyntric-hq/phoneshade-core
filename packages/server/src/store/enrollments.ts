import type { PresetId } from "@phoneshade/catalog";
import type { Tx } from "../db.js";

export type EnrollmentStatus = "waiting" | "active" | "removed";

export interface Enrollment {
  id: string;
  status: EnrollmentStatus;
  udid: string | null;
  preset: PresetId;
  cameraOff: boolean;
  bluetoothOff: boolean;
  pausedAt: Date | null;
  pauseUntil: Date | null;
  supervised: boolean | null;
  osVersion: string | null;
  model: string | null;
  passcodePresent: boolean | null;
  activationLock: boolean | null;
  lastSeenAt: Date | null;
  enrollSecretExpiresAt: Date | null;
  linkIssuedAt: Date | null;
  /** How many times the current setup link has been downloaded. */
  profileDownloads: number;
  /** The download that most likely started iPhone's security delay. */
  setupWaitStartedAt: Date | null;
  planTier: PlanTier;
  /** When the tier runs out; core moves the phone to "ended" then. Null for no end (and for "ended"). */
  planUntil: Date | null;
  turnedOn: string[];
  turnedOff: string[];
  dnsProvider: "nextdns" | "controld" | null;
  dnsId: string | null;
  /** The level's own settings as the person last agreed to them; null until first recorded. */
  agreedKeys: string[] | null;
  /** New settings in the level apply without asking. */
  autoUpdate: boolean;
  createdAt: Date;
}

export type PlanTier = "trial" | "starter" | "pro" | "ended";

export type ProfileState = "installing" | "installed" | "removing" | "failed";

export interface DeviceProfile {
  identifier: string;
  contentHash: string;
  payloadUuid: string;
  state: ProfileState;
  commandUuid: string | null;
  error: string | null;
  updatedAt: Date;
}

export type ChecklistState = "todo" | "done" | "skipped" | "later";

const COLUMNS = `id, status, udid, preset, camera_off, bluetooth_off, paused_at, pause_until, supervised, os_version,
  model, passcode_present, activation_lock, last_seen_at, enroll_secret_expires_at, link_issued_at, profile_downloads, setup_wait_started_at,
  plan_tier, plan_until, turned_on, turned_off, dns_provider, dns_id, agreed_keys, auto_update, created_at`;

export async function insertEnrollment(
  tx: Tx,
  e: { id: string; tokenHash: Buffer; enrollSecretHash: Buffer; enrollSecretExpiresAt: Date; linkIssuedAt: Date; preset: PresetId; planUntil: Date; agreedKeys: string[] },
): Promise<void> {
  await tx`
    INSERT INTO shade.enrollments (id, token_hash, enroll_secret_hash, enroll_secret_expires_at, link_issued_at, status, preset, plan_tier, plan_until, agreed_keys)
    VALUES (${e.id}, ${e.tokenHash}, ${e.enrollSecretHash}, ${e.enrollSecretExpiresAt}, ${e.linkIssuedAt}, 'waiting', ${e.preset}, 'trial', ${e.planUntil}, ${e.agreedKeys})`;
}

/** Looks up by bearer token hash. Locks the row when called inside a transaction with lock: true. */
export async function findByTokenHash(tx: Tx, tokenHash: Buffer, opts: { lock?: boolean } = {}): Promise<Enrollment | null> {
  const rows = opts.lock
    ? await tx.unsafe<Enrollment[]>(`SELECT ${COLUMNS} FROM shade.enrollments WHERE token_hash = $1 FOR UPDATE`, [tokenHash])
    : await tx.unsafe<Enrollment[]>(`SELECT ${COLUMNS} FROM shade.enrollments WHERE token_hash = $1`, [tokenHash]);
  return rows[0] ?? null;
}

export async function findById(tx: Tx, id: string, opts: { lock?: boolean } = {}): Promise<Enrollment | null> {
  const rows = await tx.unsafe<Enrollment[]>(
    `SELECT ${COLUMNS} FROM shade.enrollments WHERE id = $1${opts.lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  return rows[0] ?? null;
}

export async function findByUdid(tx: Tx, udid: string, opts: { lock?: boolean } = {}): Promise<Enrollment | null> {
  const rows = await tx.unsafe<Enrollment[]>(
    `SELECT ${COLUMNS} FROM shade.enrollments WHERE udid = $1${opts.lock ? " FOR UPDATE" : ""}`,
    [udid],
  );
  return rows[0] ?? null;
}

/** The setup a link belongs to, whatever its state, so the setup page can say what's next. */
export async function findBySetupLink(tx: Tx, secretHash: Buffer): Promise<Enrollment | null> {
  const rows = await tx.unsafe<Enrollment[]>(`SELECT ${COLUMNS} FROM shade.enrollments WHERE enroll_secret_hash = $1`, [secretHash]);
  return rows[0] ?? null;
}

/** The enrollment a download link belongs to, if the link can still be downloaded. Locks the row. */
export async function findByEnrollSecret(tx: Tx, secretHash: Buffer, now: Date): Promise<Enrollment | null> {
  const rows = await tx.unsafe<Enrollment[]>(
    `SELECT ${COLUMNS} FROM shade.enrollments
     WHERE enroll_secret_hash = $1 AND enroll_secret_expires_at > $2 AND status = 'waiting' FOR UPDATE`,
    [secretHash, now],
  );
  return rows[0] ?? null;
}

type Patch = Partial<{
  status: EnrollmentStatus;
  udid: string | null;
  preset: PresetId;
  cameraOff: boolean;
  bluetoothOff: boolean;
  pausedAt: Date | null;
  pauseUntil: Date | null;
  supervised: boolean | null;
  osVersion: string | null;
  model: string | null;
  passcodePresent: boolean | null;
  activationLock: boolean | null;
  lastSeenAt: Date;
  enrollSecretHash: Buffer | null;
  enrollSecretExpiresAt: Date | null;
  linkIssuedAt: Date | null;
  profileDownloads: number;
  setupWaitStartedAt: Date | null;
  planTier: PlanTier;
  planUntil: Date | null;
  turnedOn: string[];
  turnedOff: string[];
  dnsProvider: "nextdns" | "controld" | null;
  dnsId: string | null;
  agreedKeys: string[];
  autoUpdate: boolean;
}>;

const PATCH_COLUMNS: Record<keyof Patch, string> = {
  status: "status",
  udid: "udid",
  preset: "preset",
  cameraOff: "camera_off",
  bluetoothOff: "bluetooth_off",
  pausedAt: "paused_at",
  pauseUntil: "pause_until",
  supervised: "supervised",
  osVersion: "os_version",
  model: "model",
  passcodePresent: "passcode_present",
  activationLock: "activation_lock",
  lastSeenAt: "last_seen_at",
  enrollSecretHash: "enroll_secret_hash",
  enrollSecretExpiresAt: "enroll_secret_expires_at",
  linkIssuedAt: "link_issued_at",
  profileDownloads: "profile_downloads",
  setupWaitStartedAt: "setup_wait_started_at",
  planTier: "plan_tier",
  planUntil: "plan_until",
  turnedOn: "turned_on",
  turnedOff: "turned_off",
  dnsProvider: "dns_provider",
  dnsId: "dns_id",
  agreedKeys: "agreed_keys",
  autoUpdate: "auto_update",
};

export async function updateEnrollment(tx: Tx, id: string, patch: Patch): Promise<void> {
  const keys = (Object.keys(patch) as (keyof Patch)[]).filter((k) => patch[k] !== undefined);
  if (keys.length === 0) return;
  const sets = keys.map((k, i) => `${PATCH_COLUMNS[k]} = $${i + 2}`).join(", ");
  const values = keys.map((k) => patch[k] as never);
  await tx.unsafe(`UPDATE shade.enrollments SET ${sets}, updated_at = now() WHERE id = $1`, [id, ...values]);
}

export async function deleteEnrollment(tx: Tx, id: string): Promise<void> {
  await tx`DELETE FROM shade.enrollments WHERE id = ${id}`;
}

export async function listProfiles(tx: Tx, enrollmentId: string): Promise<DeviceProfile[]> {
  return tx<DeviceProfile[]>`
    SELECT identifier, content_hash, payload_uuid, state, command_uuid, error, updated_at
    FROM shade.device_profiles WHERE enrollment_id = ${enrollmentId} ORDER BY identifier`;
}

export async function upsertProfile(
  tx: Tx,
  enrollmentId: string,
  p: { identifier: string; contentHash: string; payloadUuid: string; state: ProfileState; commandUuid: string | null; error?: string | null },
): Promise<void> {
  await tx`
    INSERT INTO shade.device_profiles (enrollment_id, identifier, content_hash, payload_uuid, state, command_uuid, error)
    VALUES (${enrollmentId}, ${p.identifier}, ${p.contentHash}, ${p.payloadUuid}, ${p.state}, ${p.commandUuid}, ${p.error ?? null})
    ON CONFLICT (enrollment_id, identifier) DO UPDATE SET
      content_hash = EXCLUDED.content_hash, payload_uuid = EXCLUDED.payload_uuid, state = EXCLUDED.state,
      command_uuid = EXCLUDED.command_uuid, error = EXCLUDED.error, updated_at = now()`;
}

export async function setProfileState(
  tx: Tx,
  enrollmentId: string,
  identifier: string,
  state: ProfileState,
  opts: { onlyIfCommand: string; error?: string | null },
): Promise<void> {
  // Only the reply to the latest command for this profile may change its state.
  await tx`
    UPDATE shade.device_profiles SET state = ${state}, error = ${opts.error ?? null}, updated_at = now()
    WHERE enrollment_id = ${enrollmentId} AND identifier = ${identifier} AND command_uuid = ${opts.onlyIfCommand}`;
}

export async function deleteProfile(tx: Tx, enrollmentId: string, identifier: string, opts: { onlyIfCommand?: string } = {}): Promise<void> {
  if (opts.onlyIfCommand) {
    await tx`DELETE FROM shade.device_profiles WHERE enrollment_id = ${enrollmentId} AND identifier = ${identifier} AND command_uuid = ${opts.onlyIfCommand}`;
  } else {
    await tx`DELETE FROM shade.device_profiles WHERE enrollment_id = ${enrollmentId} AND identifier = ${identifier}`;
  }
}

export async function deleteAllProfiles(tx: Tx, enrollmentId: string): Promise<void> {
  await tx`DELETE FROM shade.device_profiles WHERE enrollment_id = ${enrollmentId}`;
}

export async function listChecklist(tx: Tx, enrollmentId: string): Promise<{ key: string; state: ChecklistState; updatedAt: Date }[]> {
  return tx`SELECT key, state, updated_at FROM shade.checklist WHERE enrollment_id = ${enrollmentId} ORDER BY key LIMIT 500`;
}

export async function setChecklist(tx: Tx, enrollmentId: string, key: string, state: ChecklistState): Promise<void> {
  await tx`
    INSERT INTO shade.checklist (enrollment_id, key, state) VALUES (${enrollmentId}, ${key}, ${state})
    ON CONFLICT (enrollment_id, key) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
}
