import type { Catalog, PresetId } from "@phoneshade/catalog";
import type { Enrollment } from "../store/enrollments.js";

/**
 * The settings a level puts on a phone by itself. Steps a person takes by hand are left
 * out: those are only ever suggested, so there is nothing to agree to.
 */
export const levelKeys = (catalog: Catalog, preset: PresetId): string[] =>
  catalog.entries
    .filter((e) => e.presets.includes(preset) && e.enforcement.kind !== "manual")
    .map((e) => e.key)
    .sort();

/**
 * Settings the level has gained since the person last agreed to it. Empty when they asked
 * for updates to apply by themselves, and for a phone whose agreement isn't recorded yet.
 * A setting that left the level is simply gone: taking something off needs no agreement.
 */
export function waitingKeys(catalog: Catalog, e: Pick<Enrollment, "preset" | "agreedKeys" | "autoUpdate">): string[] {
  if (e.autoUpdate || e.agreedKeys === null) return [];
  const agreed = new Set(e.agreedKeys);
  return levelKeys(catalog, e.preset).filter((k) => !agreed.has(k));
}

/** True when what is recorded as agreed is exactly the level as it stands. */
export const isCurrent = (catalog: Catalog, e: Pick<Enrollment, "preset" | "agreedKeys">): boolean =>
  e.agreedKeys !== null && e.agreedKeys.join("\n") === levelKeys(catalog, e.preset).join("\n");
