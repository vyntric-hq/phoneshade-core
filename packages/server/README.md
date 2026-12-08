# @phoneshade/server

The Phone Shade management server: the API the iPhone app talks to (see [docs/api.md](../../docs/api.md)), in front of [NanoMDM](https://github.com/micromdm/nanomdm).

```
iPhone app ──HTTPS──▶ Phone Shade API ──private network──▶ NanoMDM ──APNs──▶ iPhone
iPhone (MDM) ─HTTPS─▶ Phone Shade API /mdm (checks which phone) ─▶ NanoMDM
NanoMDM ──webhook (HMAC)──▶ Phone Shade API /internal/mdm-events
```

- `src/app/device-service.ts`: every use case, each one a transaction.
- `src/domain/`: desired state, reconciliation and the app's view; pure.
- `src/mdm/`: NanoMDM client, device identities, signature check, phone replies.
- `src/store/`: the only code that touches the database.
- `src/worker.ts`: timers claimed with `FOR UPDATE SKIP LOCKED`.
- `migrations/`: run at boot under an advisory lock; each has a `.down.sql`.

Every command goes through `buildCommand`/`assertCommandSafe` in `@phoneshade/profile-engine`, and again just before it is queued. See DECISIONS.md §18–29.

## Tests

Integration tests need Postgres:

```sh
docker run -d --name ps-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=shade_test -p 55432:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/shade_test pnpm test
```

## Deploying

`deploy/server/Dockerfile` and `deploy/nanomdm/Dockerfile` (NanoMDM v0.9.0 built from its pinned commit). Configuration is in `src/config.ts`; values come from the environment only.
