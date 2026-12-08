# Phone Shade — core

The open parts of [Phone Shade](https://phoneshade.app): the list of every privacy setting Phone Shade can change, and the code that turns a preset into the settings sent to an iPhone. Published under the AGPL so anyone can check exactly what Phone Shade does to a phone.

| Package | What it is |
| --- | --- |
| [`packages/catalog`](packages/catalog) | Every setting, in plain English: what it does, which presets include it, how it's enforced, and how to undo it. YAML in `data/`, checked against Apple's published schema. |
| [`packages/profile-engine`](packages/profile-engine) | Turns a preset plus the user's own toggles into a plan (settings, filtering, checklist) and compiles the settings into an Apple configuration file. |

Later phases add the management server and the filtering extension (a Swift package).

## Full setup helper

[`helper/`](helper) is the Mac app for full setup: it makes sure a copy of the iPhone exists, erases the phone, sets it up so Phone Shade can change the settings Apple reserves for phones set up this way, gets everything back, and checks the result. The rules live in a Go command (`helper/core`); the window is SwiftUI (`helper/mac`). It needs Go and Xcode, not pnpm:

```sh
cd helper && ./build.sh test
```

It has not yet been run on a real iPhone. See [helper/README.md](helper/README.md) for what is and is not verified.

## Run it

Needs Node 24+ and pnpm 10.

```sh
pnpm install
pnpm build            # builds the catalog (validates every entry) and the engine
pnpm test
pnpm lint
pnpm sample-profiles  # prints what each preset sends to a supervised phone on iOS 27
pnpm sample-profiles -- --unsupervised --ios 26.4 --out samples
```

## How the catalog stays honest

`pnpm build` refuses to produce a catalog if any rule fails. The rules live in [`packages/catalog/src/build.ts`](packages/catalog/src/build.ts) and include:

- Every key Apple defines for iOS restrictions is either used or listed in [`_exclusions.yaml`](packages/catalog/data/_exclusions.yaml) with a reason. A new Apple key fails the build until someone decides.
- Keys that could lock a Settings page, block Phone, Messages or emergency features, stop iOS updates, or weaken a protection are hard-coded as forbidden in [`rules.ts`](packages/catalog/src/rules.ts). The profile engine refuses them again at compile time.
- Presets nest (Basic ⊂ Enhanced ⊂ Maximum), Basic only contains items with no visible effect, and every item has a way back.
- User-facing text is one sentence, in plain language, without jargon.

Apple's schema is snapshotted from [apple/device-management](https://github.com/apple/device-management) at a pinned commit (`pnpm --filter @phoneshade/catalog apple:snapshot`).

See [DECISIONS.md](DECISIONS.md) for why things are the way they are and [SECURITY-REVIEW.md](SECURITY-REVIEW.md) for the review log. To report a security problem, see https://phoneshade.app/security.

## License

AGPL-3.0-only. © Walnut Forge Ltd. Co.
