/**
 * What must be true of freshly built lists before they are written, shipped or signed. The
 * lists come from other people's repositories and are signed unattended every day, so a
 * mistake or a takeover upstream must stop here rather than reach phones.
 */
export interface Built {
  /** Feature → the domains its list will block. */
  features: Record<string, readonly string[]>;
  /** Entries per feature in the last lists a person reviewed and committed. */
  previous: Record<string, number>;
  /** Domains that must stay reachable. */
  neverBlock: readonly string[];
}

/** How much a list may grow or shrink against the committed one in a single run. */
export const MAX_GROWTH = 1.5;
export const MAX_SHRINK = 0.5;
/** Small lists move by handfuls; the ratio only applies above this. */
const SMALL = 200;

/** Every reason not to ship these lists; empty when they are fine. */
export function problems(b: Built): string[] {
  const out: string[] = [];
  for (const [feature, domains] of Object.entries(b.features)) {
    const blocked = new Set(domains);
    for (const name of b.neverBlock) {
      // A list entry blocks itself and everything under it, a bare top-level name included.
      const labels = name.split(".");
      for (let i = 0; i < labels.length; i++) {
        const suffix = labels.slice(i).join(".");
        if (blocked.has(suffix)) out.push(`${feature} would block ${name} (entry ${suffix})`);
      }
    }
    const before = b.previous[feature];
    if (before === undefined || Math.max(before, blocked.size) < SMALL) continue;
    if (blocked.size > before * MAX_GROWTH) out.push(`${feature} grew from ${before} to ${blocked.size}`);
    if (blocked.size < before * MAX_SHRINK) out.push(`${feature} shrank from ${before} to ${blocked.size}`);
  }
  return out;
}
