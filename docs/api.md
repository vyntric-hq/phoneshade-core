# Phone Shade API (v1)

The API the Phone Shade iPhone app talks to. Served by `packages/server`. JSON in and out,
UTF-8, `cache-control: no-store` on everything.

Base URLs: staging `https://phoneshade-api-staging.up.railway.app` (Railway), production in Phase 7.

## Authentication

Phase 2 has no accounts yet (they arrive in Phase 3). Each phone gets a bearer token when it
starts setup. The app keeps it in the Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`)
and sends `Authorization: Bearer <token>` (43 characters, base64url). The server stores only its
sha256. A 401 means the token is unknown: the app starts setup again.

## Errors

`{ "error": "<code>", "message"?: "<sentence for the user>" }`

| Status | Codes |
| --- | --- |
| 400 | `bad_request` (body didn't match) |
| 401 | `unauthorized` |
| 404 | `not_found` |
| 409 | `needs_supervision`, `not_enrolled`, `already_enrolled`, `unknown_item` (message is safe to show) |
| 413 | `too_large` |
| 429 | `slow_down` (with `retry-after` seconds) |
| 500 | `server_error`: nothing changed; the user can try again |

## Endpoints

| Method and path | Body | Returns |
| --- | --- | --- |
| `POST /v1/devices` | `{ "preset": "basic" \| "enhanced" \| "maximum" }` | 201 `{ "deviceToken": string, "state": DeviceState }`. Rate limit 10 per hour per address. |
| `GET /v1/device` | | `DeviceState` |
| `GET /v1/device/activity?limit=&before=` | | `{ "entries": [activity…], "next": string \| null }`: one page of the phone's history, newest first (`limit` 1–100, default 50). Pass `next` back as `before` for the older page; `null` means the end. `DeviceState.activity` carries only the newest 30. |
| `POST /v1/device/enroll-link` | | `DeviceState` with a fresh `enrollment.enrollUrl` (links last 24 hours) |
| `PUT /v1/device/preset` | `{ "preset": ... }` | `DeviceState` |
| `PUT /v1/device/quick-controls/camera` | `{ "off": bool }` | `DeviceState` |
| `PUT /v1/device/quick-controls/bluetooth` | `{ "off": bool }` | `DeviceState`, or 409 `needs_supervision` on unsupervised phones |
| `POST /v1/device/shades-up` | `{ "duration": "15m" \| "1h" \| "untilResumed" }` | `DeviceState` |
| `DELETE /v1/device/shades-up` | | `DeviceState` |
| `PUT /v1/device/checklist/{key}` | `{ "state": "todo" \| "done" \| "skipped" \| "later" }` | `DeviceState` |
| `POST /v1/device/link-code` | | `{ "code": string, "expiresAt": iso }`: a single-use code, good for five minutes, that the app hands to the website so the website learns which phone a signed-in person is holding. The app's token is never shared. |
| `PUT /v1/device/custom` | `{ "turnedOn": [key], "turnedOff": [key] }` | `DeviceState`. The person's own switches on top of the level; replaces the whole set. 409 `needs_pro` unless the plan is `pro` or `trial`; 400 for unknown keys or items that can't be toggled. |
| `POST /v1/device/level-update/agree` | `{ "keys": [string] }` | `DeviceState`. Says yes to these settings the level has gained (the ones the app showed); they go on the phone. Anything waiting that isn't named keeps waiting. Safe to repeat. |
| `PUT /v1/device/level-update/automatic` | `{ "on": bool }` | `DeviceState`. Whether new settings in the level apply without asking. |
| `POST /v1/device/saved-setups` | `{ "name": one line, 1 to 40 characters }` | `DeviceState`. Keeps the current level and own switches under a name; a name already used is replaced. 409 `needs_pro`; 409 `too_many` past 8. |
| `POST /v1/device/saved-setups/{id}/apply` | | `DeviceState`, back on that setup's level and switches. 409 `unknown_setup`. |
| `DELETE /v1/device/saved-setups/{id}` | | `DeviceState`. Safe to repeat. |
| `PUT /v1/device/dns` | `{ "provider": "nextdns" \| "controld", "input": id or the provider's link }` | `DeviceState`. Their own encrypted lookup service; Phone Shade's filtering steps aside. 409 `needs_pro`; 400 `invalid_input` with a message that is safe to show. |
| `DELETE /v1/device/dns` | | `DeviceState`, back on Phone Shade's filtering |
| `POST /v1/device/refresh` | | `DeviceState`; asks the phone to report now |
| `GET /v1/filter-lists` | | No token. `{ "manifest": string, "signature": base64 }`: the block lists in force, or 404 before the first publish. See "Block lists". |
| `GET /v1/filter-lists/files/{sha256}` | | No token. One list file, named by its hash and cacheable for good. |
| `DELETE /v1/device` | | `{ "outcome": "removing" \| "deleted" }` |
| `GET /setup/{secret}` | | The setup page the app opens in Safari. It guides the person through download, Apple's safety wait and approving in Settings. It knows where setup stands: ready, download again after iPhone's wait, done ("You're all set"), or expired (404). Every state links back to the app (`phoneshade://setup`). |
| `GET /enroll/{secret}` | | The enrollment profile (`application/x-apple-aspen-config`), from the setup page's Download button. Works up to 10 times within the link's 24 hours, until the phone finishes setup; each download carries a fresh identity, and the first phone to check in is bound. When it can't download, it redirects (303) to the setup page, which says why. |
| `GET /healthz` | | `{ "ok": bool }`, 200 or 503 |

Authenticated endpoints allow 120 requests a minute per phone.

## DeviceState

```jsonc
{
  "enrollment": {
    "status": "waiting" | "active" | "removed",
    "enrollUrl": "https://…/setup/…" | null,    // the setup page; only right after a link is issued
    "setupStep": "download" | "approve" | null, // while waiting: not downloaded yet / downloaded, finish in Settings
    "setupLinkLive": true,                      // while waiting: the last link still downloads; if false, POST /v1/device/enroll-link
    "setupWaitEndsAt": "2026-…Z" | null,        // while waiting: estimated end of iPhone's security delay (download that started it + 1 h); null if none likely
    "supervised": true | false | null,          // null until the phone reports
    "osVersion": "26.2" | null,
    "model": "iPhone17,1" | null,
    "lastSeenAt": "2026-12-08T15:00:00.000Z" | null
  },
  "preset": "basic" | "enhanced" | "maximum",
  // waiting: profile not installed yet; applying: commands in flight; applied: the phone confirmed;
  // paused: Shades Up; attention: the phone refused something; removed: Phone Shade was removed.
  "protection": "waiting" | "applying" | "applied" | "paused" | "attention" | "removed",
  "quickControls": {
    "camera": { "off": bool },
    "bluetooth": { "off": bool, "switchable": bool }   // switchable only on supervised phones
  },
  "shadesUp": null | { "since": iso, "until": iso | null },   // until null = until turned back on
  "items": {
    "applied": ["restrictions.forceLimitAdTracking", "filter.trackers", …],   // catalog keys
    "skipped": [{ "key": "…", "reason": "needs_supervision" | "needs_newer_ios" | "own_dns_service" }]
  },
  "checklist": [
    { "key": "manual.protection.passcodeSet", "state": "todo" | "done" | "skipped" | "later",
      "check": "confirmed" | "notYet" | "selfReported",
      "hold": "preparing" | "refused" }   // optional
  ],
  "activity": [{ "at": iso, "actor": "you" | "phone-shade" | "your-phone" | "support", "action": "preset.changed", "detail": {} }],
  "catalogHash": "fa6b2e14…"
}
```

`quickControls.switchShortcut`: `string | null`, the public address of the signed "Phone Shade Switch"
shortcut (`GET /shortcuts/phone-shade-switch.shortcut`). The app adds it to the Shortcuts app once and
then runs it with one word (`wifi-toggle`, `bluetooth-toggle`; also `wifi-on`, `wifi-off`,
`bluetooth-on`, `bluetooth-off`) to flip those switches on any phone, or with the name of a Settings
page (`WIFI`, which it opens as `prefs:root=WIFI`). The toggle words need shortcut version 3.
`quickControls.switchShortcutVersion`: `number | null`, the version of the shortcut at that address
(`SWITCH_SHORTCUT_VERSION`, 2 unless set). An app that needs a newer one doesn't offer it. Null until a signed copy is committed (`pnpm --filter @phoneshade/server shortcut`,
on a Mac signed in to iCloud).

When `SWITCH_SHORTCUT_ICLOUD_URL` is set (an `https://www.icloud.com/shortcuts/<id>` link, made in the
Shortcuts app with Share, Copy iCloud Link), `switchShortcut` is that link instead, and the app opens
it as it is. On a real iPhone (iOS 27.2) the Shortcuts app refused the hosted file through
`shortcuts://import-shortcut` ("the shortcut URL provided was invalid"); an iCloud link is the
distribution path it accepts.

`plan`: `{ "tier": "trial" | "starter" | "pro" | "ended", "until": iso | null }`. A new phone starts on
a seven-day `trial` before any account exists (one per phone, ever: setting the same phone up again
continues the first trial or starts as `ended`). When `until` passes, the server moves the phone to
`ended` itself: everything Phone Shade put on the phone is lifted, `protection` reads `"ended"`, and
it all comes back when a plan is set again. `custom` is `{ "turnedOn": [key], "turnedOff": [key] }`
and `dns` is `null | { "provider" }`; both are kept but not applied below Pro.

`levelUpdate`: `{ "waiting": [key], "automatic": bool }`. When the catalog adds a setting to a level,
phones already on that level don't get it until their person agrees: the keys are listed in `waiting`
(and in `items.skipped` with reason `waiting_for_you`). Only settings the phone could take are listed.
Choosing a level, or going back to a saved setup, agrees to that level as it stands. With `automatic`
on nothing waits, and each addition is recorded in `activity` as `level.updated` with
`{ "added": n, "automatic": true }`. A setting that leaves a level comes off without asking.

`savedSetups`: `[{ "id", "name", "preset", "own": count of own switches, "inUse": the phone is set exactly as saved }]`, oldest first, at most 8.

`check`: `confirmed` means the server read it from the phone (shown as done, can't be unticked);
`notYet` means the phone reports it isn't done; `selfReported` means only the user's answer is
the record ("You marked this done. We can't check it from here.").

`hold` is present only while a step isn't the person's to do yet. `preparing`: Phone Shade is
still getting the phone ready for it, so the app lists the step without asking for it.
`refused`: the phone turned that preparation down, so the step is asked with a line saying what
it does without it. Today only `manual.protection.findMy` is ever held, on a supervised phone,
until the phone has accepted that Activation Lock may be used. Treat an unknown value as
`preparing`.

Activity actions: `setup.started`, `setup.profileDownloaded`, `setup.finished`,
`setup.secondPhoneRefused`, `preset.changed` (`from`, `to`), `camera.off`, `camera.on`,
`bluetooth.off`, `bluetooth.on`, `bluetooth.refused`, `shadesUp.started` (`until`),
`shadesUp.ended`, `profile.refused` (`identifier`, `error`), `drift.corrected`,
`removal.requested`, `removal.planEnded` (two weeks after a plan ended, by `phone-shade`), `removal.finished`.

## Setup flow

1. `POST /v1/devices` with the chosen preset. Keep `deviceToken`.
2. Explain the steps in the app first, then open `state.enrollment.enrollUrl` in Safari (not an
   in-app browser: only Safari can hand a profile to Settings). It is Phone Shade's setup page,
   which repeats the steps and has the Download button.
3. After the download, iOS may ask to start a security delay of about an hour (Stolen Device
   Protection, away from familiar locations) and discards the download. `setupStep` is now
   `approve`; the app shows "finish in Settings" with a Download again button. When iOS says the
   wait is over, the person downloads again from the same link (within about an hour, or iOS
   asks for a new delay).
4. The user opens Settings, taps "Profile Downloaded", and installs it.
5. Poll `GET /v1/device` every 3 seconds while the app is in front, until `enrollment.status`
   is `active`. `protection` then goes `applying` → `applied` within a few seconds.

## Service API (website backend)

Under `/service/v1`, with `Authorization: Bearer <CORE_SERVICE_KEY>` (one shared key, compared in
constant time; with no key configured every request is refused). These reach phones by enrollment
ID and go through the same use cases, safety rules and audit log as the app's requests. Replies are
`{ "enrollmentId", "phoneHash": string | null, "state": DeviceState }` unless noted; an unknown
phone is 404 `not_found`. `phoneHash` is a one-way hash of the phone's hardware ID (null until setup
finishes).

| Method and path | Body | Notes |
| --- | --- | --- |
| `POST /link-codes/redeem` | `{ "code" }` | Uses the code up. 404 if unknown, used or expired. |
| `GET /enrollments/{id}` | | |
| `PUT /enrollments/{id}/plan` | `{ "tier", "until": iso \| null }` | Idempotent. `ended` lifts everything; a later tier puts it back. |
| `PUT /enrollments/{id}/preset` | `{ "preset", "actor": "you" \| "support" }` | The actor is recorded in the phone's activity. |
| `POST /enrollments/{id}/shades-up` | `{ "duration", "actor" }` | |
| `DELETE /enrollments/{id}/shades-up?actor=` | | |
| `GET /enrollments/{id}/activity?limit=&before=` | | `{ "entries", "next" }` |
| `DELETE /enrollments/{id}` | | `{ "outcome": "removing" \| "deleted" }` |

## Block lists

The filter on the phone ships with block lists and refreshes them once a day. The daily workflow
(`.github/workflows/lists.yml`) builds the lists from their open sources, signs a manifest with an
Ed25519 key that exists only as that workflow's secret, and uploads both here:

| | Body | Returns |
| --- | --- | --- |
| `PUT /service/v1/filter-lists/files` | one list file (`PSBL`, up to 16 MB) | `{ "sha256" }`. Stored under its hash; the same file twice is the same as once. |
| `PUT /service/v1/filter-lists/manifest` | `{ "manifest": string, "signature": base64 }` | `{ "outcome": "published" \| "unchanged" }`, or 409 with `bad_signature`, `missing_files`, `older` or `not_configured` (no `LISTS_PUBLIC_KEY`). |

The manifest is JSON text, signed as the exact bytes sent:
`{ "version": 1, "issuedAt": iso, "lists": [{ "name", "sha256", "bytes", "entries" }] }`.

This server checks the signature so it never serves something phones would refuse, but phones don't
rely on that: the app checks the signature against the key compiled into it
(`ListManifest.publicKey`), then each file's size, hash and format, refuses a set that drops a list
the app shipped with or cuts one to under half its size, and never installs a manifest older than
the one in use. Anything refused leaves the lists in use as they are. Fetches carry no token, and
the app makes them only on unmetered connections.
