import type { Catalog, CatalogEntry, PresetId } from "@phoneshade/catalog";
import { compareVersions } from "./version.js";

/** What the user chose: a preset, plus their own toggles on top of it. */
export interface Selection {
  preset: PresetId;
  /** Customizable items switched on beyond the preset. */
  turnedOn?: readonly string[];
  /** Preset items the user switched off. */
  turnedOff?: readonly string[];
  /**
   * The user's own NextDNS or Control D service is installed. Phone Shade's filtering
   * steps aside then, and its items are reported as skipped rather than claimed.
   */
  ownDnsService?: boolean;
  /** The Camera quick control. Only honored on supervised phones. */
  cameraOff?: boolean;
}

export interface DeviceFacts {
  supervised: boolean;
  osVersion: string;
}

export type SkipReason = "needs_supervision" | "needs_newer_ios" | "own_dns_service";

export type ProfileItem = CatalogEntry & { enforcement: Extract<CatalogEntry["enforcement"], { kind: "profile" }> };
export type FilterItem = CatalogEntry & { enforcement: Extract<CatalogEntry["enforcement"], { kind: "filter" }> };
export type ChecklistItem = CatalogEntry & { enforcement: Extract<CatalogEntry["enforcement"], { kind: "manual" }> };

/** Everything one phone should have, split by who enforces it. */
export interface Plan {
  catalogHash: string;
  preset: PresetId;
  profile: ProfileItem[];
  filter: FilterItem[];
  checklist: ChecklistItem[];
  skipped: { key: string; reason: SkipReason }[];
}

export class SelectionError extends Error {
  override name = "SelectionError";
}

/**
 * Resolves a selection against the catalog for one phone.
 * Items the phone can't apply are reported in `skipped`, never silently dropped,
 * so the app can explain them honestly.
 */
export function resolvePlan(catalog: Catalog, selection: Selection, device: DeviceFacts): Plan {
  compareVersions(device.osVersion, "0"); // validates the version string up front
  const byKey = new Map(catalog.entries.map((e) => [e.key, e]));

  const toggled = (keys: readonly string[] | undefined, label: string): Set<string> => {
    const set = new Set(keys ?? []);
    for (const key of set) {
      const entry = byKey.get(key);
      if (!entry) throw new SelectionError(`${label}: unknown item ${key}`);
      if (!entry.customizable) throw new SelectionError(`${label}: ${key} can't be toggled on its own`);
    }
    return set;
  };
  const on = toggled(selection.turnedOn, "turnedOn");
  const off = toggled(selection.turnedOff, "turnedOff");
  for (const key of on) if (off.has(key)) throw new SelectionError(`${key} is both on and off`);

  const chosen = catalog.entries.filter(
    (e) =>
      (e.presets.includes(selection.preset) && !off.has(e.key)) ||
      on.has(e.key) ||
      (e.quickControl === "camera" && selection.cameraOff === true),
  );

  const plan: Plan = {
    catalogHash: catalog.contentHash,
    preset: selection.preset,
    profile: [],
    filter: [],
    checklist: [],
    skipped: [],
  };
  for (const entry of chosen) {
    // The Camera control is limited to supervised phones by product decision (DECISIONS.md),
    // even though Apple doesn't require supervision for allowCamera.
    const needsSupervision = entry.needsSupervision || entry.quickControl === "camera";
    if (needsSupervision && !device.supervised) {
      plan.skipped.push({ key: entry.key, reason: "needs_supervision" });
      continue;
    }
    const e = entry.enforcement;
    if (e.kind === "filter" && selection.ownDnsService === true) {
      plan.skipped.push({ key: entry.key, reason: "own_dns_service" });
      continue;
    }
    if (e.kind === "profile" && compareVersions(device.osVersion, e.introduced) < 0) {
      plan.skipped.push({ key: entry.key, reason: "needs_newer_ios" });
      continue;
    }
    if (e.kind === "profile") plan.profile.push(entry as ProfileItem);
    else if (e.kind === "filter") plan.filter.push(entry as FilterItem);
    else plan.checklist.push(entry as ChecklistItem);
  }
  return plan;
}
