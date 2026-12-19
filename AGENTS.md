# Phone Shade (core repo): notes for any agent working here

Public repo: the settings catalog (`packages/catalog`), the management server, and the Mac app, Phone Shade Setup (`helper/mac`).

## Customer-facing words

The catalog's `name`, `explanation` and `why`, and every string in the Mac app, are read by customers and follow one owner-approved voice. The full guide is `docs/voice.md` in the private app repo, normally checked out beside this one at `../phoneshade-app`; read it and follow its process when you have it. The copy gate there (`pnpm copy:gate`) reads this repo's Mac strings, and the `mac` surface is locked until the owner approves changes. Catalog words are checked by the catalog build here, and by `pnpm copy:check` in the app repo after `pnpm catalog:sync`; that surface is not locked yet, so the build passing is not approval.

If you don't have that repo, hold to these:

- Say the specific thing that changes. No vague comparatives ("more private", "shares less").
- Never frighten. State what is true once a setting is on; don't describe a bad thing to promise it won't happen.
- No jokes or asides about Apple, iPhone, iOS, Siri or Settings.
- The Mac app says "we", never "this Mac" as the actor.
- No exclamation marks, em dashes, semicolons, "just", "simply", "seamless", or lists of three for rhythm.
- A setting is "handled" or "changed", never "enforced" or "pushed". The feature is "advanced protection", never "advanced setup". Spell out mobile device management (MDM) on first mention.
- A catalog entry has a name that is true once it's on ("Calls can't be recorded"), a one-sentence explanation, and a `why` of one short sentence naming the gap it closes. The catalog build rejects banned words and wrong lengths.
- The words have to fit the screen; the Mac app's `SetupUITests` check this.

## Product rules that never bend

Never lock a Settings page someone needs to undo a change; never block Phone, Messages, emergency features or the Phone Shade app; never disable iOS updates; the server refuses erase, lock, passcode-removal and app-install commands. `packages/catalog/data/_exclusions.yaml` lists every Apple restriction key we refuse and why. No secrets in this repository.

## Checking your work

- `pnpm -r test` and `pnpm --filter @phoneshade/catalog typecheck`
- Mac app: `cd helper/mac && swift test`
