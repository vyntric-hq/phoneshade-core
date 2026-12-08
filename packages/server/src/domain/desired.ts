import type { Catalog } from "@phoneshade/catalog";
import {
  type CompiledProfile,
  compileControlsProfile,
  compileFilterProfile,
  parsePlistXml,
  type Plan,
  resolvePlan,
} from "@phoneshade/profile-engine";
import type { Enrollment } from "../store/enrollments.js";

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

/** What should be on the phone right now, from the user's choices and what the phone can do. */
export function desiredState(catalog: Catalog, e: Enrollment): Desired {
  const plan = resolvePlan(
    catalog,
    { preset: e.preset, cameraOff: e.cameraOff },
    { supervised: e.supervised ?? false, osVersion: e.osVersion ?? OLDEST_SUPPORTED_IOS },
  );
  if (e.status !== "active" || e.pausedAt !== null) return { plan, profiles: [] };
  const compiled = [
    compileControlsProfile(plan, { enrollmentId: e.id }),
    compileFilterProfile(plan, { enrollmentId: e.id }),
  ].filter((p): p is CompiledProfile => p !== null);
  return {
    plan,
    profiles: compiled.map((p) => ({ ...p, payloadUuid: String(parsePlistXml(p.xml)["PayloadUUID"]) })),
  };
}
