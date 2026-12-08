import { ALLOWED_NUMERIC_RESTRICTIONS, FORBIDDEN_RESTRICTION_KEYS } from "@phoneshade/catalog";
import { PlistInteger, PlistReal } from "./plist.js";

/**
 * The only payload types Phone Shade ever sends. Hard-coded on purpose: certificates,
 * trust settings, proxies, VPNs, and content filters can never reach a phone, whatever
 * the catalog or a caller says. The management server checks this again before sending.
 */
export const ALLOWED_PAYLOAD_TYPES: ReadonlySet<string> = new Set([
  "com.apple.applicationaccess",
  "com.apple.dnsSettings.managed",
]);

const ENVELOPE_KEYS = new Set([
  "PayloadType",
  "PayloadVersion",
  "PayloadIdentifier",
  "PayloadUUID",
  "PayloadDisplayName",
  "PayloadDescription",
  "PayloadOrganization",
]);
const DNS_KEYS = new Set(["DNSSettings"]);
/** Encrypted DNS may only point at these services, over HTTPS. */
export const ALLOWED_DNS_HOSTS: ReadonlySet<string> = new Set(["dns.nextdns.io", "dns.controld.com"]);

export class UnsafeProfileError extends Error {
  override name = "UnsafeProfileError";
}

/**
 * Last check before a profile becomes bytes. Throws on anything outside the allow list:
 * an unknown payload type, a forbidden restriction, a DNS payload the user can't switch
 * off, or a profile the user can't remove.
 */
export function assertProfileSafe(profile: Record<string, unknown>): void {
  if (profile["PayloadType"] !== "Configuration") throw new UnsafeProfileError("top level must be a Configuration profile");
  if (profile["PayloadRemovalDisallowed"] !== false) throw new UnsafeProfileError("profile must stay removable");
  const content = profile["PayloadContent"];
  if (!Array.isArray(content) || content.length === 0) throw new UnsafeProfileError("profile has no payloads");
  for (const payload of content as Record<string, unknown>[]) {
    const type = String(payload["PayloadType"]);
    if (!ALLOWED_PAYLOAD_TYPES.has(type)) throw new UnsafeProfileError(`payload type ${type} is not allowed`);
    for (const key of Object.keys(payload)) {
      if (ENVELOPE_KEYS.has(key)) continue;
      if (type === "com.apple.applicationaccess") checkRestriction(key, payload[key]);
      if (type === "com.apple.dnsSettings.managed" && !DNS_KEYS.has(key)) {
        // Notably ProhibitDisablement and OnDemandRules: the user can always switch DNS off.
        throw new UnsafeProfileError(`DNS key ${key} is not allowed`);
      }
      if (type === "com.apple.dnsSettings.managed") checkDnsSettings(payload[key]);
    }
  }
}

function checkRestriction(key: string, value: unknown): void {
  if (FORBIDDEN_RESTRICTION_KEYS.has(key)) throw new UnsafeProfileError(`restriction ${key} is forbidden`);
  if (typeof value === "boolean") return;
  const allowed = ALLOWED_NUMERIC_RESTRICTIONS.get(key);
  if ((value instanceof PlistInteger || value instanceof PlistReal) && allowed?.includes(value.value)) return;
  throw new UnsafeProfileError(`restriction ${key} has a value Phone Shade doesn't send`);
}

function checkDnsSettings(settings: unknown): void {
  const s = (settings ?? {}) as Record<string, unknown>;
  const keys = Object.keys(s).sort().join(",");
  if (keys !== "DNSProtocol,ServerURL" || s["DNSProtocol"] !== "HTTPS" || typeof s["ServerURL"] !== "string") {
    throw new UnsafeProfileError("DNS settings must be exactly an HTTPS server address");
  }
  const url = new URL(s["ServerURL"]);
  if (url.protocol !== "https:" || !ALLOWED_DNS_HOSTS.has(url.hostname) || url.port || url.username || url.password) {
    throw new UnsafeProfileError(`DNS server ${url.hostname} is not allowed`);
  }
}
