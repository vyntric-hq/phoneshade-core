import { describe, expect, it } from "vitest";
import { loadCatalog, validateCatalog } from "../src/build.js";
import { DATA_DIR, readAppleRestrictions } from "../src/paths.js";
import { FORBIDDEN_RESTRICTION_KEYS, REQUIRED_APPLE_PROTECTIONS } from "../src/rules.js";
import { PRESET_IDS } from "../src/schema.js";

const apple = readAppleRestrictions();
const catalog = loadCatalog(DATA_DIR, apple);
const inPreset = (p: (typeof PRESET_IDS)[number]) => catalog.entries.filter((e) => e.presets.includes(p));

describe("the published catalog", () => {
  it("passes every rule", () => {
    expect(validateCatalog(catalog, apple)).toEqual([]);
  });

  it("gives every item a way back", () => {
    for (const e of catalog.entries) {
      expect(e.reversal, e.key).toBeDefined();
      if (e.reversal.kind === "manual") expect(e.reversal.settingsPath.length, e.key).toBeGreaterThan(0);
      else expect(e.reversal.how.length, e.key).toBeGreaterThan(10);
    }
  });

  it("never contains a forbidden key in any entry", () => {
    for (const e of catalog.entries) {
      if (e.enforcement.kind === "profile") expect(FORBIDDEN_RESTRICTION_KEYS.has(e.enforcement.key), e.key).toBe(false);
    }
  });

  it("accounts for every key Apple defines, either used or excluded with a reason", () => {
    const used = new Set(catalog.entries.flatMap((e) => (e.enforcement.kind === "profile" ? [e.enforcement.key] : [])));
    const excluded = new Set(catalog.exclusions.map((x) => x.key));
    const unaccounted = apple.keys.filter((k) => !k.removed && !used.has(k.key) && !excluded.has(k.key));
    expect(unaccounted.map((k) => k.key)).toEqual([]);
  });

  it("includes Apple's six protections as checklist items", () => {
    for (const key of REQUIRED_APPLE_PROTECTIONS) {
      const e = catalog.entries.find((x) => x.key === key);
      expect(e?.appleProtection, key).toBe(true);
      expect(e?.enforcement.kind, key).toBe("manual");
    }
  });

  it("keeps Basic invisible to the user and nests the presets", () => {
    expect(inPreset("basic").every((e) => e.impact === "none")).toBe(true);
    const basic = new Set(inPreset("basic").map((e) => e.key));
    const enhanced = new Set(inPreset("enhanced").map((e) => e.key));
    const maximum = new Set(inPreset("maximum").map((e) => e.key));
    expect([...basic].every((k) => enhanced.has(k))).toBe(true);
    expect([...enhanced].every((k) => maximum.has(k))).toBe(true);
  });

  it("blocks trackers in every preset", () => {
    for (const p of PRESET_IDS) {
      expect(inPreset(p).some((e) => e.key === "filter.trackers"), p).toBe(true);
    }
  });

  it("drives the camera only from its quick control", () => {
    const camera = catalog.entries.find((e) => e.quickControl === "camera");
    expect(camera?.enforcement).toMatchObject({ kind: "profile", key: "allowCamera", value: false });
    expect(camera?.presets).toEqual([]);
    expect(camera?.customizable).toBe(false);
  });

  it("only claims verification where something can actually be read", () => {
    for (const e of catalog.entries) {
      if (e.enforcement.kind === "manual" && e.enforcement.verify !== "self") {
        expect(e.enforcement.readsFrom, e.key).toBeTruthy();
      }
    }
  });

  it("is reproducible: the same sources give the same hash", () => {
    expect(loadCatalog(DATA_DIR, apple).contentHash).toBe(catalog.contentHash);
  });
});

describe("restriction allow list", () => {
  it("lists exactly the keys the catalog uses, and none of them is forbidden", async () => {
    const { ALLOWED_RESTRICTION_KEYS, FORBIDDEN_RESTRICTION_KEYS } = await import("../src/rules.js");
    const used = new Set(loadCatalog(DATA_DIR, readAppleRestrictions()).entries.flatMap((e) => (e.enforcement.kind === "profile" ? [e.enforcement.key] : [])));
    expect([...ALLOWED_RESTRICTION_KEYS].sort()).toEqual([...used].sort());
    expect([...ALLOWED_RESTRICTION_KEYS].filter((k) => FORBIDDEN_RESTRICTION_KEYS.has(k))).toEqual([]);
  });
});

