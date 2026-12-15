import type { SafeCommand } from "@phoneshade/profile-engine";
import type { Tx } from "../db.js";

export interface CommandRecord {
  uuid: string;
  enrollmentId: string;
  requestType: string;
  identifier: string | null;
  contentHash: string | null;
  status: string;
  createdAt: Date;
}

/** Records a command in the outbox. It is sent to NanoMDM after the transaction commits. */
export async function recordCommand(tx: Tx, enrollmentId: string, udid: string, c: SafeCommand): Promise<void> {
  await tx`
    INSERT INTO shade.commands (uuid, enrollment_id, udid, request_type, identifier, content_hash, xml)
    VALUES (${c.uuid}, ${enrollmentId}, ${udid}, ${c.requestType}, ${c.identifier}, ${c.contentHash}, ${c.xml})`;
}

export async function findCommand(tx: Tx, uuid: string): Promise<CommandRecord | null> {
  const [row] = await tx<CommandRecord[]>`
    SELECT uuid, enrollment_id, request_type, identifier, content_hash, status, created_at FROM shade.commands WHERE uuid = ${uuid}`;
  return row ?? null;
}

/** Notes what a non-profile command asked for (e.g. "bluetooth.off"), so a refusal can be undone. */
export async function labelCommand(tx: Tx, uuid: string, label: string): Promise<void> {
  await tx`UPDATE shade.commands SET identifier = ${label} WHERE uuid = ${uuid}`;
}

export async function setCommandStatus(tx: Tx, uuid: string, status: string): Promise<void> {
  await tx`UPDATE shade.commands SET status = ${status}, updated_at = now() WHERE uuid = ${uuid}`;
}

/** Whether a command of this type is still waiting for the phone, so it isn't queued twice. */
export async function hasPendingCommand(tx: Tx, enrollmentId: string, requestType: string): Promise<boolean> {
  const [row] = await tx`
    SELECT 1 AS x FROM shade.commands
    WHERE enrollment_id = ${enrollmentId} AND request_type = ${requestType} AND status IN ('queued', 'NotNow')
      AND created_at > now() - interval '1 hour'
    LIMIT 1`;
  return row !== undefined;
}

/**
 * Where a one-off setting recorded under this label stands on this phone: "done" once the
 * phone has ever accepted it, "refused" when its latest answer was no, otherwise "pending"
 * (not sent yet, or no answer yet).
 */
export async function labelledOutcome(tx: Tx, enrollmentId: string, label: string): Promise<"done" | "refused" | "pending"> {
  const [row] = await tx<{ done: boolean | null; latest: string | null }[]>`
    SELECT bool_or(status = 'Acknowledged') AS done, (array_agg(status ORDER BY created_at DESC))[1] AS latest
    FROM shade.commands WHERE enrollment_id = ${enrollmentId} AND identifier = ${label}`;
  if (row?.done) return "done";
  return row?.latest === "Error" || row?.latest === "CommandFormatError" ? "refused" : "pending";
}

/**
 * Whether a command recorded under this label has reached the phone, is on its way, or was
 * tried in the last day: so a one-off setting is sent once, and a refusal is not repeated
 * every time the phone checks in.
 */
export async function hasSettledOrRecentCommand(tx: Tx, enrollmentId: string, label: string): Promise<boolean> {
  const [row] = await tx`
    SELECT 1 AS x FROM shade.commands
    WHERE enrollment_id = ${enrollmentId} AND identifier = ${label}
      AND (status IN ('queued', 'NotNow', 'Acknowledged') OR created_at > now() - interval '1 day')
    LIMIT 1`;
  return row !== undefined;
}

/**
 * Takes this phone's outbox for sending, oldest first. The advisory lock means only one
 * replica sends a given phone's commands at a time, so they leave in order; another
 * replica that finds it taken simply skips.
 */
export async function lockOutbox(tx: Tx, enrollmentId: string): Promise<string[] | null> {
  const [lock] = await tx<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`outbox:${enrollmentId}`})) AS ok`;
  if (!lock?.ok) return null;
  const rows = await tx<{ uuid: string }[]>`
    SELECT uuid FROM shade.commands WHERE enrollment_id = ${enrollmentId} AND sent_at IS NULL ORDER BY seq LIMIT 50`;
  return rows.map((r) => r.uuid);
}

export async function markSent(tx: Tx, uuid: string): Promise<void> {
  await tx`UPDATE shade.commands SET sent_at = now(), xml = NULL WHERE uuid = ${uuid}`;
}

/** Phones with commands not yet sent. A send already in progress is skipped by its lock. */
export async function enrollmentsWithUnsent(tx: Tx): Promise<string[]> {
  const rows = await tx<{ enrollmentId: string }[]>`
    SELECT DISTINCT enrollment_id FROM shade.commands WHERE sent_at IS NULL LIMIT 50`;
  return rows.map((r) => r.enrollmentId);
}

/** NanoMDM itself keeps the command XML; Phone Shade keeps the bytes only until sent. */
export async function unsentCommand(tx: Tx, uuid: string): Promise<{ udid: string; xml: string } | null> {
  const [row] = await tx<{ udid: string; xml: string }[]>`SELECT udid, xml FROM shade.commands WHERE uuid = ${uuid} AND sent_at IS NULL`;
  return row ?? null;
}
