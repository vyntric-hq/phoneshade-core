import { type CompiledProfile, wrapPayload } from "./envelope.js";
import type { Plan } from "./plan.js";

/**
 * Turns on Phone Shade's own filtering extension, which blocks on the phone and sends
 * remaining lookups to Quad9 over an encrypted connection. Works on every phone enrolled
 * with Phone Shade, supervised or not (iOS 15+). Phone Shade only uses device enrollment
 * (profile-based, no wipe), never Apple's User Enrollment for managed work accounts,
 * which would additionally need a DNSProxyUUID and per-app attributes. The payload names only Phone Shade's
 * own app and extension, so it can never route lookups through anyone else's code.
 */
export const FILTER_IDENTIFIER = "app.phoneshade.filter";
export const PHONESHADE_APP_BUNDLE_ID = "app.phoneshade.ios";
export const PHONESHADE_FILTER_BUNDLE_ID = "app.phoneshade.ios.filter";
export const FILTER_RESOLVER = "https://dns.quad9.net/dns-query";

/** Blocking features the extension understands. Anything else is a catalog error. */
export const FILTER_FEATURES: ReadonlySet<string> = new Set([
  "trackers",
  "encrypted-resolver",
  "malicious",
  "cryptomining",
  "ads",
  "telemetry",
  "resolver-bypass",
  "social-trackers",
  "newly-registered",
]);

export function compileFilterProfile(plan: Plan, opts: { enrollmentId: string }): CompiledProfile | null {
  if (plan.filter.length === 0) return null;
  const features = [...new Set(plan.filter.map((f) => f.enforcement.feature))].sort();
  for (const f of features) if (!FILTER_FEATURES.has(f)) throw new RangeError(`unknown filter feature ${f}`);
  return wrapPayload({
    enrollmentId: opts.enrollmentId,
    identifier: FILTER_IDENTIFIER,
    displayName: "Phone Shade blocking",
    description: "Blocks trackers and harmful sites on your phone. Turn it off any time in the Phone Shade app.",
    payload: {
      type: "com.apple.dnsProxy.managed",
      displayName: "Phone Shade blocking",
      settings: {
        AppBundleIdentifier: PHONESHADE_APP_BUNDLE_ID,
        ProviderBundleIdentifier: PHONESHADE_FILTER_BUNDLE_ID,
        ProviderConfiguration: { Features: features, Resolver: FILTER_RESOLVER },
      },
    },
  });
}
