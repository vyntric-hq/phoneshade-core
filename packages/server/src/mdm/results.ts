import { isDict, type ParsedPlistDict, parsePlistXml, PlistInteger } from "@phoneshade/profile-engine";

/**
 * Readers for what a phone sends back. Everything here comes from the phone, so every
 * field is checked for type and anything unexpected is ignored rather than trusted.
 */

export interface CommandReport {
  status: string;
  commandUuid: string | null;
  udid: string | null;
  body: ParsedPlistDict;
}

export function parseReport(raw: Buffer): CommandReport {
  const body = parsePlistXml(raw.toString("utf8"));
  const status = typeof body["Status"] === "string" ? body["Status"] : "Unknown";
  const commandUuid = typeof body["CommandUUID"] === "string" ? body["CommandUUID"] : null;
  const udid = typeof body["UDID"] === "string" ? body["UDID"] : null;
  return { status, commandUuid, udid, body };
}

export function checkinFacts(raw: Buffer): { osVersion: string | null; model: string | null } {
  const body = parsePlistXml(raw.toString("utf8"));
  return { osVersion: versionOrNull(body["OSVersion"]), model: shortString(body["ProductName"]) };
}

export function profileListOf(body: ParsedPlistDict): { identifier: string; payloadUuid: string }[] {
  const list = body["ProfileList"];
  if (!Array.isArray(list)) return [];
  return list.flatMap((p) => {
    if (!isDict(p) || typeof p["PayloadIdentifier"] !== "string" || typeof p["PayloadUUID"] !== "string") return [];
    return [{ identifier: p["PayloadIdentifier"], payloadUuid: p["PayloadUUID"] }];
  });
}

export function deviceInfoOf(body: ParsedPlistDict): {
  osVersion?: string;
  model?: string;
  supervised?: boolean;
  activationLock?: boolean;
} {
  const q = body["QueryResponses"];
  if (!isDict(q)) return {};
  const out: { osVersion?: string; model?: string; supervised?: boolean; activationLock?: boolean } = {};
  const os = versionOrNull(q["OSVersion"]);
  if (os) out.osVersion = os;
  const model = shortString(q["ProductName"]);
  if (model) out.model = model;
  if (typeof q["IsSupervised"] === "boolean") out.supervised = q["IsSupervised"];
  if (typeof q["IsActivationLockEnabled"] === "boolean") out.activationLock = q["IsActivationLockEnabled"];
  return out;
}

export function passcodePresentOf(body: ParsedPlistDict): boolean | null {
  const s = body["SecurityInfo"];
  if (!isDict(s)) return null;
  return typeof s["PasscodePresent"] === "boolean" ? s["PasscodePresent"] : null;
}

/** A short, human-readable reason from a phone's error chain, for the audit log. */
export function errorSummary(body: ParsedPlistDict): string {
  const chain = body["ErrorChain"];
  if (!Array.isArray(chain)) return "The phone didn't accept it.";
  const parts = chain.flatMap((e) => {
    if (!isDict(e)) return [];
    const code = e["ErrorCode"] instanceof PlistInteger ? e["ErrorCode"].value : null;
    const text = shortString(e["USEnglishDescription"] ?? e["LocalizedDescription"]);
    return [[code, text].filter((x) => x !== null).join(" ")];
  });
  return parts.join("; ").slice(0, 500) || "The phone didn't accept it.";
}

function versionOrNull(v: unknown): string | null {
  return typeof v === "string" && /^\d{1,3}(\.\d{1,3}){0,2}$/.test(v) ? v : null;
}

function shortString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= 200 ? v : null;
}
