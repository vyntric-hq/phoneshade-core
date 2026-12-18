import { describe, expect, it } from "vitest";
import { buildCatalog, validateCatalog, type AppleSnapshot, type CatalogSources } from "../src/build.js";
import { isOnIOS, settingsPathFor, type EntrySource } from "../src/schema.js";

const apple: AppleSnapshot = {
  source: "fixture",
  commit: "0".repeat(40),
  payloadType: "com.apple.applicationaccess",
  keys: [
    { key: "forceLimitAdTracking", type: "boolean", default: false, introduced: "7.0", supervised: false },
    { key: "allowAirDrop", type: "boolean", default: true, introduced: "7.0", supervised: true },
    { key: "allowChat", type: "boolean", default: true, introduced: "5.0", supervised: true },
    { key: "safariAcceptCookies", type: "real", default: 2, introduced: "4.0", supervised: false },
  ],
};

const exclusions = [{ key: "allowChat", reason: "Never block Messages.", forbidden: true }];

function entry(overrides: Partial<EntrySource> & Record<string, unknown>): EntrySource {
  return {
    key: "manual.example.one",
    name: "An example setting",
    explanation: "This is what the setting does for you.",
    why: "This is why you would want it.",
    presets: ["maximum"],
    impact: "none",
    customizable: true,
    appleProtection: false,
    irreversible: false,
    manual: { path: ["Privacy & Security"], set: "Off", undo: "On", verify: "self" },
    ...overrides,
  } as EntrySource;
}

/** A small valid catalog; each test breaks one thing. */
function sources(extra: EntrySource[] = [], opts: { exclusions?: typeof exclusions } = {}): CatalogSources {
  const base: EntrySource[] = [
    entry({ key: "manual.a.basic", presets: ["basic", "enhanced", "maximum"] }),
    entry({ key: "manual.a.enhanced", presets: ["enhanced", "maximum"] }),
    entry({ key: "manual.a.enhanced2", presets: ["enhanced", "maximum"] }),
    entry({ key: "manual.a.max", presets: ["maximum"], impact: "noticeable" }),
    entry({ key: "manual.a.max2", presets: ["maximum"] }),
    entry({ key: "manual.a.max3", presets: ["maximum"] }),
    {
      key: "restrictions.forceLimitAdTracking",
      name: "Apps can't ask to track you",
      explanation: "Apps can no longer ask to follow you across other apps.",
      why: "This is why you would want it.",
      presets: ["basic", "enhanced", "maximum"],
      impact: "none",
      customizable: true,
      appleProtection: false,
    irreversible: false,
      profile: { key: "forceLimitAdTracking", value: true },
    },
    {
      key: "restrictions.allowAirDrop",
      name: "AirDrop is off",
      explanation: "Nobody nearby can send you files.",
      why: "This is why you would want it.",
      presets: ["maximum"],
      impact: "noticeable",
      customizable: true,
      appleProtection: false,
    irreversible: false,
      profile: { key: "allowAirDrop", value: false },
    },
    {
      key: "restrictions.safariAcceptCookies",
      name: "Safari keeps fewer cookies",
      explanation: "Safari only keeps cookies from sites you visit.",
      why: "This is why you would want it.",
      presets: [],
      impact: "low",
      customizable: true,
      appleProtection: false,
    irreversible: false,
      profile: { key: "safariAcceptCookies", value: 1.5 },
    },
    ...[
      "lockdownMode",
      "advancedDataProtection",
      "stolenDeviceProtection",
      "strongPasscode",
      "automaticUpdates",
      "findMy",
    ].map((k) => entry({ key: `manual.protection.${k}`, presets: ["maximum"], appleProtection: true })),
  ];
  return {
    areas: [{ area: "test", title: "Test area", entries: [...base, ...extra] }],
    exclusions: opts.exclusions ?? exclusions,
    rawFiles: [],
  };
}

function problems(extra: EntrySource[] = [], opts = {}): string[] {
  return validateCatalog(buildCatalog(sources(extra, opts), apple), apple);
}

describe("validateCatalog", () => {
  it("accepts a valid catalog", () => {
    expect(problems()).toEqual([]);
  });

  it("requires presets to nest", () => {
    expect(problems([entry({ key: "manual.x.y", presets: ["basic"] })])).toContainEqual(
      expect.stringContaining("in Basic but not Enhanced"),
    );
    expect(problems([entry({ key: "manual.x.z", presets: ["enhanced"] })])).toContainEqual(
      expect.stringContaining("in Enhanced but not Maximum"),
    );
  });

  it("keeps Basic free of anything the user would notice", () => {
    expect(problems([entry({ key: "manual.x.y", presets: ["basic", "enhanced", "maximum"], impact: "low" })])).toContainEqual(
      expect.stringContaining('Basic items must have impact "none"'),
    );
    expect(problems([entry({ key: "manual.x.y", presets: ["enhanced", "maximum"], impact: "noticeable" })])).toContainEqual(
      expect.stringContaining("Enhanced items cannot be"),
    );
  });

  it("rejects forbidden keys even if a catalog entry uses one", () => {
    const bad = {
      key: "restrictions.allowChat",
      name: "Messages is off",
      explanation: "Messages stops working.",
      why: "This is why you would want it.",
      presets: ["maximum"],
      impact: "noticeable",
      customizable: true,
      appleProtection: false,
    irreversible: false,
      profile: { key: "allowChat", value: false },
    } as EntrySource;
    const found = problems([bad]);
    expect(found).toContainEqual(expect.stringContaining('"allowChat" is forbidden'));
  });

  it("rejects keys Apple does not define, wrong types, and no-op values", () => {
    const unknown = { ...entry({ key: "restrictions.made" }), manual: undefined, profile: { key: "allowTeleport", value: false } };
    delete (unknown as Record<string, unknown>).manual;
    expect(problems([unknown as EntrySource])).toContainEqual(expect.stringContaining("not an iOS key"));

    const noop = sources().areas[0]!.entries.find((e) => e.key === "restrictions.allowAirDrop")!;
    const asDefault = { ...noop, profile: { key: "allowAirDrop", value: true } } as EntrySource;
    const src = sources();
    src.areas[0]!.entries = src.areas[0]!.entries.map((e) => (e.key === noop.key ? asDefault : e));
    expect(validateCatalog(buildCatalog(src, apple), apple)).toContainEqual(expect.stringContaining("equals Apple's default"));

    const wrongType = src.areas[0]!.entries.map((e) =>
      e.key === "restrictions.safariAcceptCookies" ? ({ ...e, profile: { key: "safariAcceptCookies", value: true } } as EntrySource) : e,
    );
    src.areas[0]!.entries = wrongType;
    expect(validateCatalog(buildCatalog(src, apple), apple)).toContainEqual(expect.stringContaining("does not match Apple type"));
  });

  it("requires every Apple key to be in the catalog or excluded with a reason", () => {
    expect(problems([], { exclusions: [] })).toContainEqual(expect.stringContaining("allowChat is neither in the catalog nor excluded"));
  });

  it("holds the reason for a setting to the same voice rules, and carries it into the catalog", () => {
    expect(problems([entry({ key: "manual.x.y", why: "A profile can change this." })])).toEqual(expect.arrayContaining([expect.stringContaining("profiles?")]));
    expect(problems([entry({ key: "manual.x.y" })])).toEqual([]);
  });

  it("enforces the brand voice in user-facing text", () => {
    expect(problems([entry({ key: "manual.x.y", explanation: "Installs a profile through MDM." })])).toEqual(
      expect.arrayContaining([expect.stringContaining("profiles?"), expect.stringContaining("MDM")]),
    );
  });

  it("requires a way back for every manual step", () => {
    expect(
      problems([entry({ key: "manual.x.y", manual: { path: ["Wi-Fi"], set: "Off", undo: "Off", verify: "self" } })]),
    ).toContainEqual(expect.stringContaining('"set" and "undo" are the same'));
  });

  it("keeps the path a setting had on older iOS versions, and picks by version", () => {
    const source = entry({
      key: "manual.x.y",
      manual: {
        path: ["Siri", "Allow Notifications"],
        earlier: [{ before: 27, path: ["Apple Intelligence & Siri", "Allow Notifications"] }],
        set: "Off",
        undo: "On",
        verify: "self",
      },
    });
    const built = buildCatalog({ areas: [{ area: "a", title: "An area", entries: [source] }], exclusions, rawFiles: [] }, apple);
    const step = built.entries[0]!.enforcement;
    if (step.kind !== "manual") throw new Error("expected a manual step");
    expect(settingsPathFor(step, 26)).toEqual(["Apple Intelligence & Siri", "Allow Notifications"]);
    expect(settingsPathFor(step, 27)).toEqual(["Siri", "Allow Notifications"]);
    expect(settingsPathFor(step, 28)).toEqual(["Siri", "Allow Notifications"]);
    expect(built.entries[0]!.reversal).toMatchObject({ earlierSettingsPaths: step.earlierSettingsPaths });
  });

  it("says which iOS versions have a setting Apple added or removed", () => {
    const manual = { path: ["Siri", "Excluded Apps"], set: "Off", undo: "On", verify: "self" as const };
    const step = (ios?: { from?: number; before?: number }) => {
      const built = buildCatalog({ areas: [{ area: "a", title: "An area", entries: [entry({ key: "manual.x.y", manual: { ...manual, ...(ios ? { ios } : {}) } })] }], exclusions, rawFiles: [] }, apple);
      const enforcement = built.entries[0]!.enforcement;
      if (enforcement.kind !== "manual") throw new Error("expected a manual step");
      return enforcement;
    };
    expect([26, 27, 28].map((v) => isOnIOS(step(), v))).toEqual([true, true, true]);
    expect([26, 27, 28].map((v) => isOnIOS(step({ from: 27 }), v))).toEqual([false, true, true]);
    expect([26, 27, 28].map((v) => isOnIOS(step({ before: 27 }), v))).toEqual([true, false, false]);
    expect(
      problems([entry({ key: "manual.x.y", manual: { ...manual, ios: { from: 27 }, earlier: [{ before: 27, path: ["Old", "Place"] }] } })]),
    ).toContainEqual(expect.stringContaining("an earlier path is for iOS versions that don't have this setting"));
  });

  it("rejects an earlier path that says nothing new", () => {
    const manual = { path: ["Wi-Fi"], set: "Off", undo: "On", verify: "self" };
    expect(
      problems([entry({ key: "manual.x.y", manual: { ...manual, earlier: [{ before: 27, path: ["Wi-Fi"] }] } })]),
    ).toContainEqual(expect.stringContaining("an earlier path is the same as the current one"));
    expect(
      problems([
        entry({
          key: "manual.x.y",
          manual: { ...manual, earlier: [{ before: 27, path: ["WLAN"] }, { before: 27, path: ["Wi-Fi Networks"] }] },
        }),
      ]),
    ).toContainEqual(expect.stringContaining("two earlier paths for the same iOS version"));
  });

  it("requires a stated source for anything that claims to be verified", () => {
    expect(
      problems([entry({ key: "manual.x.y", manual: { path: ["Wi-Fi"], set: "On", undo: "Off", verify: "server" } })]),
    ).toContainEqual(expect.stringContaining("must say what it reads"));
  });

  it("keeps finishing touches few, ranked once each, and inside a preset", () => {
    const touch = (key: string, rank: number, presets: EntrySource["presets"] = ["maximum"]) =>
      entry({ key, presets, manual: { path: ["Wi-Fi"], set: "Off", undo: "On", verify: "self", touch: rank } });
    expect(problems([touch("manual.t.one", 1), touch("manual.t.two", 2)])).toEqual([]);
    expect(problems([touch("manual.t.one", 1), touch("manual.t.two", 1)])).toContainEqual(
      expect.stringContaining("rank 1 is used twice"),
    );
    expect(problems([touch("manual.t.none", 3, [])])).toContainEqual(expect.stringContaining("must be in a preset"));
    const many = Array.from({ length: 12 }, (_, i) => touch(`manual.t.n${i}`, i + 1));
    expect(problems(many)).toContainEqual(expect.stringContaining("maximum has 12 finishing touches"));
  });

  it("rejects duplicate keys and duplicate Apple keys", () => {
    expect(problems([entry({ key: "manual.a.basic", presets: ["basic", "enhanced", "maximum"] })])).toContainEqual(
      expect.stringContaining("duplicate key"),
    );
  });

  it("requires all six Apple protections", () => {
    const src = sources();
    src.areas[0]!.entries = src.areas[0]!.entries.filter((e) => e.key !== "manual.protection.findMy");
    expect(validateCatalog(buildCatalog(src, apple), apple)).toContainEqual(
      expect.stringContaining("missing Apple protection manual.protection.findMy"),
    );
  });
});
