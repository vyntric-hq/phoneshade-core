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

## 10. Camera quick control: every phone, every plan

Apple doesn't require supervision for `allowCamera` on iOS, so the Camera control works on every enrolled phone and is included in Starter as well as Pro. There is no Microphone control because iOS has no restriction that blocks the microphone system-wide.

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

## 16. Filtering: Phone Shade's own DNS proxy extension, on every phone

Apple's schema (pinned commit) shows `com.apple.dnsProxy.managed` installs on unsupervised phones through MDM since iOS 15. That holds for device enrollment, the only kind Phone Shade uses (profile-based, no wipe, plus optional supervision). Apple's User Enrollment for managed work accounts is never used; it would need a `DNSProxyUUID` and per-app routing. So filtering is a DNS proxy extension inside the Phone Shade app (bundle `app.phoneshade.ios`, extension `app.phoneshade.ios.filter`), switched on by a third profile, `app.phoneshade.filter`. It blocks on the phone and forwards everything else to Quad9 over DNS-over-HTTPS, so Phone Shade's servers never see lookups. Never a VPN, so the user's own VPN keeps working.

The payload allow list gains exactly this one type, and `assertProfileSafe` only accepts it when it names Phone Shade's own app and extension, Quad9 as resolver, and known features. No other DNS proxy, proxy, VPN, certificate, or content-filter payload can be sent.

Apple marks the payload deprecated in iOS 27 in favor of declarative management; it still works on 26 and 27, and moving to the declarative form is planned with the other deprecated keys (§6).

When a Pro user's own NextDNS or Control D service is installed, Phone Shade's filtering steps aside and its items are reported as skipped (`own_dns_service`), never claimed. `filter.noBypass` blocks well-known outside lookup services by name; it doesn't claim more.

## 17. Settings paths are checked on the test iPhone during testing

Every checklist item shows its Settings path in the app. The first phone test includes walking a sample of them; anything that doesn't match is fixed before the next test.

## 18. One public door: the Phone Shade API in front of NanoMDM (Phase 2)

NanoMDM runs only on Railway's private network. The Phone Shade API (`packages/server`) is the only public service. It serves the app's API and the enrollment profile download. It proxies `/mdm` to NanoMDM, and it is the only caller of NanoMDM's command API. Every command is built by `buildCommand` in `@phoneshade/profile-engine` and then re-read from its own XML by `assertCommandSafe`, once when built and again just before it is queued. That second read closes SECURITY-REVIEW #13: the rules are checked against the bytes that leave the server, including the profile inside `InstallProfile`.

The allowed requests are InstallProfile, RemoveProfile (Phone Shade's own profiles and the enrollment only), ProfileList (managed only), DeviceInformation (OS version, model, supervision and Activation Lock; never serial number, phone number or device name), SecurityInfo, and Settings (Bluetooth on or off only). Everything else is refused, including erase, lock, clearing the passcode, installing apps, OS updates and Lost Mode.

## 19. The phone enforces it too: AccessRights

The enrollment profile asks iOS for only five rights: inspect profiles, install and remove profiles, device information, security information, and settings. It never asks for erase, lock or passcode removal, app management, the installed-apps list, network information or provisioning profiles. iOS itself then refuses those commands, whatever a server sends. `assertEnrollmentProfileSafe` pins the exact value.

## 20. Device identities

Each setup gets its own key and certificate from Phone Shade's private device CA. The common name is the enrollment ID, and the bundle is a PKCS#12 with 3DES, the encryption iOS reliably imports. The phone signs every request with it (`SignMessage`). NanoMDM verifies the signature against the CA. The API checks that the signing certificate's name matches the `?ps=` enrollment the request claims, so one phone can't report as another. The CA is never installed on a phone; a phone only receives its own identity. The CA key lives in the server's environment and in the private keys folder, never in a repository. Identities last 10 years; renewal is a Phase 7 item.

## 21. What the server keeps about a phone

NanoMDM stores raw check-in messages by design, and they include the serial number, the device name and, on supervised phones, an unlock token. A database trigger (`0002_nanomdm_privacy`) blanks all of those before they are written. What remains is what MDM needs to work: the UDID, the phone's identity certificate and its push token. When Phone Shade is removed, NanoMDM's record of the phone is deleted. Phone replies older than 7 days and Phone Shade's command records older than 30 days are deleted hourly, and setups never finished within a week are forgotten.

## 22. Desired state, reconciled

The API never sends commands directly from a button press. A button changes what the user chose. `reconcileActions` then compares what should be on the phone with what the phone last confirmed, and queues only the difference. Repeating a request sends nothing new. A profile the phone refused is shown as "attention" and is not resent in a loop. The drift check (every 6 hours, or on demand) asks the phone for its profile list, corrects the record, and retries.

Timers (Shades Up ending, drift checks, housekeeping) are rows in `shade.timers`, claimed with `FOR UPDATE SKIP LOCKED`, so each runs once on one of the two replicas. If a replica dies mid-run, the lock is released and the other replica picks the timer up.

## 23. Shades Up

Shades Up removes the settings and filtering profiles, so the camera block lifts too, as the brief says. The server timer reinstalls them at the end. The local fallback works without a connection: the app tells the filtering extension to pass everything through until the same end time, and schedules a notification. "Until I turn it back on" has no timer.

## 24. Location and Bluetooth quick controls

iOS gives no app and no MDM server a way to switch Location Services off. On unsupervised phones it gives no way to switch Bluetooth off either. Decision:
- **Camera:** a real one-tap switch through the server, on every phone (§10).
- **Bluetooth:** a real one-tap switch on supervised phones, through the MDM Settings command. On other phones the tile shows Bluetooth's real state and walks the user to Settings › Bluetooth. Control Center's button only disconnects until tomorrow, so the app doesn't point there.
- **Location:** always shows the real state and walks the user to Settings › Privacy & Security › Location Services.

The tiles never claim to have switched something they didn't. The Mac supervision helper (Phase 6) upgrades Bluetooth to one tap.

## 25. Block lists

Lists are built by `packages/filter-lists` into compact sorted files that the extension memory-maps; the extension's memory limit rules out loading them into sets. Sources and licenses are recorded in `lists-manifest.json` with checksums:
- **Trackers:** HaGeZi Light (GPL-3.0).
- **Ads:** HaGeZi Pro minus Light.
- **App makers' usage reports:** HaGeZi native Apple, TikTok, Amazon and Microsoft lists.
- **Lookup bypass:** HaGeZi DoH.
- **Scams:** HaGeZi Fake.
- **Harmful sites:** HaGeZi TIF mini, plus Quad9's own blocking.
- **Crypto mining:** NoCoin (MIT).
- **Social trackers:** Phone Shade's own list (CC0).

An allow list always wins: Phone Shade, Quad9, and Apple's captive-portal and update hosts.

Maximum's "Brand-new websites are blocked" became "Fake shops and scam sites are blocked". A month of newly registered domains is about 14 million names and changes daily, so it can't be carried on a phone. Pro users who want it can use NextDNS, which offers it.

Lists ship with the app for now. In Phase 4 the extension also downloads signed list updates daily, verified with the same minisign key as the warrant canary.

## 26. Staging hosting

Staging runs at `phoneshade-api-staging.up.railway.app`. Production uses `api.phoneshade.app`, whose DNS is on Cloudflare, and is set up in Phase 7. Staging enrollment profiles are unsigned, so iOS shows them as "Not Verified". Production profiles are signed with a publicly trusted certificate.

## 27. Phase 2 has no accounts yet

Each phone gets a random bearer token at setup; the server stores only its hash. Phase 3 attaches phones to accounts (passkey, magic link), trials and billing, and moves the token behind sign-in.

## 28. Building the app against core

Development builds reference this repo as a local Swift package (`../../phoneshade-core`). Both repos are cloned side by side, so the app always builds against the core being tested. TestFlight and App Store builds (Phase 4) pin a core commit, matched by the catalog content hash.

## 29. Checks the server can confirm

Passcode set (SecurityInfo) and Find My (Activation Lock) are confirmed from the phone. "Latest iOS" is confirmed too: the server reads Apple's release feed (gdmf.apple.com, trusted only through Apple's own root, which is pinned in the code), keeps the list in memory, refreshes it every six hours, and compares it with the version the phone reports. A phone on the newest iOS for its model is never asked to check; one that is behind is told an update is waiting. If the feed has never been read, the item falls back to self-reported.

## 30. Finishing touches, not a checklist

Device testing showed the full manual list (77 items at Enhanced, 114 at Maximum) reads as a chore and hides what Phone Shade does by itself. No management profile can change those settings, supervised or not, so the app stops presenting them as work. Manual entries carry an optional `touch` rank; each preset holds at most 8 (the build fails otherwise). The app shows those one at a time as finishing touches, lists what the server confirms as "already right", and keeps the rest in an optional "Go further" list with no progress count.

## 31. What was stopped, by kind

The filter counts blocked lookups by kind (ads, trackers, reports to app makers, scam sites) per day, for the last eight days, in the app group. Counts only: names are never stored, so Home can show "1,284 things stopped" and the week's total without keeping any browsing history. Per-app counts are possible on iOS but are not collected.

## 32. Plans live in core as a tier and a date, nothing more

Core knows a phone's tier (`trial`, `starter`, `pro`, `ended`) and when it runs out; it knows nothing about accounts, prices or payments. Those live in the private website backend, which sets the tier through a key-protected service API. A new phone starts on a seven-day trial so it works before any account exists, and core ends an expired plan itself (a timer row, like Shades Up), so a backend outage can never leave a lapsed phone managed, or a paid one unmanaged for long. "Ended" has the same effect as Shades Up with no timer: every Phone Shade profile is removed and the management profile stays in place, inert. The trial includes the Pro features, so people see everything before choosing.

One trial per phone is enforced here too, with a one-way hash of the phone's hardware ID kept after removal: setting a phone up again continues its first trial or starts as ended. The website backend adds Apple's DeviceCheck on top.

## 33. Linking a phone to an account without sharing its token

The app asks core for a single-use code (five minutes) and hands that to the website; the website redeems it over the service API and learns the enrollment ID. The phone's bearer token never leaves the app, and the website never sees the phone's hardware ID, only the hash.

## 34. Full setup helper (Phase 6)

The Mac helper lives in `helper/`: a Go command that owns the flow (`helper/core`) and a SwiftUI window that shows it (`helper/mac`). The window runs the command and reads one JSON event per line; a Windows helper replaces the window and keeps the command.

- **go-ios and idevicebackup2, not Apple Configurator.** The brief named Configurator's command line tools. They only exist inside Apple Configurator, which the customer would have to install from the App Store first. go-ios (MIT, a Go library) erases, activates and supervises; libimobiledevice's `idevicebackup2` backs up and restores. Both also run on Windows. Cost: go-ios follows Apple's private protocol by observation, so an iOS update can break it before Configurator would notice. Both sit behind one interface (`setup.Device`); `cfgutil` can be put behind it if needed.
- **iOS 27 or later.** Up to iOS 26 a backup carries the phone's "not supervised" state, and restoring it puts that back; the usual workaround needs a second phone. Apple's deployment guide says iOS 27 backups no longer include it. Older phones are told to update first. Cost: iOS 26 customers cannot use full setup. Still unproven on a real phone: that the restore leaves supervision on. The helper reads the phone afterwards and reports what it finds, never what it hoped.
- **The copy is kept on the Mac by default, in iCloud when the helper can see it.** The helper only erases when it has itself confirmed a way back. A Mac backup it can make and check (finished, this phone, opens with the password). An iCloud backup it can only confirm if the phone lets a computer read its backup date; when it does, iCloud is chosen, because it needs no disk space and no backup password. Cost: the Mac route can take hours and needs room for the whole phone.
- **Mac backups must be password-protected.** An unprotected backup leaves out saved passwords, Health data, Wi-Fi settings and call history. The helper offers to set the password and checks it opens the backup before erasing.
- **Find My must be off before the erase,** read from the phone where possible, otherwise on the person's word. Turning it off proves the person knows their Apple Account password before anything is erased. Stolen Device Protection may make them wait an hour; the helper remembers its place.
- **What the phone is told.** Name "Phone Shade", pairing with computers stays allowed, no management server and nothing unremovable in the phone's setup, setup screens hidden only where harmless. The setup certificate's private key is discarded at once. A settings file go-ios borrows from Configurator, which allows accessories while locked, is removed immediately.
- **Erase needs a flag that names the phone,** given fresh on every run and never saved. Just before the erase a Mac copy is topped up with whatever changed since it was made and checked again; an iCloud backup must be under an hour old. The request is written to disk before it is sent, so a crashed run is resumed by looking at the phone.
- **The result is read after the restart.** A restore takes effect, and could undo the setup, only when the phone restarts, so the helper waits to see the phone go away and come back before it reads the result.
- **Known cost to the customer:** Apple turns Activation Lock off on phones set up this way. Find My still locates the phone but no longer stops someone else erasing and reusing it. The helper says so before starting. Whether the server should turn it back on is undecided.
- **Not done:** signing, notarising, an icon, bundling `idevicebackup2`, CI. Nothing has run against a real iPhone yet; `helper/README.md` lists exactly what is and is not verified.

## 35. The switch shortcut is handed out by iCloud link

The signed shortcut file this server hosts could not be added on a real iPhone: Shortcuts answered `shortcuts://import-shortcut` with "the shortcut URL provided was invalid" (iOS 27.2, 2026-12-08). Other projects report the same for files on ordinary HTTPS hosts and settled on an iCloud share link. So the link the app is given is `SWITCH_SHORTCUT_ICLOUD_URL` when set, and the hosted file otherwise. The tradeoff: the link lives in one person's iCloud account (the owner's company account), and if that shortcut's link is ever stopped, nobody new can add it until the variable is changed; phones that already added it keep working. The hosted signed file stays as the source the link is made from.

## 36. The switch shortcut also opens Settings pages (version 2)

On iOS 27 an app cannot open a page of Settings, but the Shortcuts app can (checked on a phone, 2026-12-09). The shortcut now reads its input as text first, flips a switch when the text is one of the four words, and otherwise opens `prefs:root=` followed by the text. It writes that prefix itself, so whatever it is handed it can only open a page of Settings. Any app can run a named shortcut, so a stranger could make it open a Settings page; that is harmless. The shortcut's contents cannot be run in CI or on a Mac without iCloud, so each version is proven by hand on a phone before its link goes on the server.

Before release this free-text branch must go. A security review (2026-12-09) pointed out that text with more than one line could make Open URLs open a second, arbitrary link after the Settings one. Free text is kept only while the page addresses for iOS 27 are being found on a test phone (the app's test panel types them in). Once they are confirmed, the release version compares the input to a fixed list of page names and opens a fixed address for each, and does nothing for anything else.

## 37. The switch shortcut flips instead of setting (version 3)

Phone testing (2026-12-09) showed the app cannot choose a direction reliably. Wi-Fi's switch can't be read at all (only "connected"), and Bluetooth's needs a permission the tester had refused, so the app kept sending "turn on" to a switch that was already on. Version 3 adds `wifi-toggle` and `bluetooth-toggle`, which the app now always sends; the on/off words stay for callers that do know. The shortcut also ends on "Nothing", so it has no output to hand back, in the hope of one fewer permission question on first run (unconfirmed until a phone adds it fresh). The free-text Settings branch is still in (see 36): Find My's address isn't settled yet.

The signed file can only be made on a Mac signed in to iCloud (Apple signs with that account), so the generator is committed first and the signed copy and its iCloud link follow from the owner's laptop. So the server says which version it hands out (`SWITCH_SHORTCUT_VERSION`, set together with the link or the file; 2 by default), and an app that needs a newer one shows the way in words instead of offering the old shortcut.

## Two weeks after a plan ends, Phone Shade takes itself off the phone

An ended plan already lifted every setting, but the phone stayed enrolled indefinitely: managed by a service its owner no longer uses or pays for. Now a phone whose plan or trial ends gets an `ended-removal` timer for 14 days on (`ENDED_REMOVAL_MS`); when it fires and the plan is still ended, the server sends the same enrollment removal as the app's Remove button. A plan that comes back first cancels it. Two weeks is long enough to resubscribe without repeating setup (and iPhone's security delay), short enough that nobody who has stopped is left managed. Phones already ended when this shipped get two weeks from the migration. Detecting a deleted app is the website backend's job (it holds the notification tokens); this timer is the layer that also covers phones with no account. Asking the phone which apps are installed was considered and not done: it needs the installed-apps access right, which the enrollment deliberately never requests.

## Settings from two outside guides; Significant Locations leaves the levels

Compared the catalog with the IntelTechniques iOS 26 settings guide and the iOS Hardening Guide. Added nineteen manual steps they recommend that we lacked: Enhanced gets wired accessories asking first (a finishing touch), alerts hidden while sharing the screen, and AirDrop off cellular; Basic gets Apple's marketing emails off; Maximum gets the always-on security delay and the Search, Safari, Maps, Photos and Shortcuts switches. StandBy, Background App Refresh and QR scanning are optional only, because people would miss them. Paths come from an iOS 26 guide and need a pass on an iOS 27 phone.

Significant Locations is now in no level. Stolen Device Protection (Enhanced and up) uses it to know familiar places, so turning it off made the phone demand the security delay everywhere or weakened that protection without saying so. It stays as an optional step.

Where we knowingly differ from the guides: automatic updates stay on, Safari's fraud warning stays on, App Privacy Report stays on, and we do not ask for the list of installed apps.

## A level's new settings wait for a yes; saved setups

The brief asks that preset updates are shown for approval by default, with a switch to apply them automatically. Each phone records the level's own settings as its person last agreed to them (`agreed_keys`). When the catalog adds a setting to a level, `resolvePlan` holds it back for phones that haven't agreed and reports it as skipped with `waiting_for_you`; the app lists what is waiting and one tap agrees. Choosing a level or a saved setup counts as agreeing to it as it stands. Phones set to update automatically take additions at their next check and "What happened" says so.

- Only additions are asked about. A setting that leaves a level comes off straight away, and a changed value of an existing setting applies without asking: both are rare, and holding either back would mean keeping old catalog versions on the server.
- Steps done by hand are never held back; they were only ever suggestions.
- A setting the phone can't take (it needs the full setup, or a newer iOS) isn't asked about until it could apply.
- Phones from before this existed start from their level as it stood at the first check after the deploy.

Saved setups (Pro, "saved custom profiles" in the brief) are a level plus the person's own switches under a name, at most eight per phone, kept on the management server beside the switches themselves. Going back to one drops any switch the catalog no longer has.

## Block lists refresh daily, signed by CI and relayed by the server

The brief asks for lists "bundled with the app and refreshed from a Phone Shade endpoint"; the roadmap says signed and daily. A scheduled workflow in this repository builds the lists and signs a manifest; the management server stores both in Postgres (so any replica serves them) and hands them out without a token. The signing key is a workflow secret and a file on the owner's Mac, and is deliberately not on the server: someone who took over the server could withhold updates but not make phones block or allow what they choose.

- The app, not the extension, downloads: the extension runs under a tight memory limit. The app installs a whole set into the shared folder and posts a system notification; the extension maps the new files and carries on.
- Wi-Fi only (unmetered connections). The lists are about 8 MB and most change every day.
- An update can add to the lists but can't remove a list the app shipped with or shrink one below half its shipped size: that is what an upstream accident looks like.
- Each file falls back to the app's own copy if the updated one can't be read.
- Production gets its own publish step (and the same key) in the launch phase.

## Phone Shade Setup is released from GitHub as a disk image

The Mac app is distributed directly, not through the Mac App Store: it runs a bundled command-line tool and talks to a phone over USB, which the App Store sandbox doesn't allow. Pushing a `setup-v<version>` tag builds, signs (Developer ID), notarises and publishes `PhoneShadeSetup-<version>.dmg` as a GitHub release in this public repository; the website's `/mac` page links to it. The signing certificate and notary key are secrets of an environment only those tags can use. A tag without them fails: nothing unsigned is ever published.

The block-list job is one job that builds, checks and signs with this repository's own scripts on plain Node, with nothing installed. An earlier two-job shape signed files handed over by a job that ran third-party packages; rebuilding beside the key, with no packages, removes that hand-over.

## Shades Up hands lookups back to the network

Found on a flight (2026-12-11): the plane's Wi-Fi couldn't be joined, even with Shades Up. A Wi-Fi with a sign-in page answers lookups itself and lets nothing else out until you've signed in, and the filter sent every lookup to the encrypted resolver, Shades Up included (the local pause only stopped the blocking).

- **Shades Up and "Turn off filtering on this phone"** ask the network's own resolver, as if the filter weren't there (`NetworkForwarder`: plain DNS to the addresses in `systemDNSSettings`, TCP when the answer didn't fit). This is the effect of choosing Automatic under DNS in Settings, which an app can't choose for the user: the setting is the managed one and only the server can remove it, and the server can't reach a phone that isn't online yet. Only if the network's resolver can't answer is the encrypted one asked, so the phone isn't left offline.
- **With the shades down** nothing changes: the encrypted resolver or a failed lookup. There is no automatic fallback (owner's decision, 2026-12-11): Phone Shade must never say it is filtering while quietly doing less. On a sign-in Wi-Fi the answer is Shades Up, which the person chose and can see.

## The switch shortcut asks Settings twice for a page (version 5)

Found by the app-driven phone check (iOS 27.2.1, 2026-12-15): started from the app's "Open Settings", Settings sometimes stops on the screen above the page it was sent to (8 of 23 opens: Privacy & Security instead of Lockdown Mode, Siri instead of Siri & Dictation History). The same addresses land every time when the shortcut is run on its own, so the addresses are right; waiting four more seconds never helped; and asking a second time, with Settings left where it stopped, landed 8 times of 8. An app can't ask again itself (it is behind Settings by then), so the shortcut does: it opens the page, waits two seconds, and opens it again. Already on the page, the second ask changes nothing (seen in the keep-open run: the same address twice stays put). The cost is that someone who taps into a row within those two seconds is brought back to the page once. Two seconds is a guess that Settings is up by then; `scripts/check-settings-addresses.sh` with `PSOPEN_FROM_APP=1` in the app repository is the proof, run again after any change here. Why Settings stops short only when started from the app is not known.

## The second ask did not help; the app's steps cover a short stop instead

The proof run for version 5 (iOS 27.2.1, 2026-12-15, 114 opens from the app, Settings started afresh each time) still stopped one screen short 5 times (Analytics & Improvements, Maps, Siri & Dictation History, Excluded Apps, Bluetooth under Privacy & Security), and none of the five had moved on four seconds later, so the shortcut's second ask at two seconds changed nothing. Whether it ran and Settings ignored it, or never ran once Settings was in front, is not known; the check's own second ask through the app, later, landed all five. Every stop seen in every run is exactly one screen above the page, and only for pages below Settings' first level. So the fix is in the app, not here: the steps that follow the person into Settings lead with the page's own name ("Tap ... if it hasn't opened"), which is the row in front of them when Settings stops short. The two-second wait and second open stay in version 5 because removing them needs another signature; they come out with the next version of the shortcut.

## Activation Lock is given back on phones with advanced protection

Apple switches Activation Lock off on a supervised iPhone until its management server says the person may use it. Left like that, advanced protection would cost the person the one thing that makes a stolen iPhone worthless, and the Find My finishing touch (which reads `IsActivationLockEnabled`) could never be ticked. So the server sends one more `Settings` command, `MDMOptions` with `ActivationLockAllowedWhileSupervised: true`, once to every phone that reports it is supervised, whatever its plan or level. After that, switching Find My on ties the phone to the person's Apple Account as on any other iPhone; the Mac app's last screen puts "open Phone Shade" before "switch Find My back on" for that reason.

The server can only ever allow it (the checker refuses `false`, any other option, and a second setting in the same command), and it never asks a phone for the bypass code that clears the lock: that query is not on the list of things it may ask. Owner's decision, 2026-12-15: a way to clear Activation Lock from the website would make Phone Shade a way into a stolen phone, so there is none. Someone who loses their Apple Account password recovers it with Apple, like any iPhone owner.

The order matters: Find My switched on before the command has reached the phone would come on without Activation Lock. So the server holds the Find My finishing touch back (`hold: "preparing"` on that checklist item) from the moment a phone is active until it is known not to be supervised or has acknowledged the command, and the iPhone app lists the step as on its way instead of asking for it. The Mac app's last screen says to switch Find My on when Phone Shade asks. A phone that refuses the command gets `hold: "refused"`: the step is asked, with a sentence saying Find My comes on without Activation Lock for now, the refusal is in the phone's activity, and the server asks again after a day. An app build from before this shows the step straight away, as before.

Not yet seen on a real phone: that iOS 27 honours the option on a phone supervised by cable with management installed from the app afterwards, and that Activation Lock comes on when Find My is switched on after the command arrives. The real phone run checks both; if either fails, the Mac app's wording goes back to saying what is lost.
