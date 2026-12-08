import type { Tx } from "../db.js";

export type Actor = "you" | "phone-shade" | "your-phone" | "support";

export interface AuditEntry {
  at: Date;
  actor: Actor;
  action: string;
  detail: Record<string, unknown>;
}

export async function audit(tx: Tx, enrollmentId: string, actor: Actor, action: string, detail: Record<string, unknown> = {}): Promise<void> {
  await tx`INSERT INTO shade.audit_log (enrollment_id, actor, action, detail) VALUES (${enrollmentId}, ${actor}, ${action}, ${tx.json(detail as never)})`;
}

export async function recentAudit(tx: Tx, enrollmentId: string, limit = 50): Promise<AuditEntry[]> {
  return tx<AuditEntry[]>`
    SELECT at, actor, action, detail FROM shade.audit_log WHERE enrollment_id = ${enrollmentId}
    ORDER BY at DESC, id DESC LIMIT ${Math.min(limit, 200)}`;
}

/** One page of a phone's history, newest first. `before` is the cursor the previous page returned. */
export async function auditPage(tx: Tx, enrollmentId: string, before: string | null, limit: number): Promise<{ entries: AuditEntry[]; next: string | null }> {
  const size = Math.max(1, Math.min(limit, 100));
  const rows = await tx<(AuditEntry & { id: string })[]>`
    SELECT id::text AS id, at, actor, action, detail FROM shade.audit_log
    WHERE enrollment_id = ${enrollmentId} ${before === null ? tx`` : tx`AND id < ${before}::bigint`}
    ORDER BY id DESC LIMIT ${size + 1}`;
  const page = rows.slice(0, size);
  return {
    entries: page.map(({ at, actor, action, detail }) => ({ at, actor, action, detail })),
    next: rows.length > size ? page[page.length - 1]!.id : null,
  };
}
