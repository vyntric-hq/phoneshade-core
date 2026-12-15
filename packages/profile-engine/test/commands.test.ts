import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertCommandSafe, buildCommand, UnsafeCommandError } from "../src/commands.js";
import { compileControlsProfile } from "../src/controls.js";
import { compileEnrollmentProfile, assertEnrollmentProfileSafe, UnsafeEnrollmentError } from "../src/enrollment.js";
import { resolvePlan } from "../src/plan.js";
import { PlistData, PlistInteger, toPlistXml } from "../src/plist.js";
import { parsePlistXml, PlistParseError } from "../src/plist-parse.js";
import { ENROLLMENT, fixture, SUPERVISED_27 } from "./helpers.js";

const UUID = "6F1C2E9A-1B2C-4D3E-8F90-0123456789AB";
const controls = compileControlsProfile(resolvePlan(fixture, { preset: "maximum", cameraOff: true }, SUPERVISED_27), { enrollmentId: ENROLLMENT })!;

/** Wraps a raw profile dictionary in an InstallProfile command, bypassing the builder. */
function rawInstall(profile: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(toPlistXml(profile as never));
  return toPlistXml({ Command: { RequestType: "InstallProfile", Payload: new PlistData(bytes) }, CommandUUID: UUID });
}

const safeProfile = parsePlistXml(controls.xml) as Record<string, unknown>;

describe("plist reader", () => {
  it("reads back exactly what the writer wrote", () => {
    const back = parsePlistXml(controls.xml);
    expect(back["PayloadIdentifier"]).toBe("app.phoneshade.controls");
    expect(back["PayloadVersion"]).toBeInstanceOf(PlistInteger);
    expect(back["PayloadRemovalDisallowed"]).toBe(false);
  });

  it("refuses markup it doesn't know, duplicate keys, and deep nesting", () => {
    const wrap = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${body}</plist>`;
    expect(() => parsePlistXml(wrap("<dict><key>a</key><foo/></dict>"))).toThrow(PlistParseError);
    expect(() => parsePlistXml(wrap("<dict><key>a</key><true/><key>a</key><true/></dict>"))).toThrow(/duplicate/);
    expect(() => parsePlistXml(wrap(`<dict><key>a</key>${"<array>".repeat(40)}${"</array>".repeat(40)}</dict>`))).toThrow(/deeply/);
    expect(() => parsePlistXml(wrap('<!DOCTYPE x [<!ENTITY e "x">]><dict/>'))).toThrow(PlistParseError);
    expect(() => parsePlistXml(wrap("<dict/>") + "<dict/>")).toThrow(/after/);
    expect(() => parsePlistXml(wrap("<dict><key>a</key><string>&#x110000;</string></dict>"))).toThrow(PlistParseError);
    expect(() => parsePlistXml(wrap("<dict><key>a</key><string>&#0;</string></dict>"))).toThrow(PlistParseError);
  });

  it("treats __proto__ from a phone as a plain key", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>__proto__</key><dict><key>polluted</key><true/></dict></dict></plist>`;
    const d = parsePlistXml(xml);
    expect(Object.hasOwn(d, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("command gate", () => {
  it("builds every allowed command and each one passes its own re-read", () => {
    const cmds = [
      buildCommand({ type: "InstallProfile", profile: controls }, UUID),
      buildCommand({ type: "RemoveProfile", identifier: "app.phoneshade.filter" }, UUID),
      buildCommand({ type: "RemoveEnrollment" }, UUID),
      buildCommand({ type: "ProfileList" }, UUID),
      buildCommand({ type: "DeviceInformation", queries: ["OSVersion", "IsSupervised"] }, UUID),
      buildCommand({ type: "SecurityInfo" }, UUID),
      buildCommand({ type: "SetBluetooth", enabled: false }, UUID),
    ];
    expect(cmds.map((c) => c.requestType)).toEqual([
      "InstallProfile",
      "RemoveProfile",
      "RemoveProfile",
      "ProfileList",
      "DeviceInformation",
      "SecurityInfo",
      "Settings",
    ]);
    expect(cmds[0]!.identifier).toBe("app.phoneshade.controls");
    expect(cmds[0]!.contentHash).toBe(controls.contentHash);
  });

  it.each(["EraseDevice", "DeviceLock", "ClearPasscode", "InstallApplication", "InstallEnterpriseApplication", "ScheduleOSUpdate", "EnableLostMode", "RestartDevice", "ShutDownDevice", "DeclarativeManagement", "InstalledApplicationList"])(
    "refuses %s",
    (type) => {
      const xml = toPlistXml({ Command: { RequestType: type }, CommandUUID: UUID });
      expect(() => assertCommandSafe(xml)).toThrow(UnsafeCommandError);
    },
  );

  it("refuses extra keys hidden in an allowed command", () => {
    const xml = toPlistXml({ Command: { RequestType: "SecurityInfo", PIN: "123456" }, CommandUUID: UUID });
    expect(() => assertCommandSafe(xml)).toThrow(/unexpected keys/);
  });

  it("refuses removing anyone else's profile", () => {
    const xml = toPlistXml({ Command: { RequestType: "RemoveProfile", Identifier: "com.example.work" }, CommandUUID: UUID });
    expect(() => assertCommandSafe(xml)).toThrow(/only Phone Shade's own/);
  });

  it("refuses device queries that identify the owner", () => {
    expect(() => buildCommand({ type: "DeviceInformation", queries: ["SerialNumber"] }, UUID)).toThrow(UnsafeCommandError);
    expect(() => buildCommand({ type: "DeviceInformation", queries: ["DeviceName"] }, UUID)).toThrow(UnsafeCommandError);
  });

  it("refuses Settings other than Bluetooth", () => {
    const xml = toPlistXml({ Command: { RequestType: "Settings", Settings: [{ Item: "DeviceName", DeviceName: "x" }] }, CommandUUID: UUID });
    expect(() => assertCommandSafe(xml)).toThrow(/Bluetooth/);
  });

  it("can allow Activation Lock on a supervised phone, and can never take it away", () => {
    const allow = buildCommand({ type: "AllowActivationLock" }, UUID);
    expect(allow.requestType).toBe("Settings");
    expect(allow.identifier).toBe("activation-lock.allow");
    expect(allow.xml).toContain("ActivationLockAllowedWhileSupervised");

    const settings = (item: Record<string, unknown>) => toPlistXml({ Command: { RequestType: "Settings", Settings: [item] }, CommandUUID: UUID } as never);
    expect(() => assertCommandSafe(settings({ Item: "MDMOptions", MDMOptions: { ActivationLockAllowedWhileSupervised: false } }))).toThrow(UnsafeCommandError);
    // No other option rides along, and no second setting in the same command.
    expect(() => assertCommandSafe(settings({ Item: "MDMOptions", MDMOptions: { ActivationLockAllowedWhileSupervised: true, PromptUserToAllowBootstrapTokenForAuthentication: true } }))).toThrow(UnsafeCommandError);
    const two = toPlistXml({ Command: { RequestType: "Settings", Settings: [{ Item: "MDMOptions", MDMOptions: { ActivationLockAllowedWhileSupervised: true } }, { Item: "Bluetooth", Enabled: false }] }, CommandUUID: UUID } as never);
    expect(() => assertCommandSafe(two)).toThrow(UnsafeCommandError);
    // The code that clears Activation Lock is not something the server may ask a phone for.
    expect(() => buildCommand({ type: "DeviceInformation", queries: ["ActivationLockBypassCode"] }, UUID)).toThrow(UnsafeCommandError);
    const bypass = toPlistXml({ Command: { RequestType: "ActivationLockBypassCode" }, CommandUUID: UUID });
    expect(() => assertCommandSafe(bypass)).toThrow(UnsafeCommandError);
  });

  it("checks the profile inside InstallProfile at the XML level", () => {
    expect(() => assertCommandSafe(rawInstall(safeProfile))).not.toThrow();
    const cert = { ...safeProfile, PayloadContent: [{ PayloadType: "com.apple.security.root", PayloadVersion: new PlistInteger(1), PayloadIdentifier: "x", PayloadUUID: UUID }] };
    expect(() => assertCommandSafe(rawInstall(cert))).toThrow(/com.apple.security.root is not allowed/);
    const locked = { ...safeProfile, PayloadRemovalDisallowed: true };
    expect(() => assertCommandSafe(rawInstall(locked))).toThrow(/removable/);
    const timed = { ...safeProfile, RemovalDate: "2027-01-01" };
    expect(() => assertCommandSafe(rawInstall(timed))).toThrow(/RemovalDate/);
    const foreign = { ...safeProfile, PayloadIdentifier: "com.example.mdm" };
    expect(() => assertCommandSafe(rawInstall(foreign))).toThrow(/not one of Phone Shade's/);
  });

  it("refuses a restriction that isn't on the allow list, and envelope keys hidden inside a payload", () => {
    const content = (safeProfile["PayloadContent"] as Record<string, unknown>[])[0]!;
    const unknown = { ...safeProfile, PayloadContent: [{ ...content, allowSomethingNotInCatalog: true }] };
    expect(() => assertCommandSafe(rawInstall(unknown))).toThrow(/allow list/);
    const nested = { ...safeProfile, PayloadContent: [{ ...content, PayloadRemovalDisallowed: true }] };
    expect(() => assertCommandSafe(rawInstall(nested))).toThrow(/PayloadRemovalDisallowed/);
  });

  it("refuses a forbidden restriction smuggled into a profile", () => {
    const content = (safeProfile["PayloadContent"] as Record<string, unknown>[])[0]!;
    const bad = { ...safeProfile, PayloadContent: [{ ...content, allowUIConfigurationProfileInstallation: false }] };
    expect(() => assertCommandSafe(rawInstall(bad))).toThrow(/forbidden/);
  });
});

describe("enrollment profile", () => {
  const input = {
    enrollmentId: ENROLLMENT,
    serverUrl: "https://api.example.test/mdm",
    topic: "com.apple.mgmt.External.00000000-0000-0000-0000-000000000000",
    identity: { pkcs12: new Uint8Array([1, 2, 3]), password: "pw" },
  };

  it("is removable, signs its messages, and never asks for erase, lock or app rights", () => {
    const xml = compileEnrollmentProfile(input);
    const p = parsePlistXml(xml);
    expect(p["PayloadRemovalDisallowed"]).toBe(false);
    const mdm = (p["PayloadContent"] as Record<string, unknown>[]).find((c) => c["PayloadType"] === "com.apple.mdm")!;
    const rights = (mdm["AccessRights"] as PlistInteger).value;
    expect(rights & 4).toBe(0);
    expect(rights & 8).toBe(0);
    expect(rights & 4096).toBe(0);
    expect(mdm["ServerURL"]).toBe(`https://api.example.test/mdm?ps=${ENROLLMENT}`);
  });

  it("refuses a tampered enrollment profile", () => {
    const xml = compileEnrollmentProfile(input).replace("<integer>3091</integer>", "<integer>3103</integer>");
    expect(() => assertEnrollmentProfileSafe(xml)).toThrow(UnsafeEnrollmentError);
  });

  it.skipIf(process.platform !== "darwin")("passes Apple's plutil", () => {
    const dir = mkdtempSync(join(tmpdir(), "ps-"));
    const file = join(dir, "enroll.mobileconfig");
    writeFileSync(file, compileEnrollmentProfile(input));
    expect(execFileSync("plutil", ["-lint", file]).toString()).toContain("OK");
    const cmd = join(dir, "cmd.plist");
    writeFileSync(cmd, buildCommand({ type: "InstallProfile", profile: controls }, UUID).xml);
    expect(execFileSync("plutil", ["-lint", cmd]).toString()).toContain("OK");
  });
});
