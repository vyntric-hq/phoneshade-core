import type { DeviceService } from "./app/device-service.js";
import type { Sql } from "./db.js";
import * as timers from "./store/timers.js";

const IDLE_MS = 5_000;
const MAX_BACKOFF_MS = 30 * 60_000;

/**
 * Runs due timers (Shades Up ending, drift checks, housekeeping). Every replica runs one;
 * claimDue's row lock makes sure each timer runs once. A failing timer is retried with
 * backoff instead of blocking the others.
 */
export function startWorker(deps: { sql: Sql; service: DeviceService; now: () => Date; log: (m: string, f?: Record<string, unknown>) => void }): () => Promise<void> {
  let stopped = false;
  let wake: (() => void) | null = null;

  const runOne = async (): Promise<boolean> =>
    deps.sql.begin(async (tx) => {
      const t = await timers.claimDue(tx, deps.now());
      if (!t) return false;
      try {
        await tx.savepoint((sp) => deps.service.runTimer(sp, t));
      } catch (err) {
        const backoff = Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** t.attempts);
        await timers.retryLater(tx, t.key, new Date(deps.now().getTime() + backoff), (err as Error).message);
        deps.log("timer failed", { kind: t.kind, attempts: t.attempts + 1, error: (err as Error).name });
      }
      return true;
    }) as Promise<boolean>;

  const loop = (async () => {
    while (!stopped) {
      let worked = false;
      try {
        for (let i = 0; i < 50 && !stopped && (await runOne()); i++) worked = true;
        // Commands queued by timers, or left over when NanoMDM was briefly unreachable.
        await deps.service.dispatchPending();
      } catch (err) {
        deps.log("worker error", { error: (err as Error).name, message: (err as Error).message });
      }
      if (!worked && !stopped) await new Promise<void>((r) => ((wake = r), setTimeout(r, IDLE_MS)));
    }
  })();

  return async () => {
    stopped = true;
    (wake as (() => void) | null)?.();
    await loop;
  };
}
