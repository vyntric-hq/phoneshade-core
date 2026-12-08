import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRESET_IDS, readBuiltCatalog } from "@phoneshade/catalog";
import { describe, expect, it } from "vitest";
import { compileControlsProfile } from "../src/controls.js";
import { compileFilterProfile, FILTER_FEATURES } from "../src/filter.js";
import { compileDnsProfile, IntegrationInputError, parseIntegrationInput } from "../src/dns.js";
import { resolvePlan } from "../src/plan.js";
import { assertProfileSafe, UnsafeProfileError } from "../src/safety.js";
import { catalogOf, entry, ENROLLMENT, fixture, profileEnforcement, SUPERVISED_27 } from "./helpers.js";

const compile = (preset: "basic" | "enhanced" | "maximum", enrollmentId = ENROLLMENT) =>
  compileControlsProfile(resolvePlan(fixture, { preset }, SUPERVISED_27), { enrollmentId });

const hasPlutil = (() => {
  try {
    execFileSync("plutil", ["-help"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("controls profile", () => {
  it("writes the chosen settings with Apple's value types, and stays removable", () => {
    const xml = compile("enhanced")!.xml;
    expect(xml).toContain("<key>forceLimitAdTracking</key>\n\t\t\t<true/>");
    expect(xml).toContain("<key>safariAcceptCookies</key>\n\t\t\t<real>1.5</real>");
    expect(xml).toContain("<key>PayloadRemovalDisallowed</key>\n\t<false/>");
    expect(xml).toContain("<string>app.phoneshade.controls</string>");
    expect(xml).not.toContain(ENROLLMENT);
  });

  it("is deterministic: same plan, same bytes; resending is a no-op", () => {
    expect(compile("maximum")!.xml).toBe(compile("maximum")!.xml);
  });

  it("gives each phone its own UUIDs and changes them when the settings change", () => {
    const uuids = (xml: string) => [...xml.matchAll(/<key>PayloadUUID<\/key>\n\t*<string>([0-9A-F-]{36})<\/string>/g)].map((m) => m[1]);
    const a = compile("enhanced")!;
    const b = compile("enhanced", "enr_other_000002")!;
    const c = compile("maximum")!;
    expect(uuids(a.xml)).toHaveLength(2);
    expect(uuids(a.xml)).not.toEqual(uuids(b.xml));
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.contentHash).not.toBe(c.contentHash);
    expect(uuids(a.xml)).not.toEqual(uuids(c.xml));
  });

  it("returns nothing when there are no settings to send", () => {
    const onlyChecklist = resolvePlan(fixture, { preset: "basic", turnedOff: ["restrictions.forceLimitAdTracking"] }, SUPERVISED_27);
    expect(compileControlsProfile(onlyChecklist, { enrollmentId: ENROLLMENT })).toBeNull();
  });

  it("refuses a forbidden key even if a tampered catalog includes it", () => {
    const tampered = catalogOf([entry({ key: "restrictions.allowChat", presets: ["basic"], enforcement: profileEnforcement("allowChat", false) })]);
    const plan = resolvePlan(tampered, { preset: "basic" }, SUPERVISED_27);
    expect(() => compileControlsProfile(plan, { enrollmentId: ENROLLMENT })).toThrow(UnsafeProfileError);
  });

  it.each([
    ["an app rating limit that could hide Phone Shade", "ratingApps", 0, "integer"],
    ["blocking purchases", "allowInAppPurchases", false, "boolean"],
    ["a numeric value outside the allow list", "safariAcceptCookies", 0, "real"],
    ["a string pretending to be false", "allowAirDrop", "false", "boolean"],
    ["a key that would overwrite the envelope", "PayloadUUID", true, "boolean"],
  ] as const)("refuses %s from a tampered catalog", (_label, key, value, valueType) => {
    const enforcement = { ...profileEnforcement(key, true), value: value as boolean, valueType };
    const tampered = catalogOf([entry({ key: `restrictions.${key}`, presets: ["basic"], enforcement })]);
    const plan = resolvePlan(tampered, { preset: "basic" }, SUPERVISED_27);
    expect(() => compileControlsProfile(plan, { enrollmentId: ENROLLMENT })).toThrow(UnsafeProfileError);
  });

  it("hashes integers and reals differently, so a type change is seen as drift", () => {
    const withType = (valueType: "integer" | "real") =>
      compileControlsProfile(
        resolvePlan(
          catalogOf([entry({ key: "restrictions.safariAcceptCookies", presets: ["basic"], enforcement: profileEnforcement("safariAcceptCookies", 1, { valueType }) })]),
          { preset: "basic" },
          SUPERVISED_27,
        ),
        { enrollmentId: ENROLLMENT },
      )!;
    expect(withType("integer").contentHash).not.toBe(withType("real").contentHash);
  });

  it("refuses an enrollment ID that could smuggle text into the profile", () => {
    expect(() => compile("basic", "</string><true/>")).toThrow(RangeError);
    expect(() => compile("basic", "short")).toThrow(RangeError);
  });

  it.runIf(hasPlutil)("produces files Apple's own tools accept", () => {
    const dir = mkdtempSync(join(tmpdir(), "phoneshade-"));
    const file = join(dir, "p.mobileconfig");
    writeFileSync(file, compile("maximum")!.xml);
    expect(execFileSync("plutil", ["-lint", file], { encoding: "utf8" })).toMatch(/OK/);
  });
});

describe("the real catalog's presets", () => {
  const catalog = readBuiltCatalog();
  for (const preset of PRESET_IDS) {
    it(`${preset} compiles safely on supervised and unsupervised phones`, () => {
      for (const device of [SUPERVISED_27, { supervised: false, osVersion: "26.0" }]) {
        const plan = resolvePlan(catalog, { preset }, device);
        const profile = compileControlsProfile(plan, { enrollmentId: ENROLLMENT });
        expect(profile).not.toBeNull();
        expect(plan.profile.every((p) => p.enforcement.payloadType === "com.apple.applicationaccess")).toBe(true);
      }
    });
  }

  it("a stronger preset never sends fewer settings", () => {
    const counts = PRESET_IDS.map((preset) => resolvePlan(catalog, { preset }, SUPERVISED_27).profile.length);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });
});

describe("DNS integration profile", () => {
  it("accepts a bare ID or the provider's own link, and nothing else", () => {
    expect(parseIntegrationInput("nextdns", "abc123")).toEqual({ provider: "nextdns", id: "abc123" });
    expect(parseIntegrationInput("nextdns", " https://dns.nextdns.io/ABC123 ")).toEqual({ provider: "nextdns", id: "abc123" });
    expect(parseIntegrationInput("controld", "https://dns.controld.com/myresolver01").id).toBe("myresolver01");
    for (const bad of [
      "abc12",
      "https://evil.example/abc123",
      "http://dns.nextdns.io/abc123",
      "https://dns.nextdns.io/abc123/extra",
      "https://dns.nextdns.io/abc123?x=1",
      "https://dns.nextdns.io.evil.example/abc123",
      "https://user@dns.nextdns.io/abc123",
      "abc123</string>",
    ]) {
      expect(() => parseIntegrationInput("nextdns", bad), bad).toThrow(IntegrationInputError);
    }
  });

  it("builds an encrypted DNS profile the user can always switch off", () => {
    const { xml, identifier } = compileDnsProfile({ provider: "nextdns", id: "abc123" }, { enrollmentId: ENROLLMENT });
    expect(identifier).toBe("app.phoneshade.dns");
    expect(xml).toContain("<string>com.apple.dnsSettings.managed</string>");
    expect(xml).toContain("<string>https://dns.nextdns.io/abc123</string>");
    expect(xml).toContain("<string>HTTPS</string>");
    expect(xml).not.toContain("ProhibitDisablement");
  });

  it("re-validates stored integrations before compiling", () => {
    expect(() => compileDnsProfile({ provider: "controld", id: "x" }, { enrollmentId: ENROLLMENT })).toThrow(IntegrationInputError);
  });
});

describe("payload allow list", () => {
  const base = { PayloadType: "Configuration", PayloadRemovalDisallowed: false };
  it.each([
    ["certificates", { PayloadType: "com.apple.security.root" }],
    ["VPN", { PayloadType: "com.apple.vpn.managed" }],
    ["content filter", { PayloadType: "com.apple.webcontent-filter" }],
    ["proxy", { PayloadType: "com.apple.proxy.http.global" }],
    ["forbidden restriction", { PayloadType: "com.apple.applicationaccess", allowEraseContentAndSettings: false }],
    ["DNS that can't be switched off", { PayloadType: "com.apple.dnsSettings.managed", DNSSettings: {}, ProhibitDisablement: true }],
  ])("refuses %s", (_label, payload) => {
    expect(() => assertProfileSafe({ ...base, PayloadContent: [payload] })).toThrow(UnsafeProfileError);
  });

  it("refuses DNS pointing anywhere but the supported services", () => {
    const dns = (ServerURL: string) => ({
      ...base,
      PayloadContent: [{ PayloadType: "com.apple.dnsSettings.managed", DNSSettings: { DNSProtocol: "HTTPS", ServerURL } }],
    });
    expect(() => assertProfileSafe(dns("https://dns.nextdns.io/abc123"))).not.toThrow();
    expect(() => assertProfileSafe(dns("https://evil.example/dns-query"))).toThrow(UnsafeProfileError);
    expect(() => assertProfileSafe(dns("https://dns.nextdns.io:8443/abc123"))).toThrow(UnsafeProfileError);
  });

  it("refuses a profile the user can't remove", () => {
    expect(() =>
      assertProfileSafe({ PayloadType: "Configuration", PayloadRemovalDisallowed: true, PayloadContent: [{ PayloadType: "com.apple.applicationaccess" }] }),
    ).toThrow(/removable/);
  });
});

describe("DNS provider names", () => {
  it("fails closed with a clear error on an unknown provider", () => {
    expect(() => parseIntegrationInput("__proto__" as never, "abc123")).toThrow(IntegrationInputError);
  });
});

describe("filtering profile", () => {
  it("turns on Phone Shade's own extension with the plan's features, on unsupervised phones too", () => {
    const plan = resolvePlan(fixture, { preset: "basic" }, { supervised: false, osVersion: "26.4" });
    const { xml, identifier } = compileFilterProfile(plan, { enrollmentId: ENROLLMENT })!;
    expect(identifier).toBe("app.phoneshade.filter");
    expect(xml).toContain("<string>com.apple.dnsProxy.managed</string>");
    expect(xml).toContain("<string>app.phoneshade.ios.filter</string>");
    expect(xml).toContain("<string>trackers</string>");
    expect(xml).toContain("<string>https://dns.quad9.net/dns-query</string>");
  });

  it("sends nothing when the user's own DNS service replaces filtering", () => {
    const plan = resolvePlan(fixture, { preset: "basic", ownDnsService: true }, SUPERVISED_27);
    expect(compileFilterProfile(plan, { enrollmentId: ENROLLMENT })).toBeNull();
  });

  it("refuses a DNS proxy pointing at anyone else's extension or resolver", () => {
    const base = { PayloadType: "Configuration", PayloadRemovalDisallowed: false };
    const proxy = (over: Record<string, unknown>) => ({
      ...base,
      PayloadContent: [
        {
          PayloadType: "com.apple.dnsProxy.managed",
          AppBundleIdentifier: "app.phoneshade.ios",
          ProviderBundleIdentifier: "app.phoneshade.ios.filter",
          ProviderConfiguration: { Features: ["trackers"], Resolver: "https://dns.quad9.net/dns-query" },
          ...over,
        },
      ],
    });
    expect(() => assertProfileSafe(proxy({}))).not.toThrow();
    expect(() => assertProfileSafe(proxy({ AppBundleIdentifier: "com.evil.app" }))).toThrow(UnsafeProfileError);
    expect(() => assertProfileSafe(proxy({ ProviderConfiguration: { Features: [], Resolver: "https://evil.example" } }))).toThrow(UnsafeProfileError);
    expect(() => assertProfileSafe(proxy({ ProviderDesignatedRequirement: "anything" }))).toThrow(UnsafeProfileError);
    for (const missing of ["AppBundleIdentifier", "ProviderBundleIdentifier", "ProviderConfiguration"]) {
      const p = proxy({});
      delete (p.PayloadContent[0] as Record<string, unknown>)[missing];
      expect(() => assertProfileSafe(p), missing).toThrow(/missing/);
    }
  });

  it("knows every feature the real catalog uses", () => {
    for (const e of readBuiltCatalog().entries) {
      if (e.enforcement.kind === "filter") expect(FILTER_FEATURES.has(e.enforcement.feature), e.key).toBe(true);
    }
  });
});
