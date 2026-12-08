# Security review log

An adversarial review runs at the end of every phase. Each finding has a severity (critical, high, medium, low, info) and a status. Critical and high findings are fixed before the phase closes.

## Phase 1: catalog and profile engine (2026-12-07)

Scope: `packages/catalog` (schema, rules, validator, all YAML content, Apple schema snapshot) and `packages/profile-engine` (plan resolution, plist writer, UUIDs, envelope, safety checks, DNS integration). Reviewed by an independent reviewer instructed to break it, with probe scripts. Catalog hash after fixes: `fa6b2e14fd7f`.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | High | The engine relied only on the banned-key list. A tampered catalog could still send `ratingApps=0` (hides every App Store app, including Phone Shade), `allowInAppPurchases=false`, or `allowSafari=false`. | **Fixed.** All four keys are now forbidden. The engine accepts only true/false values, except numeric keys listed with exact values in `ALLOWED_NUMERIC_RESTRICTIONS`. Regression tests added. |
| 2 | Medium | `readBuiltCatalog` trusted JSON. A value of `"false"` (a string) was coerced by `Boolean()` into `<true/>`, the opposite restriction. | **Fixed.** No coercion: value and declared type must match exactly or compiling fails. `readBuiltCatalog` checks the catalog's shape. Test added. |
| 3 | Low | A catalog key named `PayloadUUID` (or any envelope key) could overwrite the payload's own fields, and the safety check skipped envelope keys. | **Fixed.** Settings are written before envelope keys, and any setting starting with `Payload` is refused. Test added. |
| 4 | Low | Integer 1 and real 1 hashed the same, so a type change would be missed by drift checks and keep the same UUIDs. | **Fixed.** The hash input tags numbers with their type. Test added. |
| 5 | Info | DNS link parsing held up against backslashes, case, full-width characters, path tricks, ports, credentials, and encoded slashes. Unknown provider names threw a `TypeError` rather than the intended error. | **Fixed** (clear error). NextDNS links with a device name are rejected; revisit if users hit it. |
| 6 | Info | Prototype pollution via `__proto__` in YAML is rejected by the strict schema; NaN is rejected. | No action. |
| 7 | Medium | Lockdown Mode (in Maximum) blocks installing configuration files and enrolling, the same lock-out the forbidden `allowUIConfigurationProfileInstallation` key is banned for. | **Fixed.** Moved to custom-only until verified on a device in Phase 2 (DECISIONS §8). Rescue mode must explain it. |
| 8 | Medium | iCloud Photos, Drive, and Keychain copy said data "stays on this phone". Turning sync off removes items held only in iCloud. | **Fixed.** Copy rewritten to say exactly that. These are custom-only. |
| 9 | Medium | The filtering extension has no allowed enforcement path on unsupervised phones (a DNS proxy needs a payload the allow list refuses), and a Pro user's own DNS service would silently override it. | **Fixed.** Apple's schema shows the DNS proxy payload installs on unsupervised phones via MDM (iOS 15+). It is allowed only when it names Phone Shade's own app and extension, Quad9, and known features (DECISIONS §16). Filter items are reported as skipped when the user's own DNS service is on. Tests added. |
| 10 | Low | Some items can't be fully undone (Keep Messages 1 Year, erase after ten tries, iOS updates). | **Fixed.** New `irreversible` flag; the app must confirm before applying. |
| 11 | Low | Maximum blocked eSIM transfer and new-device setup together, which blocks moving to a new iPhone. | **Fixed.** Both moved to custom-only. |
| 12 | Low | Silence Unknown Callers moved into "Screen Unknown Callers" in iOS 26. | **Fixed** path. Every Settings path is still to be checked on the 16 Pro in Phase 2. |
| 13 | Low | `assertProfileSafe` checked only the top-level DNS key, and works on objects while the server will hold XML. | **Partly fixed.** DNS settings must be exactly HTTPS to an allowed host. An XML-level check is a Phase 2 task for the management server. |
| 14 | Info | Basic contained two items a minority would notice: trusting workplace apps, and FaceTime remote control. | **Fixed.** Both moved to Enhanced with impact "low". |

Open items carried into Phase 2: #13 (XML-level allow-list check in the server), and device verification of Settings paths and Lockdown Mode behavior.

### Phase 1 follow-up (2026-12-07)

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 15 | Info | The Camera control now works on unsupervised phones and on Starter. `allowCamera` is a plain restriction and removing Phone Shade lifts it; `allowedCameraRestrictionBundleIDs` stays forbidden, so no app is exempt. | Accepted. |
| 16 | Medium | Adding `com.apple.dnsProxy.managed` widens the allow list. A loose check would let any app's extension see every lookup. | **Mitigated.** Only Phone Shade's exact bundle IDs, Quad9 as resolver, and known feature names are accepted; any other key is refused. Tests cover a foreign app, a foreign resolver, and an extra key. |
