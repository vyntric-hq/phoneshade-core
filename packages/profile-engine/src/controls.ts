import { ALLOWED_NUMERIC_RESTRICTIONS, FORBIDDEN_RESTRICTION_KEYS } from "@phoneshade/catalog";
import { type CompiledProfile, wrapPayload } from "./envelope.js";
import type { Plan } from "./plan.js";
import { type PlistDict, PlistInteger, PlistReal, type PlistValue } from "./plist.js";
import { UnsafeProfileError } from "./safety.js";

/** Never coerces: a "false" string must not quietly become <true/>. */
function toPlistValue(key: string, value: unknown, valueType: unknown): PlistValue {
  if (valueType === "boolean" && typeof value === "boolean") return value;
  if (typeof value === "number" && ALLOWED_NUMERIC_RESTRICTIONS.get(key)?.includes(value)) {
    if (valueType === "integer") return new PlistInteger(value);
    if (valueType === "real") return new PlistReal(value);
  }
  throw new UnsafeProfileError(`restriction ${key} has a value Phone Shade doesn't send`);
}

export const CONTROLS_IDENTIFIER = "app.phoneshade.controls";

/**
 * Builds the restrictions profile for a plan, or null when the plan has nothing for a
 * profile to do (the server then removes any installed copy instead of sending an empty one).
 */
export function compileControlsProfile(plan: Plan, opts: { enrollmentId: string }): CompiledProfile | null {
  if (plan.profile.length === 0) return null;
  const settings: Record<string, PlistValue> = {};
  for (const item of plan.profile) {
    const { key, value, valueType } = item.enforcement;
    // Checked again here, not just in the catalog build: a tampered catalog file must not get through.
    if (FORBIDDEN_RESTRICTION_KEYS.has(key)) throw new UnsafeProfileError(`restriction ${key} is forbidden`);
    if (!/^[a-zA-Z]+$/.test(key) || key.startsWith("Payload")) throw new UnsafeProfileError(`${key} is not a restriction key`);
    if (Object.hasOwn(settings, key)) throw new UnsafeProfileError(`restriction ${key} appears twice`);
    settings[key] = toPlistValue(key, value, valueType);
  }
  const sorted: PlistDict = Object.fromEntries(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : 1)));
  return wrapPayload({
    enrollmentId: opts.enrollmentId,
    identifier: CONTROLS_IDENTIFIER,
    displayName: "Phone Shade",
    description: "Privacy settings you chose in the Phone Shade app. Removing Phone Shade lifts all of them.",
    payload: { type: "com.apple.applicationaccess", displayName: "Phone Shade privacy settings", settings: sorted },
  });
}
