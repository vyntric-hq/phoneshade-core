# Decisions

Short records of choices that aren't obvious from the code. Newest last. Each says what was decided, why, and what it costs.

## 1. Two repositories, one direction of dependency (Phase 1)

`phoneshade-core` (public, AGPL) holds the catalog, profile engine, management server, Mac helper, and filtering extension. `phoneshade-app` (private) holds the iPhone app, website, portal, admin, and billing. The app repo depends on core, never the reverse. Anything that decides what happens to a phone lives in core so it can be inspected.

Each repo is a pnpm workspace with packages under `packages/`. The app repo will consume `@phoneshade/catalog` and `@phoneshade/profile-engine` as git dependencies pinned to a core commit (decided in Phase 2, when the server first needs them). The iOS app reads the built `catalog.json`, copied in at build time.

## 2. The catalog is YAML, validated into JSON

Content is written as YAML per area (readable diffs, comments for reviewers) and compiled into one `catalog.json` that every consumer reads. The build fails on any rule violation, so an invalid catalog can't ship. The content hash in the JSON identifies the catalog version without a clock.

## 3. Apple's schema is the authority for keys, types, and supervision

`needsSupervision`, value types, and minimum iOS versions come from Apple's published schema at a pinned commit, not from hand-written fields. Hand-written values drift; this can't.

## 4. Entry count: 203, not "several hundred"

The brief expects several hundred entries. The honest count of distinct, useful settings is 203 across 20 areas: 72 enforced by profile, 9 by the filter, 122 as guided steps. A further 104 Apple keys are excluded on purpose, each with a written reason (62 of them hard-forbidden). Padding the list with per-app duplicates or content-rating settings would make it longer without making anyone safer. If more are wanted, the obvious next candidates are per-app checklist items generated from the phone's installed apps (Phase 4).

## 5. Target iOS 26 and 27

Minimum versions are checked per setting; a setting newer than the phone is reported as skipped (`needs_newer_ios`), never silently dropped. Settings paths are written for iOS 26/27 and **must be verified on the iPhone 16 Pro in Phase 2** before the checklist ships; Apple moves things between releases.

## 6. Deprecated restriction keys are still used

About 40 restriction keys (22 of them used here) were deprecated in iOS 26.4 in favor of declarative management configurations. They still work on 26 and 27 and are the only option for 26.0–26.3. The engine records `deprecated` per entry so the server can move each one to declarative management later without changing the catalog's meaning.

## 7. Basic never surprises; Enhanced is recommended; Maximum may need supervision

Enforced by the validator: Basic items must have no visible effect, Enhanced items at most a small one, and presets nest. Some Enhanced and Maximum items need supervision and are skipped (and shown as such) on a phone enrolled without it.

## 8. Things never in any preset

- **Siri while locked** (`allowAssistantWhileLocked`): available as a custom toggle only, because some people call for help through Siri on a locked phone.
- **Silence Unknown Callers** and **Erase after ten wrong passcodes**: custom only; both can cost someone an important call or their data.
- **Advanced Data Protection** is in Maximum, not Enhanced: losing both the recovery contact and recovery key means losing the data, and Enhanced should never carry that risk.
- **Lockdown Mode** is custom-only for now. It blocks installing configuration files and enrolling, so someone who removes Phone Shade couldn't set it up again without turning Lockdown Mode off first. To be verified on the 16 Pro in Phase 2, then reconsidered for Maximum with a clear warning.
- **Moving to a new iPhone**: blocking eSIM transfers and new-device setup is custom-only, because together they would block moving your number and phone on upgrade day.
- **The passcode** is a guided step, not a passcode policy: a policy would lock the passcode page, which the user needs.

## 9. Forbidden keys are hard-coded, twice

`FORBIDDEN_RESTRICTION_KEYS` in `packages/catalog/src/rules.ts` lists every restriction that would lock a Settings page, block Phone, Messages, emergency features or the Phone Shade app, delay iOS updates, break the user's own VPN, or weaken a protection. The catalog build rejects them and the profile engine rejects them again when compiling, so a tampered `catalog.json` can't get one onto a phone. A list of banned keys alone isn't enough, so the engine also refuses any value that isn't a plain true/false, except numeric keys listed with their exact allowed values in `ALLOWED_NUMERIC_RESTRICTIONS` (today only Safari's cookie setting). That closes off content-rating keys that could hide apps. `assertProfileSafe` adds a hard-coded payload-type allow list (restrictions and encrypted DNS only) and limits encrypted DNS to NextDNS and Control D over HTTPS; the management server will check the XML it sends against the same rules in Phase 2.

## 10. Camera quick control: supervised phones only

Apple's schema says `allowCamera` does **not** need supervision on iOS. The brief limits the Camera control to supervised phones, and the engine enforces that (`needs_supervision`). Raised for review: we could offer it on every phone. Keeping the brief's rule until you decide. There is no Microphone control because iOS has no restriction that blocks the microphone system-wide.

`allowedCameraRestrictionBundleIDs` (exempting apps from the camera block) is forbidden, so "Camera is off" means off.

## 11. Encrypted DNS integrations are a separate profile

NextDNS and Control D (Pro) are sent as their own profile, `app.phoneshade.dns`, so they can be added or removed without resending the privacy settings. Input is limited to the provider's ID or its own HTTPS link; no arbitrary server address can be set. `ProhibitDisablement` is never sent, so the user can always switch it off in Settings.

## 12. Deterministic profiles

Profile UUIDs are UUIDv5 values derived from the enrollment ID, the identifier, and a hash of the settings. Every replica produces the same bytes for the same plan, resends are idempotent, and the content hash doubles as the drift-check value. The enrollment ID never appears in the profile itself.

## 13. Hand-written property list writer

Profiles hold only strings, booleans, integers, reals, arrays, and dictionaries. A 60-line writer with explicit escaping and integer/real types is easier to audit than a general-purpose library, and it refuses characters XML can't carry. Its output is checked with Apple's `plutil` in tests on macOS.

## 14. TypeScript 6 for now

TypeScript 7 is out, but typescript-eslint doesn't support it yet. Pinned to TypeScript 6 until it does.

## 15. Items that can't be fully undone are flagged

`irreversible: true` marks items whose effect outlasts the undo (messages deleted after a year, erase after failed passcodes, installing an iOS update). The app must ask for confirmation before applying them. None of these are in Basic except updating iOS, which only ever helps.

## 16. Open question: how filtering is enforced (raise at the Phase 1 checkpoint)

The brief asks for a DNS proxy extension, never a VPN, and for the server to refuse proxy payloads. On iOS a DNS proxy provider needs a `com.apple.dnsProxy.managed` payload and a supervised phone, so with the current allow list it can't run on most phones. Options for Phase 2:

1. Allow the DNS proxy payload as a second hard-coded exception (supervised phones only), and use encrypted DNS to Quad9 via `NEDNSSettingsManager` on unsupervised phones, with blocking done by a Phone Shade-run resolver. That last part conflicts with "Phone Shade's servers never see lookups".
2. Encrypted DNS settings set by the app on every phone, pointing at a filtering resolver (Quad9 blocks malicious sites itself), and skip ad/tracker blocking on unsupervised phones.

Until decided, filter items stay in the catalog and the plan, and `filter.noBypass` only claims to block well-known outside lookup services. When a Pro user's own NextDNS or Control D service is installed, Phone Shade's filtering steps aside and its items are reported as skipped (`own_dns_service`), never claimed.
