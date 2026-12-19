import type { Catalog, CatalogEntry } from "@phoneshade/catalog";

/** A small hand-built catalog so engine tests don't depend on catalog wording. */
export function entry(partial: Partial<CatalogEntry> & Pick<CatalogEntry, "key" | "enforcement">): CatalogEntry {
  return {
    area: "test",
    name: "Test item",
    explanation: "A test item.",
    why: "This fixture exercises a catalog rule.",
    presets: [],
    impact: "none",
    customizable: true,
    appleProtection: false,
    irreversible: false,
    quickControl: null,
    needsSupervision: false,
    reversal: { kind: "automatic", how: "Lifted when you remove Phone Shade." },
    ...partial,
  };
}

export function profileEnforcement(key: string, value: boolean | number, extra: { introduced?: string; valueType?: "boolean" | "integer" | "real" } = {}) {
  return {
    kind: "profile" as const,
    payloadType: "com.apple.applicationaccess" as const,
    key,
    value,
    valueType: extra.valueType ?? (typeof value === "boolean" ? ("boolean" as const) : ("real" as const)),
    appleDefault: null,
    introduced: extra.introduced ?? "4.0",
    deprecated: null,
  };
}

export function catalogOf(entries: CatalogEntry[]): Catalog {
  return {
    schemaVersion: 1,
    contentHash: "test",
    appleSchema: { source: "test", commit: "test" },
    areas: [{ id: "test", title: "Test" }],
    entries,
    exclusions: [],
  };
}

export const fixture = catalogOf([
  entry({ key: "restrictions.forceLimitAdTracking", presets: ["basic", "enhanced", "maximum"], enforcement: profileEnforcement("forceLimitAdTracking", true) }),
  entry({ key: "restrictions.safariAcceptCookies", presets: ["enhanced", "maximum"], enforcement: profileEnforcement("safariAcceptCookies", 1.5) }),
  entry({ key: "restrictions.allowAirDrop", presets: ["maximum"], needsSupervision: true, enforcement: profileEnforcement("allowAirDrop", false) }),
  entry({ key: "restrictions.allowSiriAI", presets: [], enforcement: profileEnforcement("allowSiriAI", false, { introduced: "27.0" }) }),
  entry({ key: "restrictions.allowCamera", presets: [], customizable: false, quickControl: "camera", enforcement: profileEnforcement("allowCamera", false) }),
  entry({ key: "filter.trackers", presets: ["basic", "enhanced", "maximum"], enforcement: { kind: "filter", feature: "trackers" } }),
  entry({
    key: "manual.protection.findMy",
    presets: ["basic", "enhanced", "maximum"],
    enforcement: { kind: "manual", settingsPath: ["Your name", "Find My"], earlierSettingsPaths: [], ios: null, set: "On", finish: null, verify: "self", readsFrom: null, touch: null },
    reversal: { kind: "manual", settingsPath: ["Your name", "Find My"], earlierSettingsPaths: [], set: "Off" },
  }),
]);

export const SUPERVISED_27 = { supervised: true, osVersion: "27.0" };
export const UNSUPERVISED_26 = { supervised: false, osVersion: "26.4" };
export const ENROLLMENT = "enr_test_000001";
