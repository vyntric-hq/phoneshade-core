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
| `POST /v1/device/refresh` | | `DeviceState`; asks the phone to report now |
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
      "check": "confirmed" | "notYet" | "selfReported" }
  ],
  "activity": [{ "at": iso, "actor": "you" | "phone-shade" | "your-phone" | "support", "action": "preset.changed", "detail": {} }],
  "catalogHash": "fa6b2e14…"
}
```

`check`: `confirmed` means the server read it from the phone (shown as done, can't be unticked);
`notYet` means the phone reports it isn't done; `selfReported` means only the user's answer is
the record ("You marked this done. We can't check it from here.").

Activity actions: `setup.started`, `setup.profileDownloaded`, `setup.finished`,
`setup.secondPhoneRefused`, `preset.changed` (`from`, `to`), `camera.off`, `camera.on`,
`bluetooth.off`, `bluetooth.on`, `bluetooth.refused`, `shadesUp.started` (`until`),
`shadesUp.ended`, `profile.refused` (`identifier`, `error`), `drift.corrected`,
`removal.requested`, `removal.finished`.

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
