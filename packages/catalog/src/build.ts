import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  areaFileSource,
  exclusionsFileSource,
  PRESET_IDS,
  type AreaFileSource,
  type Catalog,
  type CatalogEntry,
  type EntrySource,
  type ExclusionSource,
} from "./schema.js";
import { ALLOWED_NUMERIC_RESTRICTIONS, ALLOWED_RESTRICTION_KEYS, BANNED_USER_WORDS, FORBIDDEN_RESTRICTION_KEYS, REQUIRED_APPLE_PROTECTIONS } from "./rules.js";

export interface AppleKey {
  key: string;
  type: string;
  default: unknown;
  introduced: string;
  deprecated?: string;
  removed?: string;
  supervised: boolean;
}

export interface AppleSnapshot {
  source: string;
  commit: string;
  payloadType: string;
  keys: AppleKey[];
}

export interface CatalogSources {
  areas: AreaFileSource[];
  exclusions: ExclusionSource[];
  /** Raw bytes of every source file, for the content hash. */
  rawFiles: { name: string; text: string }[];
}

export class CatalogError extends Error {
  constructor(readonly problems: string[]) {
    super(`The catalog has ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
  }
}

/** Reads and schema-checks every YAML file in a catalog data directory. */
/** The most finishing touches any one preset may ask of the person. */
export const MAX_TOUCHES = 11;

export function readCatalogSources(dataDir: string): CatalogSources {
  const problems: string[] = [];
  const areas: AreaFileSource[] = [];
  let exclusions: ExclusionSource[] = [];
  const rawFiles: { name: string; text: string }[] = [];

  const files = readdirSync(dataDir)
    .filter((f) => f.endsWith(".yaml"))
    .sort();
  for (const file of files) {
    const text = readFileSync(join(dataDir, file), "utf8");
    rawFiles.push({ name: file, text });
    const doc: unknown = parse(text);
    const schema = file === "_exclusions.yaml" ? exclusionsFileSource : areaFileSource;
    const result = schema.safeParse(doc);
    if (!result.success) {
      for (const issue of result.error.issues) {
        problems.push(`${file}: ${issue.path.join(".")}: ${issue.message}`);
      }
      continue;
    }
    if ("exclusions" in result.data) exclusions = result.data.exclusions;
    else areas.push(result.data);
  }
  if (problems.length > 0) throw new CatalogError(problems);
  return { areas, exclusions, rawFiles };
}

function automaticReversal(entry: EntrySource): string {
  if (entry.quickControl) return "Use the same control on Home to switch it back.";
  if ("filter" in entry) return "Pause filtering on this iPhone or use Shades Up. With Pro, change this rule in Customize Phone Shade.";
  if (entry.customizable) return "Use Shades Up to pause. With Pro, remove this rule in Customize Phone Shade. You can always remove Phone Shade’s settings in Settings.";
  return "Use Shades Up to pause or remove Phone Shade’s settings in Settings.";
}

function toEntry(area: string, src: EntrySource, apple: Map<string, AppleKey>): CatalogEntry {
  const base = {
    key: src.key,
    area,
    name: src.name,
    explanation: src.explanation,
    why: src.why,
    presets: PRESET_IDS.filter((p) => src.presets.includes(p)),
    impact: src.impact,
    customizable: src.customizable,
    appleProtection: src.appleProtection,
    irreversible: src.irreversible,
    quickControl: src.quickControl ?? null,
  };
  if ("profile" in src) {
    const a = apple.get(src.profile.key);
    return {
      ...base,
      needsSupervision: a?.supervised ?? true,
      enforcement: {
        kind: "profile",
        payloadType: "com.apple.applicationaccess",
        key: src.profile.key,
        value: src.profile.value,
        valueType: plistType(a?.type, src.profile.value),
        appleDefault: a?.default ?? null,
        introduced: a?.introduced ?? "0",
        deprecated: a?.deprecated ?? null,
      },
      reversal: { kind: "automatic", how: automaticReversal(src) },
    };
  }
  if ("filter" in src) {
    return {
      ...base,
      needsSupervision: false,
      enforcement: { kind: "filter", feature: src.filter.feature },
      reversal: { kind: "automatic", how: automaticReversal(src) },
    };
  }
  const earlierSettingsPaths = (src.manual.earlier ?? []).map((e) => ({ beforeIOS: e.before, settingsPath: e.path }));
  return {
    ...base,
    needsSupervision: false,
    enforcement: {
      kind: "manual",
      settingsPath: src.manual.path,
      earlierSettingsPaths,
      ios: src.manual.ios ? { from: src.manual.ios.from ?? null, before: src.manual.ios.before ?? null } : null,
      set: src.manual.set,
      finish: src.manual.finish ?? null,
      verify: src.manual.verify,
      readsFrom: src.manual.readsFrom ?? null,
      touch: src.manual.touch ?? null,
    },
    reversal: { kind: "manual", settingsPath: src.manual.path, earlierSettingsPaths, set: src.manual.undo },
  };
}

/** Joins the hand-written sources with Apple's schema snapshot into the published catalog. */
export function buildCatalog(sources: CatalogSources, apple: AppleSnapshot): Catalog {
  const appleKeys = new Map(apple.keys.map((k) => [k.key, k]));
  const hash = createHash("sha256");
  for (const f of sources.rawFiles) hash.update(f.name).update("\0").update(f.text).update("\0");
  hash.update(apple.commit);

  const entries = sources.areas.flatMap((a) => a.entries.map((e) => toEntry(a.area, e, appleKeys)));
  return {
    schemaVersion: 1,
    contentHash: hash.digest("hex"),
    appleSchema: { source: apple.source, commit: apple.commit },
    areas: sources.areas.map((a) => ({ id: a.area, title: a.title })),
    entries,
    exclusions: [...sources.exclusions].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

/** The plist element Apple expects, so 2 and 2.0 are not confused when serialized. */
function plistType(appleType: string | undefined, value: boolean | number): "boolean" | "integer" | "real" {
  if (appleType === "boolean" || appleType === "integer" || appleType === "real") return appleType;
  return typeof value === "boolean" ? "boolean" : Number.isInteger(value) ? "integer" : "real";
}

function typeMatches(appleType: string, value: boolean | number): boolean {
  if (appleType === "boolean") return typeof value === "boolean";
  if (appleType === "integer") return Number.isInteger(value);
  if (appleType === "real") return typeof value === "number";
  return false;
}

/**
 * Every rule the brief states about presets, as checks over the built catalog.
 * Returns human-readable problems; an empty list means the catalog is valid.
 */
export function validateCatalog(catalog: Catalog, apple: AppleSnapshot): string[] {
  const problems: string[] = [];
  const appleKeys = new Map(apple.keys.map((k) => [k.key, k]));
  const seenKeys = new Set<string>();
  const seenProfileKeys = new Set<string>();

  for (const e of catalog.entries) {
    const where = `${e.key}`;
    if (seenKeys.has(e.key)) problems.push(`${where}: duplicate key`);
    seenKeys.add(e.key);

    const expectedPrefix = { profile: "restrictions.", filter: "filter.", manual: "manual." }[e.enforcement.kind];
    if (!e.key.startsWith(expectedPrefix)) problems.push(`${where}: key must start with "${expectedPrefix}"`);

    // Presets nest: a shade pulled further down covers everything above it.
    if (e.presets.includes("basic") && !e.presets.includes("enhanced")) problems.push(`${where}: in Basic but not Enhanced`);
    if (e.presets.includes("enhanced") && !e.presets.includes("maximum")) problems.push(`${where}: in Enhanced but not Maximum`);

    // Basic never surprises; Enhanced never does anything noticeable.
    if (e.presets.includes("basic") && e.impact !== "none") problems.push(`${where}: Basic items must have impact "none"`);
    if (e.presets.includes("enhanced") && e.impact === "noticeable") problems.push(`${where}: Enhanced items cannot be "noticeable"`);

    if (e.presets.length === 0 && !e.customizable && !e.quickControl) {
      problems.push(`${where}: in no preset, not customizable, and not a quick control, so nothing can ever use it`);
    }
    if (e.quickControl && e.presets.length > 0) problems.push(`${where}: quick controls are never part of a preset`);

    for (const text of [e.name, e.explanation, e.why]) {
      for (const banned of BANNED_USER_WORDS) {
        if (banned.test(text)) problems.push(`${where}: user-facing text uses "${banned.source}"`);
      }
    }

    if (e.enforcement.kind === "profile") {
      const { key, value } = e.enforcement;
      const a = appleKeys.get(key);
      if (!a) {
        problems.push(`${where}: "${key}" is not an iOS key in Apple's schema`);
      } else {
        if (a.removed) problems.push(`${where}: "${key}" was removed in iOS ${a.removed}`);
        if (!typeMatches(a.type, value)) problems.push(`${where}: value ${String(value)} does not match Apple type ${a.type}`);
        if (a.default === value) problems.push(`${where}: value equals Apple's default, so it does nothing`);
        if (a.supervised !== e.needsSupervision) problems.push(`${where}: supervision flag disagrees with Apple`);
      }
      if (FORBIDDEN_RESTRICTION_KEYS.has(key)) problems.push(`${where}: "${key}" is forbidden`);
      if (!ALLOWED_RESTRICTION_KEYS.has(key)) problems.push(`${where}: "${key}" is not in ALLOWED_RESTRICTION_KEYS`);
      if (typeof value === "number" && !ALLOWED_NUMERIC_RESTRICTIONS.get(key)?.includes(value)) {
        problems.push(`${where}: numeric value ${value} for "${key}" is not in ALLOWED_NUMERIC_RESTRICTIONS`);
      }
      if (seenProfileKeys.has(key)) problems.push(`${where}: "${key}" appears in more than one entry`);
      seenProfileKeys.add(key);
    }

    if (e.enforcement.kind === "manual") {
      const newest = e.enforcement.settingsPath.join("/");
      const versions = e.enforcement.earlierSettingsPaths.map((p) => p.beforeIOS);
      if (new Set(versions).size !== versions.length) problems.push(`${where}: two earlier paths for the same iOS version`);
      if (e.enforcement.earlierSettingsPaths.some((p) => p.settingsPath.join("/") === newest))
        problems.push(`${where}: an earlier path is the same as the current one`);
      const range = e.enforcement.ios;
      // A path for versions the setting isn't on would never be shown.
      if (range && e.enforcement.earlierSettingsPaths.some((p) => range.from !== null && p.beforeIOS <= range.from))
        problems.push(`${where}: an earlier path is for iOS versions that don't have this setting`);
      if (e.reversal.kind !== "manual") problems.push(`${where}: manual items need a manual reversal`);
      else if (e.reversal.set === e.enforcement.set) problems.push(`${where}: "set" and "undo" are the same`);
      if (e.enforcement.verify !== "self" && !e.enforcement.readsFrom) {
        problems.push(`${where}: ${e.enforcement.verify} verification must say what it reads`);
      }
    }
  }

  // Finishing touches stay few: the person should never face a long list of manual work.
  const touches = catalog.entries.flatMap((e) =>
    e.enforcement.kind === "manual" && e.enforcement.touch !== null ? [{ e, rank: e.enforcement.touch }] : [],
  );
  const ranks = new Set<number>();
  for (const { e, rank } of touches) {
    if (ranks.has(rank)) problems.push(`${e.key}: finishing-touch rank ${rank} is used twice`);
    ranks.add(rank);
    if (e.presets.length === 0) problems.push(`${e.key}: a finishing touch must be in a preset`);
  }
  for (const preset of ["basic", "enhanced", "maximum"] as const) {
    const n = touches.filter(({ e }) => e.presets.includes(preset)).length;
    if (n > MAX_TOUCHES) problems.push(`${preset} has ${n} finishing touches; at most ${MAX_TOUCHES}`);
  }

  // Every Apple key is either in the catalog or excluded on purpose, with a reason.
  const excluded = new Map(catalog.exclusions.map((x) => [x.key, x]));
  for (const x of catalog.exclusions) {
    if (!appleKeys.has(x.key)) problems.push(`exclusion ${x.key}: not an iOS key in Apple's schema`);
    if (seenProfileKeys.has(x.key)) problems.push(`exclusion ${x.key}: also used by a catalog entry`);
  }
  for (const k of appleKeys.values()) {
    if (k.removed) continue;
    if (!seenProfileKeys.has(k.key) && !excluded.has(k.key)) {
      problems.push(`Apple key ${k.key} is neither in the catalog nor excluded`);
    }
  }
  for (const key of FORBIDDEN_RESTRICTION_KEYS) {
    const x = excluded.get(key);
    if (appleKeys.has(key) && !appleKeys.get(key)?.removed && !x?.forbidden) {
      problems.push(`forbidden key ${key} must be listed as forbidden in _exclusions.yaml`);
    }
  }
  for (const x of catalog.exclusions) {
    if (x.forbidden && !FORBIDDEN_RESTRICTION_KEYS.has(x.key)) {
      problems.push(`exclusion ${x.key} is marked forbidden but is not in FORBIDDEN_RESTRICTION_KEYS`);
    }
  }

  for (const required of REQUIRED_APPLE_PROTECTIONS) {
    const e = catalog.entries.find((x) => x.key === required);
    if (!e) problems.push(`missing Apple protection ${required}`);
    else if (!e.appleProtection) problems.push(`${required} must be flagged appleProtection`);
  }

  const sizes = PRESET_IDS.map((p) => catalog.entries.filter((e) => e.presets.includes(p)).length);
  if (!(sizes[0]! < sizes[1]! && sizes[1]! < sizes[2]!)) {
    problems.push(`each preset must add to the one before it (sizes ${sizes.join(", ")})`);
  }
  return problems;
}

/** Reads, builds, and validates. Throws CatalogError listing every problem. */
export function loadCatalog(dataDir: string, apple: AppleSnapshot): Catalog {
  const catalog = buildCatalog(readCatalogSources(dataDir), apple);
  const problems = validateCatalog(catalog, apple);
  if (problems.length > 0) throw new CatalogError(problems);
  return catalog;
}
