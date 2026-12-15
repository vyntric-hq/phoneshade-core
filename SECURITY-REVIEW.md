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

## Phase 2 — management server (2026-12-07)

Reviewer: an independent agent read `packages/server`, the migrations, the profile-engine command, enrollment and plist code, `deploy/`, and DECISIONS §18–29. It ran nothing. NanoMDM behaviours it could not confirm are noted.

Carried over: **#13 is closed.** Every command is re-parsed from its XML by a strict plist reader before it reaches NanoMDM. An InstallProfile payload is decoded and checked again, so a command can't carry anything the object-level check would refuse.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 17 | High | A valid identity from one setup could sign check-ins naming another phone's UDID. NanoMDM would associate it, and our webhook would mark the real owner's setup removed and hand the phone to the newcomer. | **Fixed.** The `/mdm` proxy reads the UDID from the signed body and forwards only if it is the UDID bound to that setup, or bound to no one yet. The webhook never removes another setup; it refuses and records `setup.phoneAlreadyManaged`. Tests cover both layers. |
| 18 | High | Housekeeping deleted unfinished setups by creation date, so "Set up again" on an old record was deleted within the hour, orphaning the phone in NanoMDM. | **Fixed.** Purge keys on `link_issued_at`, which every new link resets, and forgets NanoMDM's record of any half-enrolled phone. Test added. |
| 19 | Medium | A lost webhook left a profile "applying" forever. | **Fixed.** A ProfileList reply settles every record still waiting from before it was asked for. Test added. |
| 20 | Medium | Commands went to NanoMDM inside the database transaction, so a later failure left commands on the phone with no record, and HTTP calls held row locks. | **Fixed.** Outbox: commands are recorded in the transaction and sent after commit, in order, one replica per phone (advisory lock). The worker retries unsent rows. Command bytes are deleted once sent. Test added. |
| 21 | Medium | The setup link could be downloaded any number of times in its 24 hours, and a removed setup could be revived by an old identity. | **Fixed.** One download per link; only setups that are active, or waiting with a link issued in the last 7 days, are accepted. Key generation moved off the event loop. Test added. |
| 22 | Medium | Rate-limit addresses: IPv6 clients could rotate within their /64. | **Fixed.** IPv6 bucketed per /64; anything unparseable shares one "unknown" bucket. The API is served from Railway's edge directly (no Cloudflare proxy), so the last forwarded-for hop is the client. Revisit if a proxy is ever put in front. |
| 23 | Medium | Random bearer tokens each created a rate-limit row. | **Fixed.** Device routes are limited per address before the token is looked at. |
| 24 | Medium | Body limits were checked after buffering, and `/mdm` had no rate limit. | **Fixed.** Streaming body limits on every route; `/mdm` limited per address. |
| 25 | Medium | The restriction check was a deny list, and `Payload*` keys inside a payload (e.g. `PayloadRemovalDisallowed`) were not refused. | **Fixed.** New hand-written `ALLOWED_RESTRICTION_KEYS`; the catalog build, profile engine and server refuse any key not on it. Envelope-looking keys inside a payload are refused. Tests added. |
| 26 | Medium | Retention: deleting a half-set-up phone left NanoMDM's record; removed setups and activity were kept forever. | **Fixed.** NanoMDM's record is always forgotten with ours. Removed setups are deleted after 30 days, activity after a year. |
| 27 | Low | TokenUpdate bound a UDID without the duplicate check. | **Fixed.** One bind path for both check-in types. |
| 28 | Low | Bluetooth stayed off after removal; repeated requests re-sent the command. | **Fixed.** Bluetooth is switched back on before removal; unchanged requests send nothing. |
| 29 | Low | Character references outside XML's allowed set (`&#0;`, `&#x110000;`) threw a non-parse error or reached Postgres. | **Fixed.** Refused as parse errors. Tests added. |

| 30 | Low | Review gate: a refused RemoveProfile is shown as removed until the next drift check (at most 6 hours) puts it back. | Accepted; the drift check corrects it. |
| 31 | Low | Review gate: an unanswered status request held back new ones for a day. | **Fixed.** One hour. |
| 32 | Low | Review gate: two installs of the same profile in flight at once can leave the record on the older one until the next profile list. | Accepted for now; the profile-list repair (#19) settles it. Revisit with per-profile sequencing in Phase 3. |
| 33 | Medium | Device test: the one-download link broke setup under iOS 26's Stolen Device Protection. iOS discards the download when it starts the security delay, so the person needs a second download after the wait, and got "This link has been used." | **Changed.** The link now downloads up to 10 times within its 24 hours, until the phone finishes setup. Risk accepted: anyone holding the link in that window can download a profile, as before with the first download. Bounds: the link is only ever shown to the phone's own app and Safari, each download is rate limited per address, the first phone to check in is bound and every other identity for that setup is refused (`mayCheckIn`, test "a second phone using the same setup link is refused"), and a finished setup's link never downloads again. The worst case is another phone claiming a setup, which its owner sees (setup never finishes) and fixes with a new link. Follow-up for Phase 3: accept check-ins only from the newest identity issued for a setup until it binds. |
| 34 | High | Device test: identity certificates wrote the enrollment ID as a PrintableString, which can't hold "_". NanoMDM (Go x509) refused every phone whose ID had one ("invalid PrintableString", status 400 at install). forge-based tests were lenient. | **Fixed.** The common name is a UTF8String. Test checks every PrintableString name is valid; checked against Go's x509 parser and chain verification. |
| 35 | Medium | Phase 3 review: the service key reaches every phone by ID (level, Shades Up, plan, removal). A leaked key could lift or remove protection for everyone. | Accepted with limits. It can't do more than the app can: the same use cases, command allow list and audit log apply, and nothing it sends can read a phone or redirect traffic. The key lives only in the two services' environments, is compared in constant time, the door is rate limited per address and stays shut when no key is set. Rotation: set a new value on both services. |
| 36 | Low | Phase 3 review: link codes. An attacker who steals one could attach someone's phone to their own account. | Codes are 32 random bytes, stored hashed, work once and expire in five minutes; only the phone's own token can mint one, and the app passes it straight to the sign-in sheet. |
| 37 | Medium | Phase 3 review: trial abuse by removing Phone Shade and setting up again, or by blocking the website backend. | **Fixed by design.** Core itself keeps one trial per phone, keyed by a one-way hash of the hardware ID that outlives removal; a second setup continues the first trial or starts as ended. Tested. |
| 38 | Low | Phase 3 review: own switches and own lookup service. Could a crafted key or address put something unsafe on a phone? | Keys must be catalog items marked customizable (anything else is a 400), lists are capped, stored keys that a later catalog drops are ignored instead of failing the phone, and lookup services are limited to the two allow-listed hosts with a strict ID pattern (existing safety check, run again at send time). |

Open items for Phase 3: confirm on the 16 Pro that NanoMDM never redelivers a webhook (the ProfileList repair covers it either way), and verify every checklist Settings path on the device.

## Phase 6 and the December additions: Mac helper, level updates, saved setups, signed block lists (2026-12-10)

Reviewer: an independent agent, told to attack, read `helper/` (Go core, Mac shell, build and release scripts) and everything added in `df5e138`: level updates and saved setups on the server, the block-list publish and fetch routes, the signing scripts and workflow, and the phone-side updater. It ran nothing and touched no phone. No critical or high findings.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 39 | Medium | The block-list signing key was a repository secret: a workflow pushed on any branch could read it, and it shared a job with `pnpm install` and tag-pinned actions. | **Fixed.** The key lives in the `lists-signing` environment, which only `main` may use. The workflow is two jobs: `build` (third-party code, no secrets) and `sign` (this repository's script on plain Node, no install). Actions are pinned by commit. A second, rotation key in the app is not done (see 53). |
| 40 | Medium | Lists from other people's repositories were signed unattended; a takeover upstream could block `icloud.com` or a bank on every phone. | **Fixed.** `scripts/guard.ts` stops the build before anything is written or signed if a list would block a domain in `sources/never-block.txt` (or one above it), or if a list grew past 1.5× or shrank below half of the committed one. Tests added. Upstream commits are not pinned: the lists are meant to move daily. |
| 41 | Medium | A fresh install accepted any old signed manifest; a far-future date would pin a set; an old download hid newer shipped lists after an app update. | **Fixed.** Nothing older than the shipped lists (`lists-manifest.json` `builtAt`) is installed or used; a manifest dated more than a day ahead is refused. Tests added. No signed expiry: a server that withholds updates leaves a phone on lists at least as new as the ones it shipped with. Staging and production share the key until Phase 7 gives production its own publish step. |
| 42 | Medium | With the Mac's clock behind, an old iCloud backup counted as fresh, and the erase could go ahead on it. | **Fixed.** A backup dated more than five minutes ahead of the Mac's clock is never fresh. Test added. |
| 43 | Medium | The shipped Mac app obeyed `PHONESHADE_SETUP_CLI` and friends; any program running as the same person could point it at another binary, which is then handed the backup password. | **Fixed.** A build signed for customers is marked `PSCustomerBuild` by `release.sh` and ignores every override. go-ios still reads `USBMUXD_SOCKET_ADDRESS`; accepted, since whoever can set it already runs as the person. |
| 44 | Low | Applying a saved setup agreed to everything the level had gained since. | **Fixed.** Staying on the same level agrees to nothing new. Moving to another level is choosing it as it stands, as with any level change. Test added. |
| 45 | Low | A setting that left a level and came back applied without being asked about. | **Fixed.** Agreed keys are pruned to the level whenever the phone is looked at. Test added. Agreement is still by key, not by payload: a changed payload under the same key applies. Accepted; the catalog's change review is the control. |
| 46 | Low | The public list routes shared one bucket of 60 an hour per address. | **Fixed.** Manifest 120 an hour, files 600 an hour, separate buckets. Files are still read from Postgres per request; a CDN is a launch-phase choice. |
| 47 | Low | Upload checked four magic bytes; any uploaded hash was served publicly with a year-long cache. | **Fixed.** The header must agree with the length, and only files of the manifest in force are served. Tests added. |
| 48 | Low | Saved progress from another version silently restarted the flow, forgetting a recorded erase. | **Fixed.** The flow stops instead. Test added. |
| 49 | Low | The backup password is in `idevicebackup2`'s environment; `MkdirAll(0o700)` doesn't tighten folders that already exist; copies stay until removed by hand. | **Open.** The tool takes its password no other way. Tightening existing folders and offering removal at the end are next for the helper. |
| 50 | Low | `release.sh` signs whatever `idevicebackup2` and libraries Homebrew holds, unpinned. | **Open.** Release builds are made by the owner on one Mac. Building the libraries from source (which also lifts the macOS 26 floor) is the fix, before the first public release. |
| 51 | Info | The phone checked a download's size only after reading it all. | **Fixed** in the app: the fetch stops at 16 MB as the bytes arrive. |
| 52 | Info | "Ours" means supervised by an organisation named "Phone Shade". | Noted. |
| 53 | Low | One signing key is compiled into the app with no rotation path. | **Open.** Add a second accepted key before launch. |

### Checked, holding

Erase guards (serial matched before every action, erase needs the saved ID in the same run after a re-checked copy), crash resume, the local copy's checks, the discarded supervision key, tenancy and Pro gating of saved setups, Ed25519 over the exact manifest text on both sides, no path traversal through list or folder names, atomic install on the phone, and no `pull_request` trigger on the signing workflow.

## Outside review of the Mac helper with the README's own prompt (2026-12-15)

The owner ran the "Check it yourself" prompt from the README through an AI assistant and brought the answer back. What it found, and what was done:

| # | Severity | Finding | Outcome |
|---|---|---|---|
| 54 | Medium | The temporary Configurator settings file (`com.apple.configurator.usbrestrictedmode`, which lets accessories connect while the phone is locked) was removed only straight after supervising. A run killed between the two, or a removal that failed, left it on: the next run found the phone supervised and skipped the step. | **Fixed.** `RemoveSetupProfile` is its own call on the device port, succeeds when the file is absent, and the flow makes it every time it finds the phone supervised by Phone Shade (in the supervise step and for a phone found already set up). A failure pauses the flow and the next run tries again. Three tests added. Not yet run against a real phone, like the rest of the helper. |
| 55 | Low | go-ios writes the time zone `Europe/Berlin` to the freshly erased phone. | **Fixed.** The helper sets this Mac's zone straight after. Test added for reading the zone. |
| 56 | Low | go-ios gives Apple's activation server five seconds. | **Open, documented.** A slow connection shows "try again", which is safe. Changing it means carrying a patch to go-ios. |
| 57 | Info | go-ios's `SkipSetup` marker file may hide more setup screens than the list asks for. | **Open.** Already listed in the helper's README as unverified until a real phone run. |
| 58 | Info | A development build finds `idevicebackup2` on `PATH`. | Noted in the README. A release runs only the copy inside the app. |

The review also read as true: no network calls but Apple's activation, nothing left running, no reading of backup contents, the supervision key discarded. Its statement that no signed release exists was out of date, as was the README it drew on: releases since 0.1.1 are signed with a Developer ID, notarised and stapled by the release workflow. The README now says so.
