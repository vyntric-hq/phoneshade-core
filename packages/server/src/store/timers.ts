import type { Tx } from "../db.js";

export type TimerKind = "shades-down" | "drift-check" | "housekeeping" | "plan-end" | "ended-removal";

export interface Timer {
  key: string;
  kind: TimerKind;
  enrollmentId: string | null;
  dueAt: Date;
  attempts: number;
}

export function timerKey(kind: TimerKind, enrollmentId: string | null): string {
  return enrollmentId ? `${kind}:${enrollmentId}` : kind;
}

/** Creates or moves a timer. One timer per kind per phone. */
export async function schedule(tx: Tx, kind: TimerKind, enrollmentId: string | null, dueAt: Date): Promise<void> {
  await tx`
    INSERT INTO shade.timers (key, kind, enrollment_id, due_at) VALUES (${timerKey(kind, enrollmentId)}, ${kind}, ${enrollmentId}, ${dueAt})
    ON CONFLICT (key) DO UPDATE SET due_at = EXCLUDED.due_at, attempts = 0, last_error = NULL`;
}

export async function cancel(tx: Tx, kind: TimerKind, enrollmentId: string | null): Promise<void> {
  await tx`DELETE FROM shade.timers WHERE key = ${timerKey(kind, enrollmentId)}`;
}

/**
 * Claims the next due timer for this transaction. Other replicas skip the locked row, so
 * each timer runs once; if this replica dies mid-run the lock is released and another
 * replica picks it up.
 */
export async function claimDue(tx: Tx, now: Date): Promise<Timer | null> {
  const [row] = await tx<Timer[]>`
    SELECT key, kind, enrollment_id, due_at, attempts FROM shade.timers
    WHERE due_at <= ${now} ORDER BY due_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
  return row ?? null;
}

export async function finish(tx: Tx, key: string): Promise<void> {
  await tx`DELETE FROM shade.timers WHERE key = ${key}`;
}

export async function retryLater(tx: Tx, key: string, dueAt: Date, error: string): Promise<void> {
  await tx`UPDATE shade.timers SET due_at = ${dueAt}, attempts = attempts + 1, last_error = ${error.slice(0, 500)} WHERE key = ${key}`;
}

export async function findTimer(tx: Tx, kind: TimerKind, enrollmentId: string | null): Promise<Timer | null> {
  const [row] = await tx<Timer[]>`SELECT key, kind, enrollment_id, due_at, attempts FROM shade.timers WHERE key = ${timerKey(kind, enrollmentId)}`;
  return row ?? null;
}
