# Full setup helper

Apple lets Phone Shade change 18 more settings, and switch Bluetooth in one tap, only on an iPhone that was erased and set up again while cabled to a computer. This helper does that for the person: it makes sure a copy of the phone exists, erases the phone, sets it up for Phone Shade, gets everything back, and then reads the phone to see whether it worked. The last screen says "Open Phone Shade on your iPhone to finish"; the management server applies the extra settings as soon as the phone reports in.

Mac only for now.

> **Status: not yet run on a real iPhone.** Everything that changes a phone has only ever run against the pretend phone in the tests. Read [What is verified](#what-is-verified-and-what-is-not) before pointing this at a phone anyone cares about.

## Layout

| Folder | What it is |
| --- | --- |
| [`core`](core) | Go. The whole flow and every rule about what may happen to a phone (`setup`), the real phone (`internal/realdevice`), a pretend phone (`fakedevice`), saved progress (`internal/statefile`), and the `phoneshade-setup` command. |
| [`mac`](mac) | Swift. A small SwiftUI window that runs the command and shows what it reports. It decides nothing about the phone. |

The seam between them is the command's output: one JSON event per line. A Windows helper reuses `core` unchanged (go-ios and idevicebackup2 both run on Windows) and replaces `mac`, plus two small files marked `_unix` (the single-instance lock and the free-space check).

## Build and run

Needs Go 1.26+, Xcode's Swift 6 toolchain, and `brew install libimobiledevice` (for `idevicebackup2`).

```sh
cd helper
./build.sh test    # every test, then builds "build/Phone Shade Setup.app" (unsigned)
./build.sh         # build only
open "build/Phone Shade Setup.app"
```

Try the window without a phone:

```sh
PHONESHADE_SETUP_DEVICE=fake PHONESHADE_SETUP_STATE_DIR=/tmp/ps-demo \
  "build/Phone Shade Setup.app/Contents/MacOS/PhoneShadeSetup"
# PHONESHADE_SETUP_SCENARIO=icloud or =lost for the other paths; delete the folder to start again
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

## The flow

`connect → check → backup → erase → supervise → restore → verify → done`

- **check** only reads. It stops for: a phone managed by another organisation (never touched), iOS before 27, a phone still on its setup screens, Find My on, low battery, not enough room on the Mac.
- **backup** keeps the copy either on this Mac (default) or in iCloud. iCloud is chosen only when the helper can itself see that iCloud Backup is on and has run; then it waits for a backup less than an hour old. On the Mac it requires a password-protected backup (an unprotected one leaves out saved passwords, Health data, Wi-Fi settings and call history), offers to set the password, and afterwards checks that the backup finished, belongs to this phone and opens with the password.
- **erase** is sent only when, in the same run, the phone on the cable is the flow's phone, Find My is still off, `--erase-phone` names that phone, and the copy has just been brought up to date and checked again (a Mac copy is topped up with whatever changed since it was made; an iCloud backup must be under an hour old). The intent is written to disk first, so a run after a crash looks at the phone instead of guessing or erasing twice.
- **supervise** activates the empty phone and sets it up under the name "Phone Shade".
- **restore** puts the copy back (from the Mac), or waits while the person chooses their iCloud backup on the phone. A restore only takes effect when the phone restarts, so the flow waits to see the phone go away and come back before reading the result.
- **verify** reads the phone. If it is no longer set up for Phone Shade the flow ends as `supervision_lost` and the window says so plainly: everything is back, full setup did not stay on, Phone Shade keeps working as before.

Every call to the phone has a time limit (`setup.Limits`) and a defined result when it runs out.

## What the phone is told

- Organisation name: `Phone Shade`.
- `AllowPairing: true`: the phone still connects to any computer (Finder, Xcode, photo import).
- No management server is written into the phone's setup, nothing is marked mandatory or unremovable. The person installs Phone Shade's management from the app afterwards and can remove it in Settings whenever they like.
- The private key of the setup certificate is thrown away as soon as it is made, so nobody, Phone Shade included, can later act as the phone's supervisor over a cable.
- Setup screens hidden: only ones that advertise or that the restored contents answer anyway (`setup.DefaultSkipPanes`). Language, Wi-Fi, Apple Account, passcode, Face ID, location, and the screen that offers to bring apps and data back are all left in.
- go-ios installs a temporary settings file copied from Apple Configurator that, among defaults, lets accessories connect while the phone is locked. The helper removes it straight after and fails the step if it cannot.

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

**Not verified: needs a spare iPhone on iOS 27**

- Anything at all against a real phone. No phone was cabled while this was built.
- That supervision stays on after a restore on iOS 27. Apple says the backup no longer carries the state; it does not say in so many words that the phone keeps its own. The helper checks and reports either way.
- The same question for an iCloud restore.
- Which facts iOS 27 lets a paired computer read: Find My (`com.apple.fmip`/`IsAssociated`), iCloud Backup (`com.apple.mobile.backup`/`CloudBackupEnabled`, `LastCloudBackupDate`), setup finished (`com.apple.purplebuddy`/`SetupState`), battery, storage, backup password (`WillEncrypt`). Each one that cannot be read becomes "unknown": Find My then takes the person's word, iCloud is not chosen, and the iCloud restore waits for the person to say the Home Screen is back.
- go-ios `Prepare`/`Erase`/`Activate` and idevicebackup2 1.4.0 against iOS 27.
- That go-ios's `SkipSetup` marker file does not hide more setup screens than the list asks for (it would break the iCloud path).
- Whether a freshly erased phone asks "Trust this computer?" or pairs silently. The flow handles both.
- The backup keybag layout against a real protected backup (there was none on this Mac).
- Recognising Activation Lock from Apple's activation reply (`looksActivationLocked` is a guess; a miss shows as a plain "try again").
- That the erase keeps an eSIM (go-ios sends `PreserveDataPlan`).
- Stolen Device Protection cannot be read from a computer. If it is on, the phone itself tells the person to wait an hour before Find My can be turned off; the window explains that.

**Known gaps**

- The app is unsigned, has no icon, and does not bundle `idevicebackup2`; a development build uses Homebrew's. A release needs a relocatable build beside `phoneshade-setup` (it is LGPL-2.1, so ship its licence and source offer), signing and notarising.
- Closing the window during the erase or restore stops the command. Nothing is lost and it resumes, but the window does not ask "are you sure?".
- A go-ios call that outlives its time limit is abandoned, not cancelled (go-ios takes no context). The command exits right after a pause, which ends it.
- English only. The words live in `mac/Sources/FullSetupKit/Content.swift`.
- CI does not run these tests yet.

## Licences

go-ios is MIT. libimobiledevice is LGPL-2.1 and is run as a separate program, not linked. This folder is AGPL-3.0-only like the rest of the repository.
