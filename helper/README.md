# Advanced protection helper

Apple lets Phone Shade change 18 more settings, and switch Bluetooth in one tap, only on an iPhone that was erased and set up again while cabled to a computer. This helper does that for the person: it makes sure a copy of the phone exists, erases the phone, sets it up for Phone Shade, gets everything back, and then reads the phone to see whether it worked. The last screen says "Open Phone Shade on your iPhone to finish"; the management server applies the extra settings as soon as the phone reports in.

Mac only for now.

> **Status: one real iPhone has come through supervised with its contents back** (2026-12-17, iOS 27, backup on the Mac, 0.1.26), after two stops along the way that are described below. One phone is one phone: the iCloud path and an uninterrupted run are still unproven. Read [What is verified](#what-is-verified-and-what-is-not) before pointing this at a phone anyone cares about.

## Layout

| Folder | What it is |
| --- | --- |
| [`core`](core) | Go. The whole flow and every rule about what may happen to a phone (`setup`), the real phone (`internal/realdevice`), a pretend phone (`fakedevice`), saved progress (`internal/statefile`), and the `phoneshade-setup` command. |
| [`mac`](mac) | Swift. A small SwiftUI window that runs the command and shows what it reports. It decides nothing about the phone. |

The seam between them is the command's output: one JSON event per line. A Windows helper reuses `core` unchanged (go-ios and idevicebackup2 both run on Windows) and replaces `mac`, plus two small files marked `_unix` (the single-instance lock and the free-space check).

## Build and run

Needs Go 1.26+ and Xcode's Swift 6 toolchain. Using a development build on a real phone, and making a release, also need `brew install libimobiledevice` (for `idevicebackup2`); the tests do not.

```sh
cd helper
./build.sh test    # every test, then builds "build/Phone Shade Setup.app" (unsigned)
./build.sh         # build only
open "build/Phone Shade Setup.app"
```

The icon, `mac/AppIcon.icns`, is drawn from `mac/AppIcon.svg` by `mac/make-icon.sh` (needs `rsvg-convert`) and committed; run that again only when the icon changes.

Try the window without a phone:

```sh
PHONESHADE_SETUP_DEVICE=fake PHONESHADE_SETUP_STATE_DIR=/tmp/ps-demo \
  "build/Phone Shade Setup.app/Contents/MacOS/PhoneShadeSetup"
# PHONESHADE_SETUP_SCENARIO=findmy (starts with Find My on), =password (already has a backup password: it is sunflower), =icloud or =lost for the other paths; delete the folder to start again
```

The released app ignores those variables on purpose (it is handed the backup password, and any program can set an app's environment), so a pretend phone needs a development build.

Look over the main screens without opening the app, light and dark:

```sh
(cd mac && swift run SetupSnapshots /tmp/ps-screens)
```

The command by itself:

```sh
build/phoneshade-setup run                       # reads the phone, changes nothing
build/phoneshade-setup run --begin               # makes the copy, stops at the erase question
build/phoneshade-setup run --erase-phone <ID>    # the only way anything is erased
build/phoneshade-setup status                    # saved progress; does not touch the phone
build/phoneshade-setup start-over                # refused while the phone is empty
build/phoneshade-setup remove-copies             # refused while a copy is the way back
```

Exit status: 0 finished, 2 paused (run it again), 1 error. Progress is saved in `~/Library/Application Support/Phone Shade/Full Setup` after every step, so a crash, a pulled cable or a closed window loses nothing: the next run looks at the phone and carries on. Backup passwords come in on standard input (`--password-stdin`) and are never saved or put on a command line.

## Releasing

Releases are made by GitHub, not by hand. Push a tag and the `Phone Shade Setup release` workflow (`.github/workflows/setup-release.yml`) tests, builds, signs, notarises and publishes a GitHub release holding `PhoneShadeSetup-<version>.dmg` and its checksum:

```sh
git tag setup-v1.0.0 && git push origin setup-v1.0.0
```

The version is the tag's. The workflow needs six secrets in the repository's `mac-release` environment (which only `setup-v*` tags may use), and fails rather than publish anything unsigned:

| Secret | What it is |
| --- | --- |
| `MAC_CERT_P12` | The Developer ID Application certificate and its private key, exported from Keychain Access as a .p12, then base64 (`base64 -i cert.p12 | pbcopy`). |
| `MAC_CERT_PASSWORD` | The password chosen when exporting the .p12. |
| `MAC_SIGN_IDENTITY` | The identity's full name: `Developer ID Application: <name> (<team id>)`. |
| `NOTARY_KEY` | The text of an App Store Connect API key (.p8) with the Developer role. |
| `NOTARY_KEY_ID`, `NOTARY_ISSUER` | That key's ID and the issuer ID shown beside it. |

Running the workflow by hand (Actions, "Run workflow") builds an unsigned test image and keeps it as an artifact for a week. It opens only on the Mac that built it, so it is for checking the pipeline, not for people.

The same script runs on a Mac:

```sh
cd helper
PHONESHADE_SIGN_IDENTITY="Developer ID Application: <name> (<team id>)" \
PHONESHADE_NOTARY_PROFILE="<notarytool profile>" \
  ./release.sh
```

`release.sh` runs every test, then:

1. Copies `idevicebackup2` and every library it loads that is not part of macOS into the app (`Contents/MacOS/idevicebackup2`, `Contents/Frameworks/*.dylib`), points each at the others with `@executable_path/../Frameworks/…`, and stops if anything still loads from outside the app. The command looks beside itself first, so it uses this one.
2. Puts the licence texts in `Contents/Resources/Licenses`: libimobiledevice and its libraries (LGPL-2.1) with a written offer of their source, OpenSSL, go-ios and every other Go module in the command, and this repository's own.
3. Sets the app's minimum macOS to the newest any bundled part needs.
4. Signs every library and program, then the app, and checks the signature and that the bundled `idevicebackup2 --version` runs.
5. With notary credentials, sends the app to Apple and staples the ticket on, so it opens on a Mac that is offline.
6. Packs a disk image holding the app and a shortcut to Applications, signs it, and with notary credentials has Apple notarise it too.

It leaves `build/PhoneShadeSetup-<version>.dmg` and `build/PhoneShadeSetup-<version>.dmg.sha256`. The version is `PHONESHADE_VERSION` if set, otherwise `CFBundleShortVersionString` in `mac/Info.plist`.

| Variable | What it is |
| --- | --- |
| `PHONESHADE_SIGN_IDENTITY` | A "Developer ID Application: …" identity in this Mac's keychain (`security find-identity -v -p codesigning` lists them). With it everything is signed with the hardened runtime and a timestamp. No entitlements are needed. |
| `PHONESHADE_NOTARY_PROFILE` | A keychain profile made once with `xcrun notarytool store-credentials <name> --apple-id … --team-id … --password <app-specific password>`. Needs the identity too. |
| `PHONESHADE_BACKUP_TOOL` | Optional: the `idevicebackup2` to bundle. Default: the one on `PATH`. |

With neither of the first two set the app is signed ad hoc and the script says so: that build opens on the Mac that made it and is for testing only. With an identity but no profile it is signed but not notarised, and other Macs refuse to open it.

Two limits come from bundling Homebrew's build of the tool: the release runs only on the kind of Mac that built it (Apple silicon, from an Apple silicon Mac), and only on the macOS version Homebrew built its libraries for or later (macOS 26 today), which is what step 3 writes into the app. Reaching the macOS 14 that the Swift shell supports needs libimobiledevice, libplist, libusbmuxd, libimobiledevice-glue and OpenSSL built from source for that version, then `PHONESHADE_BACKUP_TOOL` pointed at the result, with each package's licence text two folders above its files as in Homebrew.

## The flow

`connect → check → backup → erase → supervise → restore → verify → done`

- **check** only reads. It stops for: a phone managed by another organisation (never touched), iOS before 27, a phone still on its setup screens, Find My on, low battery, not enough room on the Mac.
- **backup** keeps the copy either on this Mac (default) or in iCloud. iCloud is chosen only when the helper can itself see that iCloud Backup is on and has run; then it waits for a backup less than an hour old. On the Mac it requires a password-protected backup (an unprotected one leaves out saved passwords, Health data, Wi-Fi settings and call history), offers to set the password, and afterwards checks that the backup finished, belongs to this phone and opens with the password.
- **erase** is sent only when, in the same run, the phone on the cable is the flow's phone, Find My is still off, `--erase-phone` names that phone, and the copy has just been brought up to date and checked again (a Mac copy is topped up with whatever changed since it was made; an iCloud backup must be under an hour old). The intent is written to disk first, so a run after a crash looks at the phone instead of guessing or erasing twice.
- **supervise** activates the empty phone and sets it up under the name "Phone Shade".
- **restore** puts the copy back (from the Mac), or waits while the person chooses their iCloud backup on the phone. A restore only takes effect when the phone restarts, so the flow waits to see the phone go away and come back before reading the result.
- **verify** reads the phone. If it is no longer set up for Phone Shade the flow ends as `supervision_lost` and the window says so plainly: everything is back, advanced protection did not stay on, Phone Shade keeps working as before.

Every call to the phone has a time limit (`setup.Limits`) and a defined result when it runs out.

## What the phone is told

- Organisation name: `Phone Shade`.
- `AllowPairing: true`: the phone still connects to any computer (Finder, Xcode, photo import).
- No management server is written into the phone's setup, nothing is marked mandatory or unremovable. The person installs Phone Shade's management from the app afterwards and can remove it in Settings whenever they like.
- The private key of the setup certificate is thrown away as soon as it is made, so nobody, Phone Shade included, can later act as the phone's supervisor over a cable.
- Setup screens hidden: only ones that advertise or that the restored contents answer anyway (`setup.DefaultSkipPanes`). Language, Wi-Fi, Apple Account, passcode, Face ID, location, and the screen that offers to bring apps and data back are all left in.
- go-ios installs a temporary settings file copied from Apple Configurator (`com.apple.configurator.usbrestrictedmode`) that, among defaults, lets accessories connect while the phone is locked. The helper removes it straight after and pauses if it cannot. It also looks for it and removes it every time it finds the phone set up for Phone Shade, so a run that was killed between the two steps cannot leave it behind (found by an outside review of this code; `RemoveSetupProfile`).
- The phone's time zone is set to this Mac's. go-ios sets the clock while it prepares the phone and writes `Europe/Berlin` as the zone whatever the computer's is; the helper sets the Mac's zone straight after. If the Mac's zone cannot be read or the phone refuses it, Berlin stays until the restore or the phone's automatic time zone corrects it; the step does not fail over it.

## What is verified and what is not

**Verified**

- The flow's rules, against the pretend phone: `go test ./...` in `core` (happy paths for both copies, every check failing, unplug and resume at each step, a hung call at each step, a different phone swapped in, supervision lost after restore, no erase without the flag, no erase when progress cannot be saved).
- The Mac shell driving the real command against the pretend phone end to end (`./build.sh test`).
- go-ios v1.3.2 source, read line by line for `mcinstall.Prepare`, `mcinstall.Erase`, `mobileactivation.Activate`, `ios.Pair`: the cloud configuration it sends is `AllowPairing: true`, `SkipSetup`, `OrganizationName`, `OrganizationMagic`, `SupervisorHostCertificates`, `IsSupervised: true`, `IsMultiUser: false`, and nothing else.
- idevicebackup2 1.4.0 source, read for its options, password environment variables, progress output and exit codes.
- Apple's deployment guide: "On devices with iOS 27 … backups don't include device management information such as the enrollment profile, management configuration, and supervision status." Before iOS 27 they did, which is why restoring a phone's own backup there puts back "not supervised". Hence the iOS 27 minimum.
- Apple's guide: an unprotected backup never includes saved passwords, call history, Health data, website history or Wi-Fi settings.
- The password check's key unwrap against the RFC 3394 test vector.
- The command against this Mac's real device service with no phone attached (`phone_not_connected`).
- The release build, ad hoc signed, on the Mac that made it: `codesign --verify --deep --strict` passes, nothing in the app loads from Homebrew, and the bundled `idevicebackup2 --version` runs from the app and from the unpacked zip.
- Signing with a Developer ID and the hardened runtime, notarising and stapling: the release workflow has done all three for every release since 0.1.1 (Apple's reply was "Accepted" and the staple validated), and it runs the bundled `idevicebackup2 --version` after signing.
- The close question: asking the window to close, or the app to quit, while a stand-in command reports the erase as running shows the question; "Keep going" leaves the window open and "Close" closes it.

**Not verified: needs a spare iPhone on iOS 27**

- Anything after the erase against a real phone. The first real erase (2026-12-17, 0.1.24) worked, and the run then paused with "step failed" while still on the erase step, again on every retry, and the window said nothing had changed. Why the erased phone could not be read was not recorded. Since 0.1.25: every pause is written to `setup.log` beside saved progress (Help › Show Setup Log) and to standard error; a pause after the erase was asked for carries `phone_may_be_erased`, and the window then says the backup is safe and never that nothing changed; and a phone that is not activated and will not say who supervises it is read as not supervised (the suspected cause: go-ios's own `Prepare` insists on activation before it opens that service). The Mac is also kept awake while setup works.
- That supervision can be kept through a restore on iOS 27. **It does not stay on by itself:** the first real run (2026-12-17, 0.1.25, backup on the Mac) erased, activated, supervised and restored the phone, and the restored phone came back with everything on it and not supervised. Apple's guide says iOS 27 backups hold no management information; restoring one replaces the phone's management settings with that nothing. Since 0.1.26 the last step asks the phone to take supervision back (`SuperviseAgain`: one `SetCloudConfiguration` request, nothing else changed) when it finds it gone, and a flow that ended `supervision_lost` asks again each time it is run. **A restored iPhone still on its setup screens accepts it:** the first real phone, stopped at the Apple Account screen with Wi-Fi, Face ID and a passcode already set, answered within a second and the flow ended `supervised` (2026-12-17, 0.1.26). Not yet seen: whether it still reads supervised after the setup screens are finished, whether a phone already at its Home Screen accepts, and a run where the request follows the restart without a person stopping in between. When the phone refuses, its reasons are in `setup.log` and the flow ends `supervision_lost`. Known gap either way: on the iCloud path the flow waits for the Home Screen before this last step, which is after the setup screens are over, so the request there comes too late; that path needs the request moved to straight after the iCloud restore starts, once the cabled result is known.
- The same question for an iCloud restore.
- Which facts iOS 27 lets a paired computer read: Find My (`com.apple.fmip`/`IsAssociated`), iCloud Backup (`com.apple.mobile.backup`/`CloudBackupEnabled`, `LastCloudBackupDate`), setup finished (`com.apple.purplebuddy`/`SetupState`), battery, storage, backup password (`WillEncrypt`). The first real phone (2026-12-16, in use, at its Home Screen) was turned away as "not set up": `SetupState` held something other than the two values this code knew. Setup finished is now read from `SetupDone` (a yes or no) first, and a `SetupState` it does not know counts as "unknown", never "no"; what the phone actually reports is still to be recorded. Each one that cannot be read becomes "unknown": Find My then takes the person's word, iCloud is not chosen, and the iCloud restore waits for the person to say the Home Screen is back.
- go-ios `Prepare`/`Erase`/`Activate` and idevicebackup2 1.4.0 against iOS 27.
- That go-ios's `SkipSetup` marker file does not hide more setup screens than the list asks for (it would break the iCloud path).
- Whether a freshly erased phone asks "Trust this computer?" or pairs silently. The flow handles both.
- The backup keybag layout against a real protected backup (there was none on this Mac).
- Recognising Activation Lock from Apple's activation reply (`looksActivationLocked` is a guess; a miss shows as a plain "try again").
- That the erase keeps an eSIM (go-ios sends `PreserveDataPlan`).
- Lockdown Mode and Stolen Device Protection cannot be read from a computer, and neither can be read by an app. Since 0.1.18 the iPhone app's "Get this iPhone ready" checklist (Advanced protection) takes the person to each setting, records on the phone what they switched off, and asks for it back once advanced protection is on. The Mac app's `ask_phone_settings` pause now only asks that the checklist was done and answers with nothing ticked; Find My is still read over the cable and still blocks the erase. The command keeps the ticked answers and the `lockdown_mode_on` pause for runs begun with an earlier version; both can go once none are in progress. Before 0.1.18 the person was asked on the Mac which are on (`ask_phone_settings`). Lockdown Mode has to be off for the whole setup: Apple does not let an iPhone in it be supervised or enrolled; the flow waits on the person's word that it is off (`lockdown_mode_on`). The answers, and whether Find My was seen on, are kept in saved progress (`switched_off`) and sent with every pause and the end, so the last screen lists exactly what to switch back on, in the order it has to be done. Not yet seen on a real phone: whether a cabled, unlocked iPhone in Lockdown Mode can be read or backed up at all, and whether a restore brings Lockdown Mode back.
- Stolen Device Protection cannot be read from a computer. If it is on, Find My cannot be switched off until Stolen Device Protection is (first real phone, 2026-12-16), and away from a familiar place the phone makes the person wait an hour first; the window says both.

**Not verified: needs another Mac**

- The release on a Mac without Homebrew.
- The bundled `idevicebackup2` backing up or restoring anything. Only `--version` has run.

**Known gaps**

- No part of this has run against a real iPhone yet; see the list above.
- go-ios gives Apple's activation server five seconds to answer. On a slow connection activating fails, the window says to try again, and trying again is safe.
- A development build looks for `idevicebackup2` beside itself, then in Homebrew's folders, then on `PATH`. A release only ever runs the copy inside the app.
- A release runs on Apple silicon and macOS 26 or later only, because it bundles Homebrew's build of the backup tool (see [Releasing](#releasing)).
- The wording of the source offer in `release.sh`, and the address it gives, have not been read by a lawyer.
- Closing the window while the phone is being erased, set up or restored asks first. Closing it while the copy is being made does not: nothing on the phone has changed yet.
- A go-ios call that outlives its time limit is abandoned, not cancelled (go-ios takes no context). The command exits right after a pause, which ends it.
- English only. The words live in `mac/Sources/FullSetupKit/Content.swift`.

## Licences

go-ios is MIT. libimobiledevice is LGPL-2.1 and is run as a separate program, not linked. A release carries both licences, those of everything else inside it, and a written offer of the LGPL source in `Contents/Resources/Licenses`. This folder is AGPL-3.0-only like the rest of the repository.
