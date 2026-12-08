import type { Tx } from "../db.js";

/** When this phone's one trial began, or null if it never had one. */
export async function trialStart(tx: Tx, phoneHash: string): Promise<Date | null> {
  const [row] = await tx<{ startedAt: Date }[]>`SELECT started_at FROM shade.trials WHERE phone_hash = ${phoneHash}`;
  return row?.startedAt ?? null;
}

/** Records the start of a phone's trial. A phone that already has one keeps its first date. */
export async function recordTrial(tx: Tx, phoneHash: string, startedAt: Date): Promise<void> {
  await tx`INSERT INTO shade.trials (phone_hash, started_at) VALUES (${phoneHash}, ${startedAt}) ON CONFLICT (phone_hash) DO NOTHING`;
}

export async function insertLinkCode(tx: Tx, codeHash: Buffer, enrollmentId: string, expiresAt: Date): Promise<void> {
  await tx`INSERT INTO shade.link_codes (code_hash, enrollment_id, expires_at) VALUES (${codeHash}, ${enrollmentId}, ${expiresAt})`;
}

/** Uses up a code: returns its phone if it was live, and it never works again either way. */
export async function takeLinkCode(tx: Tx, codeHash: Buffer, now: Date): Promise<string | null> {
  const [row] = await tx<{ enrollmentId: string; expiresAt: Date }[]>`
    DELETE FROM shade.link_codes WHERE code_hash = ${codeHash} RETURNING enrollment_id, expires_at`;
  return row && row.expiresAt > now ? row.enrollmentId : null;
}

export async function deleteExpiredLinkCodes(tx: Tx, now: Date): Promise<void> {
  await tx`DELETE FROM shade.link_codes WHERE expires_at <= ${now}`;
}
