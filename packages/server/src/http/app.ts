import { createHmac, timingSafeEqual } from "node:crypto";
import { PRESET_IDS } from "@phoneshade/catalog";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { IntegrationInputError, parsePlistXml, SelectionError } from "@phoneshade/profile-engine";
import { z } from "zod";
import { ConflictError, type DeviceService, type MdmEvent, type SetupLinkState } from "../app/device-service.js";
import type { FilterLists } from "../app/filter-lists.js";
import { MAX_LIST_BYTES } from "../domain/list-manifest.js";
import type { Sql } from "../db.js";
import { enrollmentIdFromSignature } from "../mdm/signature.js";
import { SETUP_SCRIPT_CSP, setupPage, setupPageExpired, setupPageDone } from "./setup-page.js";
import { hit } from "../store/rate-limits.js";

export interface HttpDeps {
  service: DeviceService;
  lists: FilterLists;
  sql: Sql;
  nanomdmUrl: string;
  webhookHmacKey: string;
  /** The signed "Phone Shade Switch" shortcut file, or null when it hasn't been built (the route is then a 404). */
  switchShortcut: Buffer | null;
  /** The website backend's key for /service/v1. Null switches that door off entirely. */
  serviceKey: string | null;
  healthy: () => Promise<boolean>;
  now: () => Date;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

/** Where the signed switch shortcut is served. */
export const SWITCH_SHORTCUT_PATH = "/shortcuts/phone-shade-switch.shortcut";

const MAX_MDM_BODY = 4 * 1024 * 1024;
const MAX_JSON_BODY = 16 * 1024;
/** Where CI uploads one block-list file; the only service route that takes more than a little JSON. */
const LIST_FILE_UPLOAD_PATH = "/service/v1/filter-lists/files";
const listManifestBody = z.object({ manifest: z.string().min(2).max(MAX_JSON_BODY), signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) }).strict();
/** A setup link's secret: 24 random bytes, base64url. */
const SETUP_SECRET = /^[A-Za-z0-9_-]{32}$/;

const presetBody = z.object({ preset: z.enum(PRESET_IDS) }).strict();
const offBody = z.object({ off: z.boolean() }).strict();
const shadesUpBody = z.object({ duration: z.enum(["15m", "1h", "untilResumed"]) }).strict();
const checklistBody = z.object({ state: z.enum(["todo", "done", "skipped", "later"]) }).strict();
const activityQuery = z.object({ before: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const itemKeys = z.array(z.string().regex(/^[a-z]+(\.[a-zA-Z0-9]+)+$/).max(100)).max(300);
const customBody = z.object({ turnedOn: itemKeys, turnedOff: itemKeys }).strict();
/** The settings the app showed the person, by key. */
const agreeBody = z.object({ keys: z.array(z.string().min(1).max(120)).min(1).max(500) }).strict();
const onBody = z.object({ on: z.boolean() }).strict();
/** A name the person typed: trimmed, one line, short enough for a row in the app. */
const savedSetupBody = z
  .object({ name: z.string().trim().min(1).max(40).regex(/^[^\p{Cc}]+$/u, "one line of text") })
  .strict();
const savedSetupId = (c: Context): string => z.string().regex(/^s_[A-Za-z0-9_-]{8,32}$/).parse(c.req.param("id"));
const dnsBody = z.object({ provider: z.enum(["nextdns", "controld"]), input: z.string().min(1).max(200) }).strict();
const enrollmentId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const actor = z.enum(["you", "support"]);
const linkCodeBody = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const planBody = z.object({ tier: z.enum(["trial", "starter", "pro", "ended"]), until: z.iso.datetime({ offset: true }).nullable() }).strict();
const servicePresetBody = z.object({ preset: z.enum(PRESET_IDS), actor }).strict();
const serviceShadesUpBody = z.object({ duration: z.enum(["15m", "1h", "untilResumed"]), actor }).strict();
const checklistKey = z.string().regex(/^[a-z]+(\.[a-zA-Z0-9]+)+$/).max(100);

const webhookEvent = z.object({
  topic: z.string(),
  checkin_event: z
    .object({ udid: z.string().optional(), raw_payload: z.string(), url_params: z.record(z.string(), z.string()).optional() })
    .optional(),
  acknowledge_event: z.object({ udid: z.string().optional(), raw_payload: z.string() }).optional(),
});

/**
 * The public HTTP surface: the app's API (bearer token per phone), the enrollment profile
 * download, the MDM endpoint (proxied to NanoMDM after checking which phone is speaking),
 * NanoMDM's webhook (HMAC-signed), and a health check. NanoMDM's own API is never exposed.
 */
export function createApp(d: HttpDeps): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    // Nothing is cached unless a route says so itself (the block-list files, which never change).
    if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "no-referrer");
  });

  // Enforced while the body streams in, not after: a chunked upload can't exceed these.
  const tooLarge = (c: Context) => c.json({ error: "too_large" }, 413);
  app.use("/mdm", bodyLimit({ maxSize: MAX_MDM_BODY, onError: tooLarge }));
  app.use("/internal/*", bodyLimit({ maxSize: MAX_MDM_BODY, onError: tooLarge }));
  app.use("/v1/*", bodyLimit({ maxSize: MAX_JSON_BODY, onError: tooLarge }));
  const serviceJsonLimit = bodyLimit({ maxSize: MAX_JSON_BODY, onError: tooLarge });
  app.use("/service/*", (c, next) => (c.req.path === LIST_FILE_UPLOAD_PATH ? next() : serviceJsonLimit(c, next)));
  app.use(LIST_FILE_UPLOAD_PATH, bodyLimit({ maxSize: MAX_LIST_BYTES, onError: tooLarge }));

  app.onError((err, c) => {
    if (err instanceof ConflictError) return c.json({ error: err.code, message: err.message }, 409);
    if (err instanceof z.ZodError || err instanceof SyntaxError || err instanceof SelectionError) return c.json({ error: "bad_request" }, 400);
    // Written for the person who pasted it: safe to show.
    if (err instanceof IntegrationInputError) return c.json({ error: "invalid_input", message: err.message }, 400);
    if (err instanceof BodyTooLarge) return c.json({ error: "too_large" }, 413);
    // Never log request bodies or URLs: they can hold tokens and enrollment links.
    d.log("request failed", { route: routeLabel(c), error: err.name, message: err.message });
    return c.json({ error: "server_error" }, 500);
  });

  /** Per client address unless a key is given. */
  const limited = async (c: Context, bucket: string, windowSeconds: number, max: number, key = clientIp(c)): Promise<Response | null> => {
    const ok = await hit(d.sql, `${bucket}:${key}`, windowSeconds, max, d.now());
    return ok ? null : c.json({ error: "slow_down" }, 429, { "retry-after": String(windowSeconds) });
  };

  const bearer = (c: Context): string | null => {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") ?? "");
    return m ? m[1]! : null;
  };

  /**
   * Wraps an authenticated app route: rate limited per address before the token is even
   * looked up, so random tokens can't be used to fill the rate-limit table.
   */
  const device = <T>(handler: (token: string, c: Context) => Promise<T | null>) => async (c: Context) => {
    const tooMany = await limited(c, "device", 60, 300);
    if (tooMany) return tooMany;
    const token = bearer(c);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const result = await handler(token, c);
    if (result === null) return c.json({ error: "unauthorized" }, 401);
    return c.json(result as object);
  };

  /* ---------- App API ---------- */

  app.post("/v1/devices", async (c) => {
    const tooMany = await limited(c, "create", 3600, 10);
    if (tooMany) return tooMany;
    const { preset } = presetBody.parse(await jsonBody(c));
    return c.json(await d.service.createDevice(preset), 201);
  });

  app.get("/v1/device", device((t) => d.service.state(t)));
  app.get(
    "/v1/device/activity",
    device(async (t, c) => {
      const query = activityQuery.parse({ before: c.req.query("before"), limit: c.req.query("limit") });
      return d.service.activity(t, query.before ?? null, query.limit);
    }),
  );
  app.post("/v1/device/enroll-link", device((t) => d.service.newEnrollLink(t)));
  app.put("/v1/device/preset", device(async (t, c) => d.service.setPreset(t, presetBody.parse(await jsonBody(c)).preset)));
  app.put("/v1/device/quick-controls/camera", device(async (t, c) => d.service.setCamera(t, offBody.parse(await jsonBody(c)).off)));
  app.put("/v1/device/quick-controls/bluetooth", device(async (t, c) => d.service.setBluetooth(t, offBody.parse(await jsonBody(c)).off)));
  app.post("/v1/device/shades-up", device(async (t, c) => d.service.startShadesUp(t, shadesUpBody.parse(await jsonBody(c)).duration)));
  app.delete("/v1/device/shades-up", device((t) => d.service.endShadesUp(t)));
  app.put(
    "/v1/device/checklist/:key",
    device(async (t, c) => d.service.setChecklist(t, checklistKey.parse(c.req.param("key")), checklistBody.parse(await jsonBody(c)).state)),
  );
  app.post("/v1/device/link-code", device((t) => d.service.linkCode(t)));
  app.put("/v1/device/custom", device(async (t, c) => {
    const body = customBody.parse(await jsonBody(c));
    return d.service.setCustom(t, body.turnedOn, body.turnedOff);
  }));
  app.post("/v1/device/level-update/agree", device(async (t, c) => d.service.agreeToLevelUpdate(t, agreeBody.parse(await jsonBody(c)).keys)));
  app.put("/v1/device/level-update/automatic", device(async (t, c) => d.service.setAutoUpdate(t, onBody.parse(await jsonBody(c)).on)));
  app.post("/v1/device/saved-setups", device(async (t, c) => d.service.saveSetup(t, savedSetupBody.parse(await jsonBody(c)).name)));
  app.post("/v1/device/saved-setups/:id/apply", device((t, c) => d.service.applySetup(t, savedSetupId(c))));
  app.delete("/v1/device/saved-setups/:id", device((t, c) => d.service.removeSetup(t, savedSetupId(c))));
  app.put("/v1/device/dns", device(async (t, c) => d.service.setDns(t, dnsBody.parse(await jsonBody(c)))));
  app.delete("/v1/device/dns", device((t) => d.service.setDns(t, null)));
  app.post("/v1/device/refresh", device((t) => d.service.refresh(t)));
  app.delete("/v1/device", device(async (t) => {
    const outcome = await d.service.remove(t);
    return outcome === null ? null : { outcome };
  }));

  /* ---------- Setup page and enrollment profile ---------- */

  app.get("/setup/:secret", async (c) => {
    const tooMany = await limited(c, "enroll", 3600, 30);
    if (tooMany) return tooMany;
    const secret = c.req.param("secret");
    const state: SetupLinkState = SETUP_SECRET.test(secret) ? await d.service.setupLink(secret) : { kind: "expired" };
    c.header(
      "content-security-policy",
      `default-src 'none'; style-src 'unsafe-inline'; script-src ${SETUP_SCRIPT_CSP}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    c.header("referrer-policy", "no-referrer");
    c.header("cache-control", "no-store");
    switch (state.kind) {
      case "ready":
        return c.html(setupPage(secret, { downloadedBefore: false, waitEndsAt: null, now: d.now() }), 200);
      case "downloadAgain":
        return c.html(setupPage(secret, { downloadedBefore: true, waitEndsAt: state.waitEndsAt, now: d.now() }), 200);
      case "done":
        return c.html(setupPageDone(), 200);
      case "expired":
        return c.html(setupPageExpired(), 404);
    }
  });

  app.get("/enroll/:secret", async (c) => {
    const tooMany = await limited(c, "enroll", 3600, 30);
    if (tooMany) return tooMany;
    const secret = c.req.param("secret");
    const xml = SETUP_SECRET.test(secret) ? await d.service.enrollmentProfile(secret) : null;
    // Not downloadable: the setup page explains why (done, expired) and what to do.
    if (!xml) return c.redirect(SETUP_SECRET.test(secret) ? `/setup/${secret}` : "/setup/expired", 303);
    return c.body(xml, 200, {
      "content-type": "application/x-apple-aspen-config",
      "content-disposition": 'attachment; filename="Phone Shade.mobileconfig"',
    });
  });

  /* ---------- MDM endpoint, proxied to NanoMDM ---------- */

  app.on(["PUT", "POST"], "/mdm", async (c) => {
    const ps = c.req.query("ps") ?? "";
    const tooMany = await limited(c, "mdm", 60, 120);
    if (tooMany) return tooMany;
    const signedBy = enrollmentIdFromSignature(c.req.header("mdm-signature"));
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(ps) || signedBy !== ps) return c.text("Forbidden", 403);
    const body = await rawBody(c, MAX_MDM_BODY);
    // The UDID inside the signed message must belong to this setup (or to no one yet), so a
    // valid identity for one setup can't speak for, or take over, another phone.
    const udid = udidOf(body);
    if (!udid || !(await d.service.mayCheckIn(ps, udid))) return c.text("Forbidden", 403);
    const upstream = await fetch(new URL(`/mdm?ps=${encodeURIComponent(ps)}`, d.nanomdmUrl), {
      method: c.req.method,
      headers: {
        "content-type": c.req.header("content-type") ?? "application/x-apple-aspen-mdm",
        "mdm-signature": c.req.header("mdm-signature")!,
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(25_000),
    });
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/xml" },
    });
  });

  /* ---------- The switch shortcut ---------- */

  // A signed shortcut file the Shortcuts app imports. Public and the same for everyone.
  app.get(SWITCH_SHORTCUT_PATH, async (c) => {
    const tooMany = await limited(c, "shortcut", 60, 60);
    if (tooMany) return tooMany;
    if (!d.switchShortcut) return c.json({ error: "not_found" }, 404);
    return c.body(new Uint8Array(d.switchShortcut), 200, {
      "content-type": "application/octet-stream",
      "content-disposition": 'attachment; filename="Phone Shade Switch.shortcut"',
      "cache-control": "public, max-age=3600",
    });
  });

  /* ---------- Website backend (service key) ---------- */

  /**
   * The website backend's door: plans, linking a phone to an account, and acting on a phone
   * by its ID (the portal, support under a grant, account deletion). One shared key, compared
   * in constant time; rate limited per address before the key is looked at. Everything here
   * goes through the same use cases, safety rules and audit log as the app's own requests.
   */
  const service = <T>(handler: (c: Context) => Promise<T | null>) => async (c: Context) => {
    const tooMany = await limited(c, "service", 60, 600);
    if (tooMany) return tooMany;
    const given = Buffer.from(/^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "");
    const expected = Buffer.from(d.serviceKey ?? "");
    if (expected.length === 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) return c.json({ error: "unauthorized" }, 401);
    const result = await handler(c);
    if (result === null) return c.json({ error: "not_found" }, 404);
    // A handler that has its own answer for a refusal gives it whole.
    return result instanceof Response ? result : c.json(result as object);
  };
  const idParam = (c: Context) => enrollmentId.parse(c.req.param("id"));
  /** After a change by ID, the full service view (the change itself returned the app's view). */
  const changed = async (id: string, state: unknown) => (state === null ? null : d.service.phone(id));

  /* ---------- Block lists: CI publishes, phones fetch ---------- */

  app.put(LIST_FILE_UPLOAD_PATH, service(async (c) => {
    const stored = await d.lists.upload(await rawBody(c, MAX_LIST_BYTES));
    return stored ?? c.json({ error: "bad_request" }, 400);
  }));
  app.put("/service/v1/filter-lists/manifest", service(async (c) => {
    const body = listManifestBody.parse(await jsonBody(c));
    const outcome = await d.lists.publish(body.manifest, body.signature);
    if (outcome !== "published" && outcome !== "unchanged") throw new ConflictError(outcome, "That manifest wasn't accepted.");
    return { outcome };
  }));
  // No token: every phone gets the same public lists, and nothing ties a fetch to a phone.
  app.get("/v1/filter-lists", async (c) => {
    const tooMany = await limited(c, "lists", 3600, 120);
    if (tooMany) return tooMany;
    const current = await d.lists.current();
    return current ? c.json(current) : c.json({ error: "not_found" }, 404);
  });
  app.get("/v1/filter-lists/files/:sha256", async (c) => {
    // Its own, roomier allowance: one refresh is up to ten files, and a whole household or
    // office shares an address.
    const tooMany = await limited(c, "list-files", 3600, 600);
    if (tooMany) return tooMany;
    const sha256 = c.req.param("sha256");
    const bytes = /^[0-9a-f]{64}$/.test(sha256) ? await d.lists.file(sha256) : null;
    if (!bytes) return c.json({ error: "not_found" }, 404);
    // Named by its own hash, so it can be cached for good.
    return c.body(new Uint8Array(bytes), 200, { "content-type": "application/octet-stream", "cache-control": "public, max-age=31536000, immutable" });
  });

  app.post("/service/v1/link-codes/redeem", service(async (c) => d.service.redeemLinkCode(linkCodeBody.parse(await jsonBody(c)).code)));
  app.get("/service/v1/enrollments/:id", service((c) => d.service.phone(idParam(c))));
  app.put("/service/v1/enrollments/:id/plan", service(async (c) => {
    const id = idParam(c);
    const body = planBody.parse(await jsonBody(c));
    return changed(id, await d.service.setPlan(id, body.tier, body.until ? new Date(body.until) : null));
  }));
  app.put("/service/v1/enrollments/:id/preset", service(async (c) => {
    const id = idParam(c);
    const body = servicePresetBody.parse(await jsonBody(c));
    return changed(id, await d.service.setPreset({ enrollmentId: id }, body.preset, body.actor));
  }));
  app.post("/service/v1/enrollments/:id/shades-up", service(async (c) => {
    const id = idParam(c);
    const body = serviceShadesUpBody.parse(await jsonBody(c));
    return changed(id, await d.service.startShadesUp({ enrollmentId: id }, body.duration, body.actor));
  }));
  app.delete("/service/v1/enrollments/:id/shades-up", service(async (c) => {
    const id = idParam(c);
    return changed(id, await d.service.endShadesUp({ enrollmentId: id }, actor.parse(c.req.query("actor") ?? "you")));
  }));
  app.get("/service/v1/enrollments/:id/activity", service((c) => {
    const query = activityQuery.parse({ before: c.req.query("before"), limit: c.req.query("limit") });
    return d.service.activity({ enrollmentId: idParam(c) }, query.before ?? null, query.limit);
  }));
  app.delete("/service/v1/enrollments/:id", service(async (c) => {
    const outcome = await d.service.remove({ enrollmentId: idParam(c) });
    return outcome === null ? null : { outcome };
  }));

  /* ---------- NanoMDM webhook ---------- */

  app.post("/internal/mdm-events", async (c) => {
    const body = await rawBody(c, MAX_MDM_BODY);
    const expected = createHmac("sha256", d.webhookHmacKey).update(body).digest();
    const given = Buffer.from(c.req.header("x-hmac-signature") ?? "", "base64");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return c.text("Forbidden", 403);
    const event = toMdmEvent(webhookEvent.parse(JSON.parse(body.toString("utf8"))));
    if (event) await d.service.handleEvent(event);
    return c.text("ok");
  });

  /* ---------- Health ---------- */

  app.get("/healthz", async (c) => {
    const ok = await d.healthy();
    return c.json({ ok }, ok ? 200 : 503);
  });

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}

function toMdmEvent(ev: z.infer<typeof webhookEvent>): MdmEvent | null {
  const topic = ev.topic.replace(/^mdm\./, "");
  if (ev.checkin_event && (topic === "Authenticate" || topic === "TokenUpdate" || topic === "CheckOut")) {
    const udid = ev.checkin_event.udid;
    if (!udid) return null;
    return {
      kind: "checkin",
      topic,
      udid,
      enrollmentId: ev.checkin_event.url_params?.["ps"] ?? null,
      raw: Buffer.from(ev.checkin_event.raw_payload, "base64"),
    };
  }
  if (topic === "Connect" && ev.acknowledge_event?.udid) {
    return { kind: "report", udid: ev.acknowledge_event.udid, raw: Buffer.from(ev.acknowledge_event.raw_payload, "base64") };
  }
  return null;
}

function udidOf(body: Buffer): string | null {
  try {
    const udid = parsePlistXml(body.toString("utf8"))["UDID"];
    return typeof udid === "string" && /^[A-Za-z0-9-]{8,64}$/.test(udid) ? udid : null;
  } catch {
    return null;
  }
}

class BodyTooLarge extends Error {
  override name = "BodyTooLarge";
}

async function rawBody(c: Context, max: number): Promise<Buffer> {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > max) throw new BodyTooLarge();
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.length > max) throw new BodyTooLarge();
  return buf;
}

async function jsonBody(c: Context): Promise<unknown> {
  const buf = await rawBody(c, MAX_JSON_BODY);
  return JSON.parse(buf.toString("utf8") || "{}");
}

/**
 * Railway's edge appends the real client address last; anything earlier came from the
 * client and is ignored. The API is served straight from Railway's edge in every
 * environment (DECISIONS §26), so the last hop is always the client. IPv6 clients are
 * counted per /64, since one connection usually owns a whole /64.
 */
export function clientIp(c: Context): string {
  const last = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(last)) return last;
  if (/^[0-9a-fA-F:]+$/.test(last) && last.includes(":")) return ipv6Prefix64(last);
  return "unknown";
}

function ipv6Prefix64(addr: string): string {
  const [head = "", tail = ""] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Method and the first path segments, never an enrollment link or other secret. */
function routeLabel(c: Context): string {
  const parts = new URL(c.req.url).pathname.split("/");
  return `${c.req.method} ${parts.slice(0, parts[1] === "v1" ? 3 : 2).join("/")}`;
}
