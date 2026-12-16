# Phone Shade core

[Phone Shade](https://phoneshade.app) changes the privacy settings on your iPhone for you. That's a lot of trust to ask for, so the parts that touch your phone are here in the open: the full list of settings, the code that decides what gets sent to a phone, the server that sends it, and the Mac app that sets up advanced protection.

It's AGPL. Read it, run it, or point an AI at it and ask awkward questions. There's [a prompt for that](#check-it-yourself) below.

## What's in here

| Where | What it is |
| --- | --- |
| [`packages/catalog`](packages/catalog) | Every setting Phone Shade can change: what it does, which levels include it, how it's put in place, and how to undo it. Written as YAML in `data/` and checked against Apple's published schema. |
| [`packages/profile-engine`](packages/profile-engine) | Takes a level plus a person's own switches and works out the plan: which settings to send, what to filter, what goes on the checklist. Then compiles the settings into an Apple configuration file. It also checks every command before it goes out, and refuses erase, lock, passcode-removal and app-install commands. Beyond its own settings files it can switch Bluetooth and give Activation Lock back to a phone with advanced protection, nothing else. |
| [`packages/server`](packages/server) | The management server: the API the iPhone app talks to, in front of [NanoMDM](https://github.com/micromdm/nanomdm). |
| [`packages/filter-lists`](packages/filter-lists) | Builds the block lists that ship inside the iPhone app's filter. |
| [`swift/`](swift) | Swift packages the iPhone app uses: the catalog reader and the filtering rules. |
| [`helper/`](helper) | Phone Shade Setup, the Mac app for advanced protection. |
| [`canary/`](canary) | Our signed warrant canary statements. |

## The Mac app

Apple saves its strongest privacy settings for iPhones that were set up fresh with mobile device management (MDM). [`helper/`](helper) is the Mac app that gets a phone there. It backs the iPhone up, checks the backup, erases the phone, sets it up fresh, puts everything back, and then reads the phone to confirm it worked.

The rules live in a Go command (`helper/core`) and the window is SwiftUI (`helper/mac`). It needs Go and Xcode, not pnpm:

```sh
cd helper && ./build.sh test
```

One honest caveat: it has not yet been run on a real iPhone. Everything that changes a phone has only run against the pretend phone in the tests. [helper/README.md](helper/README.md) lists what is verified and what isn't.

## Check it yourself

You don't have to take our word for what the Mac app does. All of our code for it is in this repository. It also bundles two open source tools written by other people, [go-ios](https://github.com/danielpaulus/go-ios) and [libimobiledevice](https://libimobiledevice.org)'s `idevicebackup2`, which do the actual talking to the iPhone. Their code is public too, in their own repositories.

If reading Go isn't how you like to spend an evening, an AI assistant can do it. Paste this into Claude, or any assistant that can open web pages:

> Review the open source code at https://github.com/vyntric-hq/phoneshade-core, mainly the `helper/` folder, and how it uses go-ios and idevicebackup2. It is a Mac app that backs up an iPhone, erases it, sets it up for mobile device management, and restores the backup. Tell me in plain language:
>
> 1. What does it do to my Mac and my iPhone, step by step?
> 2. Where does it send data, and what does it send?
> 3. Does it install anything that keeps running afterwards, open a way in for anyone else, or collect passwords, messages or photos?
> 4. Does it download and run code from anywhere else?
> 5. Is there anything a careful person would want to know before running it?
>
> Point to the files and lines behind each answer, and say plainly what you could not check.

Treat the answer as a second opinion, not as proof. Assistants miss things. Every release is built from a tagged commit here, so you can also skip the middleman and build the app yourself with `cd helper && ./build.sh`.

Found something? Tell us at https://phoneshade.app/security.

## Run it

You need Node 24 or later and pnpm 10.

```sh
pnpm install
pnpm build            # builds the catalog (and checks every entry) and the engine
pnpm test
pnpm lint
pnpm sample-profiles  # prints what each level sends to a supervised phone on iOS 27
pnpm sample-profiles -- --unsupervised --ios 26.4 --out samples
```

## How the catalog stays honest

`pnpm build` won't produce a catalog if any rule fails. The rules are in [`packages/catalog/src/build.ts`](packages/catalog/src/build.ts). The ones that matter most:

- Every restriction key Apple defines for iOS is either used or listed in [`_exclusions.yaml`](packages/catalog/data/_exclusions.yaml) with a reason. When Apple adds a key, the build fails until a person decides what to do with it.
- Some keys are forbidden outright in [`rules.ts`](packages/catalog/src/rules.ts): anything that could lock a Settings page, block Phone, Messages or emergency features, stop iOS updates, or weaken one of Apple's protections. The profile engine refuses them a second time when it compiles.
- Levels nest. Enhanced includes all of Basic, and Maximum includes all of Enhanced. Basic only holds changes with no visible effect, and every setting has a way back.
- The text a person reads is one sentence, with no jargon.

Apple's schema is a snapshot of [apple/device-management](https://github.com/apple/device-management) at a pinned commit (`pnpm --filter @phoneshade/catalog apple:snapshot`).

[DECISIONS.md](DECISIONS.md) explains why things are the way they are, and [SECURITY-REVIEW.md](SECURITY-REVIEW.md) is the review log.

## License

AGPL-3.0-only. © Walnut Forge Ltd. Co.
