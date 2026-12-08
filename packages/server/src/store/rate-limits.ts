import type { Tx } from "../db.js";

/**
 * Counts a request in a fixed window shared by every replica, and says whether it is
 * within the limit.
 */
export async function hit(tx: Tx, bucket: string, windowSeconds: number, limit: number, now: Date): Promise<boolean> {
  const windowStart = new Date(Math.floor(now.getTime() / (windowSeconds * 1000)) * windowSeconds * 1000);
  const [row] = await tx<{ count: number }[]>`
    INSERT INTO shade.rate_limits (bucket, window_start, count) VALUES (${bucket}, ${windowStart}, 1)
    ON CONFLICT (bucket, window_start) DO UPDATE SET count = shade.rate_limits.count + 1
    RETURNING count`;
  return (row?.count ?? 1) <= limit;
}

export async function prune(tx: Tx, before: Date): Promise<void> {
  await tx`DELETE FROM shade.rate_limits WHERE window_start < ${before}`;
}
