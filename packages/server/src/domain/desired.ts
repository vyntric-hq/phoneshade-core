import type { Catalog } from "@phoneshade/catalog";
import {
  type CompiledProfile,
  compileControlsProfile,
  compileDnsProfile,
  compileFilterProfile,
  parsePlistXml,
  type Plan,
  resolvePlan,
} from "@phoneshade/profile-engine";
import type { Enrollment } from "../store/enrollments.js";
import { waitingKeys } from "./level-update.js";

/** Until a phone reports its iOS version, plan for the oldest supported one. */
export const OLDEST_SUPPORTED_IOS = "26.0";

export interface DesiredProfile extends CompiledProfile {
  payloadUuid: string;
}

export interface Desired {
  plan: Plan;
  /** Empty while Shades Up is on or the phone isn't enrolled. */
  profiles: DesiredProfile[];
}

/** Tiers that include the Pro features: the person's own switches, their own lookup service, advanced protection. */
export const hasPro = (e: Pick<Enrollment, "planTier">): boolean => e.planTier === "pro" || e.planTier === "trial";

/** What should be on the phone right now, from the user's choices, their plan, and what the phone can do. */
export function desiredState(catalog: Catalog, e: Enrollment): Desired {
  const pro = hasPro(e);
  // Stored switches outlive catalog versions; ones that no longer exist or can't be toggled are ignored.
  const customizable = new Set(catalog.entries.filter((x) => x.customizable).map((x) => x.key));
  const own = (keys: string[]) => (pro ? keys.filter((k) => customizable.has(k)) : []);
  const turnedOn = own(e.turnedOn);
  const turnedOff = own(e.turnedOff).filter((k) => !turnedOn.includes(k));
  const dns = pro && e.dnsProvider && e.dnsId ? { provider: e.dnsProvider, id: e.dnsId } : null;
  const plan = resolvePlan(
    catalog,
    { preset: e.preset, cameraOff: e.cameraOff, turnedOn, turnedOff, ownDnsService: dns !== null, heldBack: waitingKeys(catalog, e) },
    // Advanced protection's extra settings are part of Pro.
    { supervised: (e.supervised ?? false) && pro, osVersion: e.osVersion ?? OLDEST_SUPPORTED_IOS },
  );
  // Nothing is on the phone while Shades Up is on, or once the plan has ended.
  if (e.status !== "active" || e.pausedAt !== null || e.planTier === "ended") return { plan, profiles: [] };
  const compiled = [
    compileControlsProfile(plan, { enrollmentId: e.id }),
    compileFilterProfile(plan, { enrollmentId: e.id }),
    dns ? compileDnsProfile(dns, { enrollmentId: e.id }) : null,
  ].filter((p): p is CompiledProfile => p !== null);
  return {
    plan,
    profiles: compiled.map((p) => ({ ...p, payloadUuid: String(parsePlistXml(p.xml)["PayloadUUID"]) })),
  };
}
