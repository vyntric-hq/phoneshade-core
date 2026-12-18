import { z } from "zod";

export const PRESET_IDS = ["basic", "enhanced", "maximum"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

/** What the user will notice once a setting is applied. Basic only ever contains `none`. */
export const IMPACTS = ["none", "low", "noticeable"] as const;
export type Impact = (typeof IMPACTS)[number];

/**
 * Who can confirm a manual step was done.
 * - server: the management server can read it from the phone (for example "a passcode is set").
 * - app: the Phone Shade app can read it on the phone.
 * - self: only the user's own answer is the record; the app never claims to have verified it.
 */
export const VERIFICATIONS = ["server", "app", "self"] as const;
export type Verification = (typeof VERIFICATIONS)[number];

export const QUICK_CONTROLS = ["camera"] as const;

const settingName = z
  .string()
  .min(3)
  .max(60)
  .refine((s) => s === s.trim(), "no surrounding whitespace");

const oneSentence = z
  .string()
  .min(10)
  .max(170)
  .refine((s) => s.endsWith("."), "ends with a period")
  .refine((s) => !/[.!?]\s+\S/.test(s), "exactly one sentence");

/** Why someone would want it: the gap the setting closes, in one short sentence. */
const shortReason = z
  .string()
  .min(10)
  .max(110)
  .refine((s) => s.endsWith("."), "ends with a period")
  .refine((s) => !/[.!?]\s+\S/.test(s), "exactly one sentence");

const presets = z.array(z.enum(PRESET_IDS)).refine((p) => new Set(p).size === p.length, "no duplicates");

const commonFields = {
  key: z.string().regex(/^[a-z]+(\.[a-zA-Z0-9]+)+$/, "dotted camelCase key"),
  name: settingName,
  explanation: oneSentence,
  why: shortReason,
  presets,
  impact: z.enum(IMPACTS),
  /** Pro users may switch this single item on or off. */
  customizable: z.boolean().default(true),
  /** One of Apple's own protections, shown as an explicit checklist item. */
  appleProtection: z.boolean().default(false),
  /** Driven by a quick control on the home screen, never by a preset. */
  quickControl: z.enum(QUICK_CONTROLS).optional(),
  /** Can't be fully undone (deleted data stays deleted). The app asks for confirmation first. */
  irreversible: z.boolean().default(false),
  /** Internal note for maintainers; never shown to users. */
  note: z.string().optional(),
};

/** A key in Apple's Restrictions payload, enforced by the Phone Shade settings profile. */
export const profileSource = z.object({
  ...commonFields,
  profile: z.object({
    key: z.string().regex(/^[a-zA-Z]+$/),
    value: z.union([z.boolean(), z.number()]),
  }),
});

/** Enforced on the phone by the Phone Shade filtering extension. */
export const filterSource = z.object({
  ...commonFields,
  filter: z.object({ feature: z.string().regex(/^[a-z][a-z0-9-]*$/) }),
});

const settingsPath = z.array(z.string().min(1)).min(1);

/** A step Apple only lets a person do, walked through by the guided checklist. */
export const manualSource = z.object({
  ...commonFields,
  manual: z.object({
    /** Path under the Settings app, one entry per screen or row tapped. */
    path: settingsPath,
    /**
     * Where the same setting sits on older iOS versions, when Apple has since moved or
     * renamed it. `path` is always the newest iOS; each of these applies below `before`.
     */
    earlier: z
      .array(z.object({ before: z.number().int().min(27), path: settingsPath }).strict())
      .min(1)
      .optional(),
    /**
     * The iOS major versions that have this setting at all, when Apple added or removed it:
     * from `from` up to, but not including, `before`. Left out, every version has it.
     */
    ios: z
      .object({ from: z.number().int().min(27).optional(), before: z.number().int().min(27).optional() })
      .strict()
      .refine((r) => r.from !== undefined || r.before !== undefined, "say from, before, or both")
      .refine((r) => r.from === undefined || r.before === undefined || r.from < r.before, "from must be below before")
      .optional(),
    /** The state to set, in the words iOS shows. */
    set: z.string().min(1),
    /**
     * For a step that ends in something to do rather than a value to pick ("Confirm the
     * delete."): the last instruction, as a sentence. The guide then taps through every
     * part of `path` and ends on this, instead of asking the person to choose `set`.
     */
    finish: z.string().min(1).optional(),
    /** The state that undoes it, in the words iOS shows. */
    undo: z.string().min(1),
    verify: z.enum(VERIFICATIONS),
    /** For server or app verification: what is read, for maintainers. */
    readsFrom: z.string().optional(),
    /**
     * A finishing touch: one of the few manual steps the app puts in front of the person,
     * ranked (1 first). Everything else stays in the optional "go further" list.
     */
    touch: z.number().int().min(1).max(50).optional(),
  }),
});

export const entrySource = z.union([profileSource.strict(), filterSource.strict(), manualSource.strict()]);
export type EntrySource = z.infer<typeof entrySource>;

export const areaFileSource = z
  .object({
    area: z.string().regex(/^[a-z][a-z-]*$/),
    title: settingName,
    entries: z.array(entrySource).min(1),
  })
  .strict();
export type AreaFileSource = z.infer<typeof areaFileSource>;

export const exclusionSource = z
  .object({
    key: z.string().regex(/^[a-zA-Z]+$/),
    reason: z.string().min(10),
    /** Forbidden keys may never appear in any preset or custom selection. */
    forbidden: z.boolean().default(false),
  })
  .strict();
export const exclusionsFileSource = z.object({ exclusions: z.array(exclusionSource) }).strict();
export type ExclusionSource = z.infer<typeof exclusionSource>;

/* ---------- Built catalog (the artifact every consumer reads) ---------- */

/** The path a setting had on iOS major versions below `beforeIOS`. */
export interface EarlierSettingsPath {
  beforeIOS: number;
  settingsPath: string[];
}

/**
 * The path to show on a phone running `iosMajor`: the earlier path with the lowest
 * `beforeIOS` still above that version, otherwise the newest.
 */
export function settingsPathFor(
  step: { settingsPath: string[]; earlierSettingsPaths: EarlierSettingsPath[] },
  iosMajor: number,
): string[] {
  const earlier = step.earlierSettingsPaths
    .filter((e) => iosMajor < e.beforeIOS)
    .sort((a, b) => a.beforeIOS - b.beforeIOS)[0];
  return earlier?.settingsPath ?? step.settingsPath;
}

/** The iOS major versions that have a setting: `from` up to, but not including, `before`. */
export interface IOSRange {
  from: number | null;
  before: number | null;
}

/** Whether a phone on `iosMajor` has the setting. No range means every version does. */
export function isOnIOS(step: { ios?: IOSRange | null }, iosMajor: number): boolean {
  const range = step.ios;
  if (!range) return true;
  return (range.from === null || iosMajor >= range.from) && (range.before === null || iosMajor < range.before);
}

export type Enforcement =
  | {
      kind: "profile";
      payloadType: "com.apple.applicationaccess";
      key: string;
      value: boolean | number;
      valueType: "boolean" | "integer" | "real";
      appleDefault: unknown;
      introduced: string;
      deprecated: string | null;
    }
  | { kind: "filter"; feature: string }
  | {
      kind: "manual";
      /** On the newest iOS. */
      settingsPath: string[];
      earlierSettingsPaths: EarlierSettingsPath[];
      /** Null when every iOS version has it. */
      ios: IOSRange | null;
      set: string;
      /** The last instruction, when the step ends in something to do; otherwise null. */
      finish: string | null;
      verify: Verification;
      readsFrom: string | null;
      touch: number | null;
    };

export type Reversal =
  | { kind: "automatic"; how: string }
  | { kind: "manual"; settingsPath: string[]; earlierSettingsPaths: EarlierSettingsPath[]; set: string };

export interface CatalogEntry {
  key: string;
  area: string;
  name: string;
  explanation: string;
  /** What happens without it: the reason to want the setting. */
  why: string;
  presets: PresetId[];
  impact: Impact;
  customizable: boolean;
  appleProtection: boolean;
  irreversible: boolean;
  quickControl: (typeof QUICK_CONTROLS)[number] | null;
  needsSupervision: boolean;
  enforcement: Enforcement;
  reversal: Reversal;
}

export interface CatalogArea {
  id: string;
  title: string;
}

export interface Catalog {
  schemaVersion: 1;
  /** sha256 of the sources, so consumers can tell catalog versions apart without a clock. */
  contentHash: string;
  appleSchema: { source: string; commit: string };
  areas: CatalogArea[];
  entries: CatalogEntry[];
  exclusions: ExclusionSource[];
}
