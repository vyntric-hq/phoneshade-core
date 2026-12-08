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
