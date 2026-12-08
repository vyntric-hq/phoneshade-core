import type { DeviceProfile } from "../store/enrollments.js";
import type { DesiredProfile } from "./desired.js";

export type Action = { kind: "install"; profile: DesiredProfile } | { kind: "remove"; identifier: string; current: DeviceProfile };

/**
 * The commands that bring a phone from what Phone Shade believes is installed to what
 * should be. Pure and idempotent: running it twice without a reply in between sends nothing
 * new, because in-flight installs and removals are already recorded.
 *
 * A profile the phone refused stays refused until a drift check retries it (retryFailed),
 * so a phone that rejects something isn't sent it on every request.
 */
export function reconcileActions(desired: DesiredProfile[], current: DeviceProfile[], opts: { retryFailed?: boolean } = {}): Action[] {
  const actions: Action[] = [];
  const byId = new Map(current.map((c) => [c.identifier, c]));
  const wanted = new Set(desired.map((d) => d.identifier));
  for (const d of desired) {
    const cur = byId.get(d.identifier);
    if (!cur || cur.contentHash !== d.contentHash || cur.state === "removing" || (cur.state === "failed" && opts.retryFailed)) {
      actions.push({ kind: "install", profile: d });
    }
  }
  for (const cur of current) {
    if (!wanted.has(cur.identifier) && cur.state !== "removing") actions.push({ kind: "remove", identifier: cur.identifier, current: cur });
  }
  return actions;
}

/**
 * Compares the managed profiles a phone reported with what Phone Shade believes is there.
 * Returns the identifiers whose recorded state is wrong, so they can be corrected and the
 * phone reconciled again.
 */
export function driftedProfiles(reported: { identifier: string; payloadUuid: string }[], current: DeviceProfile[], phoneShadeIds: ReadonlySet<string>): {
  missing: string[];
  unexpected: string[];
} {
  const onPhone = new Map(reported.filter((r) => phoneShadeIds.has(r.identifier)).map((r) => [r.identifier, r.payloadUuid]));
  const missing = current
    .filter((c) => c.state === "installed" && onPhone.get(c.identifier) !== c.payloadUuid)
    .map((c) => c.identifier);
  const known = new Set(current.map((c) => c.identifier));
  const unexpected = [...onPhone.keys()].filter((id) => !known.has(id));
  return { missing, unexpected };
}
