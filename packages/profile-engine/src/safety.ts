import { ALLOWED_NUMERIC_RESTRICTIONS, ALLOWED_RESTRICTION_KEYS, FORBIDDEN_RESTRICTION_KEYS } from "@phoneshade/catalog";
import { FILTER_FEATURES, FILTER_RESOLVER, PHONESHADE_APP_BUNDLE_ID, PHONESHADE_FILTER_BUNDLE_ID } from "./filter.js";
import { PlistInteger, PlistReal } from "./plist.js";

/**
 * The only payload types Phone Shade ever sends. Hard-coded on purpose: certificates,
 * trust settings, proxies, VPNs, and content filters can never reach a phone, whatever
 * the catalog or a caller says. The management server checks this again before sending.
 */
export const ALLOWED_PAYLOAD_TYPES: ReadonlySet<string> = new Set([
  "com.apple.applicationaccess",
  "com.apple.dnsSettings.managed",
  // Only ever Phone Shade's own filtering extension; see checkDnsProxy.
  "com.apple.dnsProxy.managed",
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
const PROFILE_KEYS = new Set([
  "PayloadContent",
  "PayloadDisplayName",
  "PayloadDescription",
  "PayloadIdentifier",
  "PayloadOrganization",
  "PayloadRemovalDisallowed",
  "PayloadType",
  "PayloadUUID",
  "PayloadVersion",
]);
const DNS_KEYS = new Set(["DNSSettings"]);
const REQUIRED_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  ["com.apple.dnsSettings.managed", ["DNSSettings"]],
  ["com.apple.dnsProxy.managed", ["AppBundleIdentifier", "ProviderBundleIdentifier", "ProviderConfiguration"]],
]);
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
  for (const key of Object.keys(profile)) {
    // Closes off timed removal, consent text and anything else outside the envelope.
    if (!PROFILE_KEYS.has(key)) throw new UnsafeProfileError(`profile key ${key} is not allowed`);
  }
  const content = profile["PayloadContent"];
  if (!Array.isArray(content) || content.length === 0) throw new UnsafeProfileError("profile has no payloads");
  for (const payload of content as Record<string, unknown>[]) {
    const type = String(payload["PayloadType"]);
    if (!ALLOWED_PAYLOAD_TYPES.has(type)) throw new UnsafeProfileError(`payload type ${type} is not allowed`);
    for (const required of REQUIRED_KEYS.get(type) ?? []) {
      if (!(required in payload)) throw new UnsafeProfileError(`${type} payload is missing ${required}`);
    }
    for (const key of Object.keys(payload)) {
      if (ENVELOPE_KEYS.has(key)) continue;
      // Nothing else inside a payload may look like an envelope key (e.g. PayloadRemovalDisallowed).
      if (key.startsWith("Payload")) throw new UnsafeProfileError(`payload key ${key} is not allowed`);
      if (type === "com.apple.applicationaccess") checkRestriction(key, payload[key]);
      if (type === "com.apple.dnsSettings.managed" && !DNS_KEYS.has(key)) {
        // Notably ProhibitDisablement and OnDemandRules: the user can always switch DNS off.
        throw new UnsafeProfileError(`DNS key ${key} is not allowed`);
      }
      if (type === "com.apple.dnsSettings.managed") checkDnsSettings(payload[key]);
      if (type === "com.apple.dnsProxy.managed") checkDnsProxy(key, payload[key]);
    }
  }
}

function checkRestriction(key: string, value: unknown): void {
  if (FORBIDDEN_RESTRICTION_KEYS.has(key)) throw new UnsafeProfileError(`restriction ${key} is forbidden`);
  if (!ALLOWED_RESTRICTION_KEYS.has(key)) throw new UnsafeProfileError(`restriction ${key} is not on Phone Shade's allow list`);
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

function checkDnsProxy(key: string, value: unknown): void {
  const ok =
    (key === "AppBundleIdentifier" && value === PHONESHADE_APP_BUNDLE_ID) ||
    (key === "ProviderBundleIdentifier" && value === PHONESHADE_FILTER_BUNDLE_ID) ||
    (key === "ProviderConfiguration" && isFilterConfig(value));
  if (!ok) throw new UnsafeProfileError(`DNS proxy ${key} must point at Phone Shade's own extension`);
}

function isFilterConfig(value: unknown): boolean {
  const v = (value ?? {}) as Record<string, unknown>;
  const features = v["Features"];
  return (
    Object.keys(v).sort().join(",") === "Features,Resolver" &&
    v["Resolver"] === FILTER_RESOLVER &&
    Array.isArray(features) &&
    features.every((f) => typeof f === "string" && FILTER_FEATURES.has(f))
  );
}
