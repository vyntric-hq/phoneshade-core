import { randomUUID } from "node:crypto";
import { CONTROLS_IDENTIFIER } from "./controls.js";
import { DNS_IDENTIFIER } from "./dns.js";
import type { CompiledProfile } from "./envelope.js";
import { FILTER_IDENTIFIER } from "./filter.js";
import { ENROLLMENT_PROFILE_IDENTIFIER } from "./enrollment.js";
import { PlistData, type PlistDict, toPlistXml } from "./plist.js";
import { isDict, type ParsedPlistValue, parsePlistXml } from "./plist-parse.js";
import { assertProfileSafe, UnsafeProfileError } from "./safety.js";

/**
 * The only commands Phone Shade's management server can send to a phone.
 *
 * Every command is built here and then re-read from its own XML by assertCommandSafe,
 * which checks the request type, every key, and, for profiles, the decoded profile
 * against assertProfileSafe. Erase, lock, passcode removal, app installs, and every
 * other request type are refused because they are not on the list. The enrollment
 * profile also withholds those rights from the server, so the phone itself refuses
 * them too (see enrollment.ts).
 */

/** Profiles Phone Shade installs and may remove. Nothing else can be removed. */
export const PHONESHADE_PROFILE_IDENTIFIERS: ReadonlySet<string> = new Set([
  CONTROLS_IDENTIFIER,
  DNS_IDENTIFIER,
  FILTER_IDENTIFIER,
]);

/** DeviceInformation queries the server may ask for: what is needed to plan, nothing that identifies the owner. */
export const ALLOWED_DEVICE_QUERIES: ReadonlySet<string> = new Set([
  "OSVersion",
  "BuildVersion",
  "ModelName",
  "ProductName",
  "IsSupervised",
  "IsActivationLockEnabled",
]);

export type CommandSpec =
  | { type: "InstallProfile"; profile: CompiledProfile }
  | { type: "RemoveProfile"; identifier: string }
  /** Removes the enrollment itself; only used when the user removes Phone Shade or deletes their account. */
  | { type: "RemoveEnrollment" }
  | { type: "ProfileList" }
  | { type: "DeviceInformation"; queries: string[] }
  | { type: "SecurityInfo" }
  /** Bluetooth on or off. Apple only allows this on supervised phones. */
  | { type: "SetBluetooth"; enabled: boolean }
  /**
   * Lets the person's own Activation Lock work again. Apple switches it off on a supervised
   * phone until the management server says it may be used; with this, turning Find My on
   * ties the phone to their Apple Account as on any other iPhone. The server never asks the
   * phone for the code that would clear the lock (no such query is on the list above), so
   * only the person's Apple Account can.
   */
  | { type: "AllowActivationLock" };

/** What a command that lets Activation Lock back on is recorded under. */
export const ALLOW_ACTIVATION_LOCK = "activation-lock.allow";

export type RequestType = "InstallProfile" | "RemoveProfile" | "ProfileList" | "DeviceInformation" | "SecurityInfo" | "Settings";

declare const checked: unique symbol;
/** A command whose XML has passed assertCommandSafe. Only this module creates them. */
export interface SafeCommand {
  readonly uuid: string;
  readonly requestType: RequestType;
  /** For profile commands, the profile identifier the command touches. */
  readonly identifier: string | null;
  /** For InstallProfile, the content hash of the profile being installed. */
  readonly contentHash: string | null;
  readonly xml: string;
  readonly [checked]: true;
}

export class UnsafeCommandError extends Error {
  override name = "UnsafeCommandError";
}

const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

/** Builds a command and checks the XML it produced before returning it. */
export function buildCommand(spec: CommandSpec, uuid: string = randomUUID()): SafeCommand {
  const command: Record<string, PlistDict[string]> = {};
  let contentHash: string | null = null;
  switch (spec.type) {
    case "InstallProfile":
      command["RequestType"] = "InstallProfile";
      command["Payload"] = new PlistData(new TextEncoder().encode(spec.profile.xml));
      contentHash = spec.profile.contentHash;
      break;
    case "RemoveProfile":
      command["RequestType"] = "RemoveProfile";
      command["Identifier"] = spec.identifier;
      break;
    case "RemoveEnrollment":
      command["RequestType"] = "RemoveProfile";
      command["Identifier"] = ENROLLMENT_PROFILE_IDENTIFIER;
      break;
    case "ProfileList":
      command["RequestType"] = "ProfileList";
      command["ManagedOnly"] = true;
      break;
    case "DeviceInformation":
      command["RequestType"] = "DeviceInformation";
      command["Queries"] = [...spec.queries];
      break;
    case "SecurityInfo":
      command["RequestType"] = "SecurityInfo";
      break;
    case "SetBluetooth":
      command["RequestType"] = "Settings";
      command["Settings"] = [{ Item: "Bluetooth", Enabled: spec.enabled }];
      break;
    case "AllowActivationLock":
      command["RequestType"] = "Settings";
      command["Settings"] = [{ Item: "MDMOptions", MDMOptions: { ActivationLockAllowedWhileSupervised: true } }];
      break;
  }
  const xml = toPlistXml({ Command: command, CommandUUID: uuid });
  const safe = assertCommandSafe(xml);
  if (contentHash !== null) return { ...safe, contentHash };
  return safe;
}

function keysAre(dict: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(dict).sort().join(",") === [...expected].sort().join(",");
}

/**
 * Re-reads a command's XML and refuses anything outside the allow list. The management
 * server calls this on every command immediately before it is queued.
 */
export function assertCommandSafe(xml: string): SafeCommand {
  let root;
  try {
    root = parsePlistXml(xml);
  } catch (err) {
    throw new UnsafeCommandError(`command is not a readable property list: ${(err as Error).message}`);
  }
  if (!keysAre(root, ["Command", "CommandUUID"])) throw new UnsafeCommandError("command must have exactly Command and CommandUUID");
  const uuid = root["CommandUUID"];
  if (typeof uuid !== "string" || !UUID.test(uuid)) throw new UnsafeCommandError("CommandUUID must be a UUID");
  const cmd = root["Command"];
  if (!isDict(cmd)) throw new UnsafeCommandError("Command must be a dictionary");
  const type = cmd["RequestType"];
  let identifier: string | null = null;

  switch (type) {
    case "InstallProfile": {
      if (!keysAre(cmd, ["RequestType", "Payload"])) throw new UnsafeCommandError("InstallProfile has unexpected keys");
      const payload = cmd["Payload"];
      if (!(payload instanceof PlistData)) throw new UnsafeCommandError("InstallProfile payload must be data");
      let profile;
      try {
        profile = parsePlistXml(new TextDecoder("utf-8", { fatal: true }).decode(payload.bytes));
      } catch (err) {
        throw new UnsafeCommandError(`profile is not a readable property list: ${(err as Error).message}`);
      }
      try {
        assertProfileSafe(profile);
      } catch (err) {
        if (err instanceof UnsafeProfileError) throw new UnsafeCommandError(`profile refused: ${err.message}`);
        throw err;
      }
      identifier = stringOrNull(profile["PayloadIdentifier"]);
      if (identifier === null || !PHONESHADE_PROFILE_IDENTIFIERS.has(identifier)) {
        throw new UnsafeCommandError(`profile identifier ${String(identifier)} is not one of Phone Shade's`);
      }
      break;
    }
    case "RemoveProfile": {
      if (!keysAre(cmd, ["RequestType", "Identifier"])) throw new UnsafeCommandError("RemoveProfile has unexpected keys");
      identifier = stringOrNull(cmd["Identifier"]);
      if (identifier === null || !(PHONESHADE_PROFILE_IDENTIFIERS.has(identifier) || identifier === ENROLLMENT_PROFILE_IDENTIFIER)) {
        throw new UnsafeCommandError(`can't remove ${String(identifier)}; only Phone Shade's own profiles`);
      }
      break;
    }
    case "ProfileList":
      if (!keysAre(cmd, ["RequestType", "ManagedOnly"]) || cmd["ManagedOnly"] !== true) {
        throw new UnsafeCommandError("ProfileList must ask for managed profiles only");
      }
      break;
    case "DeviceInformation": {
      if (!keysAre(cmd, ["RequestType", "Queries"])) throw new UnsafeCommandError("DeviceInformation has unexpected keys");
      const queries = cmd["Queries"];
      if (!Array.isArray(queries) || queries.length === 0 || !queries.every((q) => typeof q === "string" && ALLOWED_DEVICE_QUERIES.has(q))) {
        throw new UnsafeCommandError("DeviceInformation may only ask for allowed queries");
      }
      break;
    }
    case "SecurityInfo":
      if (!keysAre(cmd, ["RequestType"])) throw new UnsafeCommandError("SecurityInfo has unexpected keys");
      break;
    case "Settings": {
      if (!keysAre(cmd, ["RequestType", "Settings"])) throw new UnsafeCommandError("Settings has unexpected keys");
      const items = cmd["Settings"];
      const item = Array.isArray(items) && items.length === 1 && isDict(items[0]) ? items[0] : null;
      const bluetooth = item !== null && keysAre(item, ["Item", "Enabled"]) && item["Item"] === "Bluetooth" && typeof item["Enabled"] === "boolean";
      // Only ever to allow it: the server can give Activation Lock back, never take it away.
      const options = item !== null && keysAre(item, ["Item", "MDMOptions"]) && item["Item"] === "MDMOptions" ? item["MDMOptions"] : undefined;
      const allowsActivationLock = isDict(options) && keysAre(options, ["ActivationLockAllowedWhileSupervised"]) && options["ActivationLockAllowedWhileSupervised"] === true;
      if (!bluetooth && !allowsActivationLock) throw new UnsafeCommandError("Settings may only switch Bluetooth on or off, or allow Activation Lock");
      if (allowsActivationLock) identifier = ALLOW_ACTIVATION_LOCK;
      break;
    }
    default:
      throw new UnsafeCommandError(`request type ${String(type)} is not allowed`);
  }
  return { uuid, requestType: type, identifier, contentHash: null, xml } as unknown as SafeCommand;
}

function stringOrNull(v: ParsedPlistValue | undefined): string | null {
  return typeof v === "string" ? v : null;
}
