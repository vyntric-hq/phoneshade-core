import { createHmac, timingSafeEqual } from "node:crypto";
import { PRESET_IDS } from "@phoneshade/catalog";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { parsePlistXml } from "@phoneshade/profile-engine";
import { z } from "zod";
import { ConflictError, type DeviceService, type MdmEvent, type SetupLinkState } from "../app/device-service.js";
import type { Sql } from "../db.js";
import { enrollmentIdFromSignature } from "../mdm/signature.js";
import { SETUP_SCRIPT_CSP, setupPage, setupPageExpired, setupPageDone } from "./setup-page.js";
import { hit } from "../store/rate-limits.js";

export interface HttpDeps {
  service: DeviceService;
  sql: Sql;
  nanomdmUrl: string;
  webhookHmacKey: string;
  healthy: () => Promise<boolean>;
  now: () => Date;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

const MAX_MDM_BODY = 4 * 1024 * 1024;
const MAX_JSON_BODY = 16 * 1024;
/** A setup link's secret: 24 random bytes, base64url. */
const SETUP_SECRET = /^[A-Za-z0-9_-]{32}$/;

const presetBody = z.object({ preset: z.enum(PRESET_IDS) }).strict();
const offBody = z.object({ off: z.boolean() }).strict();
const shadesUpBody = z.object({ duration: z.enum(["15m", "1h", "untilResumed"]) }).strict();
const checklistBody = z.object({ state: z.enum(["todo", "done", "skipped", "later"]) }).strict();
const activityQuery = z.object({ before: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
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
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "no-referrer");
  });

  // Enforced while the body streams in, not after: a chunked upload can't exceed these.
  const tooLarge = (c: Context) => c.json({ error: "too_large" }, 413);
  app.use("/mdm", bodyLimit({ maxSize: MAX_MDM_BODY, onError: tooLarge }));
  app.use("/internal/*", bodyLimit({ maxSize: MAX_MDM_BODY, onError: tooLarge }));
  app.use("/v1/*", bodyLimit({ maxSize: MAX_JSON_BODY, onError: tooLarge }));

  app.onError((err, c) => {
    if (err instanceof ConflictError) return c.json({ error: err.code, message: err.message }, 409);
    if (err instanceof z.ZodError || err instanceof SyntaxError) return c.json({ error: "bad_request" }, 400);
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
