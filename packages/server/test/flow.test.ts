import forge from "node-forge";
import { assertEnrollmentProfileSafe, isDict, parsePlistXml, type PlistData, type SafeCommand } from "@phoneshade/profile-engine";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "../src/db.js";
import { SETUP_SCRIPT_CSP } from "../src/http/setup-page.js";
import { startWorker } from "../src/worker.js";
// Test assertions walk loosely typed JSON replies.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { DEVICE_CA, freshDatabase, phoneSignature, makeApp, plistBody, SERVICE_KEY, signedWebhook, TEST_DB } from "./harness.js";

const UDID = "00008140-000A1B2C3D4E001E";

describe.skipIf(!TEST_DB)("a phone's life with Phone Shade, through the HTTP API", () => {
  let sql: Sql;
  let h: ReturnType<typeof makeApp>;

  beforeEach(async () => {
    sql = await freshDatabase();
    h = makeApp(sql);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 1 });
  });

  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await h.app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> };
  };

  const event = (topic: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    h.app.request("/internal/mdm-events", signedWebhook({ topic, created_at: new Date().toISOString(), ...extra, ...payload }));

  const checkin = (topic: string, ps: string, raw: Record<string, unknown> = {}) =>
    event(`mdm.${topic}`, { checkin_event: { udid: UDID, raw_payload: plistBody({ MessageType: topic, UDID: UDID, ...raw }), url_params: { ps } } });

  const reply = (cmd: SafeCommand, status = "Acknowledged", body: Record<string, unknown> = {}) =>
    event("mdm.Connect", { acknowledge_event: { udid: UDID, status, raw_payload: plistBody({ CommandUUID: cmd.uuid, Status: status, UDID, ...body }) } });

  /** The setup page's Download button: the page is /setup/{secret}, the download /enroll/{secret}. */
  const downloadPath = (setupUrl: string) => new URL(setupUrl).pathname.replace(/^\/setup\//, "/enroll/");

  /** Sets up a phone and acknowledges everything it was sent. Returns the app's token. */
  async function enrolledPhone(preset = "enhanced") {
    const created = await call("POST", "/v1/devices", undefined, { preset });
    expect(created.status).toBe(201);
    const token = created.json["deviceToken"] as string;
    const enrollUrl = created.json["state"].enrollment.enrollUrl as string;
    const profile = await h.app.request(downloadPath(enrollUrl));
    expect(profile.headers.get("content-type")).toBe("application/x-apple-aspen-config");
    const xml = await profile.text();
    const mdm = (parsePlistXml(xml)["PayloadContent"] as Record<string, unknown>[]).find((p) => p["PayloadType"] === "com.apple.mdm")!;
    const ps = new URL(mdm["ServerURL"] as string).searchParams.get("ps")!;
    await checkin("Authenticate", ps, { OSVersion: "26.2", ProductName: "iPhone17,1" });
    await checkin("TokenUpdate", ps);
    return { token, ps, xml };
  }

  async function ackAll(extra: (c: SafeCommand) => Record<string, unknown> = () => ({})) {
    for (const c of h.mdm.take()) await reply(c, "Acknowledged", extra(c));
  }

  it("serves a safe enrollment profile with a working identity", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    expect(created.json["state"].protection).toBe("waiting");
    const path = downloadPath(created.json["state"].enrollment.enrollUrl);
    const xml = await (await h.app.request(path)).text();
    expect(() => assertEnrollmentProfileSafe(xml)).not.toThrow();

    const p = parsePlistXml(xml);
    const identity = (p["PayloadContent"] as Record<string, unknown>[]).find((x) => x["PayloadType"] === "com.apple.security.pkcs12")!;
    const der = Buffer.from((identity["PayloadContent"] as PlistData).bytes).toString("binary");
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), identity["Password"] as string);
    const cert = p12.getBags({ bagType: forge.pki.oids["certBag"]! })[forge.pki.oids["certBag"]!]![0]!.cert!;
    expect(DEVICE_CA.cert.verify(cert)).toBe(true);
    const mdm = (p["PayloadContent"] as Record<string, unknown>[]).find((x) => x["PayloadType"] === "com.apple.mdm")!;
    expect(new URL(mdm["ServerURL"] as string).searchParams.get("ps")).toBe(cert.subject.getField("CN").value);
    // NanoMDM (Go) refuses a certificate whose PrintableString names hold characters outside
    // that type's set, such as the "_" in enrollment IDs. Every name must be valid as encoded.
    const PRINTABLE = /^[A-Za-z0-9 '()+,\-./:=?]*$/;
    for (const a of [...cert.subject.attributes, ...cert.issuer.attributes]) {
      if ((a.valueTagClass as unknown as number) === forge.asn1.Type.PRINTABLESTRING) expect(a.value).toMatch(PRINTABLE);
    }

    const unknown = await h.app.request("/enroll/not-a-real-link-not-a-real-link00");
    expect(unknown.status).toBe(303);
    expect((await h.app.request(unknown.headers.get("location")!)).status).toBe(404);
  });

  it("enrolls, installs the preset, and reports it applied once the phone confirms", async () => {
    const { token } = await enrolledPhone("enhanced");
    const sent = h.mdm.sent.map((s) => s.command);
    expect(sent.map((c) => c.requestType).sort()).toEqual(["DeviceInformation", "InstallProfile", "InstallProfile", "ProfileList", "SecurityInfo"]);
    expect(sent.filter((c) => c.requestType === "InstallProfile").map((c) => c.identifier).sort()).toEqual(["app.phoneshade.controls", "app.phoneshade.filter"]);
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("applying");

    await ackAll((c) =>
      c.requestType === "DeviceInformation"
        ? { QueryResponses: { OSVersion: "26.2", ProductName: "iPhone17,1", IsSupervised: false, IsActivationLockEnabled: true } }
        : c.requestType === "SecurityInfo"
          ? { SecurityInfo: { PasscodePresent: true } }
          : {},
    );
    const state = (await call("GET", "/v1/device", token)).json;
    expect(state["protection"]).toBe("applied");
    expect(state["enrollment"]).toMatchObject({ status: "active", supervised: false, osVersion: "26.2", enrollUrl: null });
    const passcode = state["checklist"].find((c: any) => c.key === "manual.protection.passcodeSet");
    expect(passcode).toEqual({ key: "manual.protection.passcodeSet", state: "done", check: "confirmed" });
    expect(state["items"].skipped.some((s: any) => s.reason === "needs_supervision")).toBe(true);
    expect(state["activity"].map((a: any) => a.action)).toContain("setup.finished");
  });

  it("confirms the newest iOS itself, says when one is waiting, and asks only when Apple's list is unknown", async () => {
    const { token } = await enrolledPhone("enhanced");
    const latestIos = async () => (await call("GET", "/v1/device", token)).json["checklist"].find((c: any) => c.key === "manual.protection.latestIos");
    expect(await latestIos()).toMatchObject({ state: "todo", check: "selfReported" });

    h.feed.list = [
      { version: "26.2", devices: ["iPhone17,1"] },
      { version: "26.1", devices: ["iPhone17,1"] },
      { version: "27.0", devices: ["iPhone18,1"] },
    ];
    await h.releases.refresh();
    expect(await latestIos()).toEqual({ key: "manual.protection.latestIos", state: "done", check: "confirmed" });

    h.feed.list = [...h.feed.list, { version: "26.3", devices: ["iPhone17,1"] }];
    await h.releases.refresh();
    expect(await latestIos()).toMatchObject({ state: "todo", check: "notYet" });
  });

  it("pages through the whole history, newest first, and refuses a bad cursor", async () => {
    const { token } = await enrolledPhone("enhanced");
    for (const off of [true, false, true, false]) await call("PUT", "/v1/device/quick-controls/camera", token, { off });
    const first = (await call("GET", "/v1/device/activity?limit=3", token)).json;
    expect(first["entries"].map((a: any) => a.action)).toEqual(["camera.on", "camera.off", "camera.on"]);
    expect(first["next"]).toMatch(/^\d+$/);
    const seen = [...first["entries"]];
    for (let next = first["next"]; next; ) {
      const page = (await call("GET", `/v1/device/activity?limit=3&before=${next}`, token)).json;
      seen.push(...page["entries"]);
      next = page["next"];
    }
    expect(seen.map((a: any) => a.action)).toContain("setup.started");
    expect(new Set(seen.map((a: any) => `${a.at}${a.action}`)).size).toBeGreaterThanOrEqual(5);
    expect((await call("GET", "/v1/device/activity?before=abc", token)).status).toBe(400);
    expect((await call("GET", "/v1/device/activity", "wrong-token")).status).toBe(401);
  });

  it("an item the phone says is no longer true is asked again, even if it was marked done", async () => {
    const { token } = await enrolledPhone("enhanced");
    expect((await call("PUT", "/v1/device/checklist/manual.protection.latestIos", token, { state: "done" })).status).toBeLessThan(300);
    h.feed.list = [{ version: "26.3", devices: ["iPhone17,1"] }];
    await h.releases.refresh();
    const item = (await call("GET", "/v1/device", token)).json["checklist"].find((c: any) => c.key === "manual.protection.latestIos");
    expect(item).toEqual({ key: "manual.protection.latestIos", state: "todo", check: "notYet" });
  });

  it("switching presets resends only the settings profile; resending the same preset sends nothing", async () => {
    const { token } = await enrolledPhone("basic");
    await ackAll();
    await call("PUT", "/v1/device/preset", token, { preset: "basic" });
    expect(h.mdm.take()).toEqual([]);
    await call("PUT", "/v1/device/preset", token, { preset: "maximum" });
    const sent = h.mdm.take();
    expect(sent.map((c) => c.identifier).sort()).toEqual(["app.phoneshade.controls", "app.phoneshade.filter"]);
    expect((await call("GET", "/v1/device", token)).json["preset"]).toBe("maximum");
  });

  it("turns the camera off and on with one profile change each time", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const off = await call("PUT", "/v1/device/quick-controls/camera", token, { off: true });
    expect(off.json["quickControls"].camera.off).toBe(true);
    const [cmd] = h.mdm.take();
    expect(cmd!.identifier).toBe("app.phoneshade.controls");
    const inner = Buffer.from(((parsePlistXml(cmd!.xml)["Command"] as any)["Payload"] as PlistData).bytes).toString();
    expect(inner).toContain("<key>allowCamera</key>\n\t\t\t<false/>");
    await reply(cmd!);
    await call("PUT", "/v1/device/quick-controls/camera", token, { off: false });
    const [back] = h.mdm.take();
    expect(Buffer.from(((parsePlistXml(back!.xml)["Command"] as any)["Payload"] as PlistData).bytes).toString()).not.toContain("allowCamera");
  });

  it("Shades Up removes everything, and the timer puts it all back when time is up", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const up = await call("POST", "/v1/device/shades-up", token, { duration: "15m" });
    expect(up.json["shadesUp"].until).toBe("2026-12-08T15:15:00.000Z");
    const removals = h.mdm.take();
    expect(removals.map((c) => c.requestType)).toEqual(["RemoveProfile", "RemoveProfile"]);
    for (const c of removals) await reply(c);
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("paused");

    // Two workers, as on two replicas: the timer runs exactly once.
    h.clock.advance(16 * 60_000);
    const log = () => {};
    const stops = [startWorker({ sql, service: h.service, now: h.clock.now, log }), startWorker({ sql, service: h.service, now: h.clock.now, log })];
    await new Promise((r) => setTimeout(r, 400));
    await Promise.all(stops.map((s) => s()));
    const reinstalls = h.mdm.take();
    expect(reinstalls.map((c) => c.identifier).sort()).toEqual(["app.phoneshade.controls", "app.phoneshade.filter"]);
    const state = (await call("GET", "/v1/device", token)).json;
    expect(state["shadesUp"]).toBeNull();
    expect(state["activity"][0]).toMatchObject({ actor: "phone-shade", action: "shadesUp.ended" });
  });

  it("'until I turn it back on' has no timer and ends only when asked", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    await call("POST", "/v1/device/shades-up", token, { duration: "untilResumed" });
    h.mdm.take();
    const [timer] = await sql`SELECT * FROM shade.timers WHERE kind = 'shades-down'`;
    expect(timer).toBeUndefined();
    const down = await call("DELETE", "/v1/device/shades-up", token);
    expect(down.json["shadesUp"]).toBeNull();
    expect(h.mdm.take().map((c) => c.requestType)).toEqual(["InstallProfile", "InstallProfile"]);
  });

  it("lists items as applied only once the phone confirms them", async () => {
    const { token } = await enrolledPhone();
    expect((await call("GET", "/v1/device", token)).json["items"].applied).toEqual([]);
    await ackAll((c) => (c.requestType === "ProfileList" ? { ProfileList: [] } : {}));
    const applied = (await call("GET", "/v1/device", token)).json["items"].applied as string[];
    expect(applied).toContain("filter.trackers");
  });

  it("a phone set up with advanced setup is told once that Activation Lock may be used", async () => {
    const { token } = await enrolledPhone();
    const supervised = (c: SafeCommand) =>
      c.requestType === "DeviceInformation" ? { QueryResponses: { OSVersion: "27.2", IsSupervised: true, IsActivationLockEnabled: false } } : c.requestType === "ProfileList" ? { ProfileList: [] } : {};
    await ackAll(supervised);
    // What a supervised phone gets next: its settings again, and the one new command.
    const next = h.mdm.take();
    const allow = next.filter((c) => c.identifier === "activation-lock.allow");
    for (const c of next.filter((c) => c.identifier !== "activation-lock.allow")) await reply(c, "Acknowledged", supervised(c));
    expect(allow).toHaveLength(1);
    expect(allow[0]!.xml).toContain("ActivationLockAllowedWhileSupervised");
    // Find My switched on before the phone has accepted this would come on without
    // Activation Lock, so that step is held back until the phone has said yes.
    const findMy = async () => ((await call("GET", "/v1/device", token)).json["checklist"] as { key: string; hold?: string }[]).find((c) => c.key === "manual.protection.findMy")!;
    expect((await findMy()).hold).toBe("preparing");
    await reply(allow[0]!, "Acknowledged", {});
    expect((await findMy()).hold).toBeUndefined();

    // The phone checks in again and says the same: nothing is sent twice.
    await call("POST", "/v1/device/refresh", token);
    await ackAll(supervised);
    await ackAll(supervised);
    expect(h.mdm.take().filter((c) => c.identifier === "activation-lock.allow")).toHaveLength(0);
  });

  it("a phone that refuses it is told apart from one still getting ready", async () => {
    const { token } = await enrolledPhone();
    const supervised = (c: SafeCommand) =>
      c.requestType === "DeviceInformation" ? { QueryResponses: { OSVersion: "27.2", IsSupervised: true, IsActivationLockEnabled: false } } : c.requestType === "ProfileList" ? { ProfileList: [] } : {};
    await ackAll(supervised);
    const next = h.mdm.take();
    for (const c of next.filter((c) => c.identifier !== "activation-lock.allow")) await reply(c, "Acknowledged", supervised(c));
    await reply(next.find((c) => c.identifier === "activation-lock.allow")!, "Error", { ErrorChain: [{ ErrorCode: 1, USEnglishDescription: "No." }] });
    const state = (await call("GET", "/v1/device", token)).json;
    expect((state["checklist"] as { key: string; hold?: string }[]).find((c) => c.key === "manual.protection.findMy")!.hold).toBe("refused");
    expect((state["activity"] as { action: string }[]).some((a) => a.action === "activation-lock.refused")).toBe(true);
    // Not asked again on the very next check-in.
    await call("POST", "/v1/device/refresh", token);
    await ackAll(supervised);
    expect(h.mdm.take().filter((c) => c.identifier === "activation-lock.allow")).toHaveLength(0);
  });

  it("a phone that was not set up that way is never sent it, and its Find My step is never held", async () => {
    const { token } = await enrolledPhone();
    await ackAll((c) => (c.requestType === "DeviceInformation" ? { QueryResponses: { OSVersion: "27.2", IsSupervised: false } } : c.requestType === "ProfileList" ? { ProfileList: [] } : {}));
    await ackAll();
    expect(h.mdm.take().filter((c) => c.identifier === "activation-lock.allow")).toHaveLength(0);
    const checklist = (await call("GET", "/v1/device", token)).json["checklist"] as { key: string; hold?: string }[];
    expect(checklist.some((c) => c.hold !== undefined)).toBe(false);
  });

  it("a refused Bluetooth switch puts the control back as the phone left it", async () => {
    const { token } = await enrolledPhone();
    await ackAll((c) =>
      c.requestType === "DeviceInformation" ? { QueryResponses: { OSVersion: "26.2", IsSupervised: true } } : c.requestType === "ProfileList" ? { ProfileList: [] } : {},
    );
    h.mdm.take();
    expect((await call("PUT", "/v1/device/quick-controls/bluetooth", token, { off: true })).json["quickControls"].bluetooth.off).toBe(true);
    const [cmd] = h.mdm.take().filter((c) => c.requestType === "Settings");
    await reply(cmd!, "Error", { ErrorChain: [{ ErrorCode: 1, USEnglishDescription: "No." }] });
    expect((await call("GET", "/v1/device", token)).json["quickControls"].bluetooth.off).toBe(false);
  });

  it("a profile list asked for before an install doesn't undo that install's confirmation", async () => {
    const { token } = await enrolledPhone();
    await ackAll((c) => (c.requestType === "ProfileList" ? { ProfileList: [] } : {}));
    await call("POST", "/v1/device/refresh", token);
    const list = h.mdm.take().find((c) => c.requestType === "ProfileList")!;
    await sql`UPDATE shade.commands SET created_at = now() - interval '1 minute' WHERE uuid = ${list.uuid}`;
    // The list (sent earlier) arrives late and doesn't show profiles confirmed since.
    await reply(list, "Acknowledged", { ProfileList: [] });
    expect(h.mdm.take().filter((c) => c.requestType === "InstallProfile")).toEqual([]);
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("applied");
  });

  it("explains instead of sending when Bluetooth can't be switched on this phone", async () => {
    const { token } = await enrolledPhone();
    const res = await call("PUT", "/v1/device/quick-controls/bluetooth", token, { off: true });
    expect(res.status).toBe(409);
    expect(res.json["error"]).toBe("needs_supervision");
  });

  it("a refused profile is reported, not resent in a loop, and retried by the next drift check", async () => {
    const { token } = await enrolledPhone();
    for (const c of h.mdm.take()) {
      await reply(c, c.identifier === "app.phoneshade.filter" ? "Error" : "Acknowledged", c.identifier === "app.phoneshade.filter" ? { ErrorChain: [{ ErrorCode: 4001, USEnglishDescription: "The app isn't installed." }] } : {});
    }
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("attention");
    await call("PUT", "/v1/device/preset", token, { preset: "enhanced" });
    expect(h.mdm.take()).toEqual([]);
    await call("POST", "/v1/device/refresh", token);
    const asked = h.mdm.take();
    const list = asked.find((c) => c.requestType === "ProfileList")!;
    await reply(list, "Acknowledged", { ProfileList: [] });
    expect(h.mdm.take().map((c) => c.identifier).sort()).toEqual(["app.phoneshade.controls", "app.phoneshade.filter"]);
  });

  /* ---------- Plans and the website backend's door ---------- */

  const service = async (method: string, path: string, body?: unknown, key: string | null = SERVICE_KEY) => {
    const res = await h.app.request(`/service/v1${path}`, {
      method,
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> };
  };

  const runWorker = async () => {
    const stop = startWorker({ sql, service: h.service, now: h.clock.now, log: () => {} });
    await new Promise((r) => setTimeout(r, 400));
    await stop();
  };

  /** Links the app's phone the way the website does, and returns its enrollment ID. */
  const linked = async (token: string) => {
    const code = (await call("POST", "/v1/device/link-code", token)).json["code"];
    return (await service("POST", "/link-codes/redeem", { code })).json;
  };

  it("a new phone starts a seven-day trial, and when it runs out everything is lifted by itself", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const state = (await call("GET", "/v1/device", token)).json;
    expect(state["plan"]).toEqual({ tier: "trial", until: "2026-12-15T15:00:00.000Z" });
    expect(state["protection"]).toBe("applied");

    h.clock.advance(7 * 24 * 60 * 60_000 + 1000);
    await runWorker();
    const removals = h.mdm.take().filter((c) => c.requestType === "RemoveProfile");
    expect(removals).toHaveLength(2);
    for (const c of removals) await reply(c);
    const ended = (await call("GET", "/v1/device", token)).json;
    expect(ended["plan"]).toEqual({ tier: "ended", until: null });
    expect(ended["protection"]).toBe("ended");
    expect(ended["items"].applied).toEqual([]);
    expect(ended["activity"].map((a: any) => a.action)).toContain("plan.ended");
  });

  it("two weeks after a plan ends Phone Shade takes itself off the phone, unless a plan came back first", async () => {
    const gone = await enrolledPhone();
    await ackAll();
    h.clock.advance(7 * 24 * 60 * 60_000 + 1000);
    await runWorker();
    for (const c of h.mdm.take()) await reply(c);
    expect((await call("GET", "/v1/device", gone.token)).json["protection"]).toBe("ended");

    // Thirteen days on: still set up, nothing asked of the phone but its routine report.
    h.clock.advance(13 * 24 * 60 * 60_000);
    await runWorker();
    expect(h.mdm.take().filter((c) => c.requestType === "RemoveProfile")).toEqual([]);

    h.clock.advance(2 * 24 * 60 * 60_000);
    await runWorker();
    const removal = h.mdm.take().filter((c) => c.requestType === "RemoveProfile");
    expect(removal).toHaveLength(1);
    expect(removal[0]!.identifier).toBe("app.phoneshade.enrollment");
    await reply(removal[0]!);
    const state = (await call("GET", "/v1/device", gone.token)).json;
    expect(state["enrollment"].status).toBe("removed");
    expect(state["activity"].map((a: any) => a.action)).toEqual(expect.arrayContaining(["removal.planEnded", "removal.finished"]));
  });

  it("a plan that comes back within the two weeks keeps the phone set up", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const code = (await call("POST", "/v1/device/link-code", token)).json["code"] as string;
    const id = (await service("POST", "/link-codes/redeem", { code })).json["enrollmentId"];
    await service("PUT", `/enrollments/${id}/plan`, { tier: "ended", until: null });
    for (const c of h.mdm.take()) await reply(c);
    h.clock.advance(5 * 24 * 60 * 60_000);
    await service("PUT", `/enrollments/${id}/plan`, { tier: "pro", until: null });
    for (const c of h.mdm.take()) await reply(c);
    h.clock.advance(30 * 24 * 60 * 60_000);
    await runWorker();
    expect(h.mdm.take().filter((c) => c.identifier === "app.phoneshade.enrollment")).toEqual([]);
    expect((await call("GET", "/v1/device", token)).json["enrollment"].status).toBe("active");
  });

  it("the website backend links a phone with a one-use code, sets its plan, and an ended plan comes back on payment", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const code = (await call("POST", "/v1/device/link-code", token)).json["code"] as string;
    const first = await service("POST", "/link-codes/redeem", { code });
    expect(first.status).toBe(200);
    expect(first.json["enrollmentId"]).toMatch(/^e_/);
    expect(first.json["phoneHash"]).toMatch(/^[a-f0-9]{64}$/);
    expect(first.json["phoneHash"]).not.toContain(UDID);
    expect((await service("POST", "/link-codes/redeem", { code })).status).toBe(404);
    const id = first.json["enrollmentId"];

    const ended = await service("PUT", `/enrollments/${id}/plan`, { tier: "ended", until: null });
    expect(ended.json["state"].protection).toMatch(/applying|ended/);
    for (const c of h.mdm.take()) await reply(c);
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("ended");

    const paid = await service("PUT", `/enrollments/${id}/plan`, { tier: "starter", until: "2027-01-08T15:00:00.000Z" });
    expect(paid.json["state"].plan).toEqual({ tier: "starter", until: "2027-01-08T15:00:00.000Z" });
    expect(h.mdm.take().filter((c) => c.requestType === "InstallProfile")).toHaveLength(2);
    // Repeating the same plan changes nothing and sends nothing.
    await service("PUT", `/enrollments/${id}/plan`, { tier: "starter", until: "2027-01-08T15:00:00.000Z" });
    expect(h.mdm.take()).toHaveLength(0);
    expect((await service("GET", `/enrollments/${id}/activity?limit=5`)).json["entries"][0].action).toBe("plan.changed");
  });

  it("serves the switch shortcut and tells the app where it is", async () => {
    const { token } = await enrolledPhone();
    const controls = (await call("GET", "/v1/device", token)).json["quickControls"];
    expect(controls.switchShortcutVersion).toBe(3);
    const url = controls.switchShortcut as string;
    const res = await h.app.request(new URL(url).pathname);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("Phone Shade Switch.shortcut");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("signed-shortcut-bytes");
  });

  it("a link code expires after five minutes", async () => {
    const { token } = await enrolledPhone();
    const code = (await call("POST", "/v1/device/link-code", token)).json["code"];
    h.clock.advance(5 * 60_000 + 1);
    expect((await service("POST", "/link-codes/redeem", { code })).status).toBe(404);
  });

  it("the service door refuses a missing or wrong key, and is shut entirely when no key is configured", async () => {
    const { token } = await enrolledPhone();
    const { enrollmentId } = await linked(token);
    for (const key of [null, "wrong", `${SERVICE_KEY}x`, token]) {
      expect((await service("GET", `/enrollments/${enrollmentId}`, undefined, key)).status).toBe(401);
      expect((await service("PUT", `/enrollments/${enrollmentId}/plan`, { tier: "pro", until: null }, key)).status).toBe(401);
    }
    // The app's own token never opens it, and the service key never works as a device token.
    expect((await call("GET", "/v1/device", SERVICE_KEY)).status).toBe(401);
    expect((await service("GET", "/enrollments/e_doesnotexist0000")).status).toBe(404);
    expect((await service("PUT", `/enrollments/${enrollmentId}/plan`, { tier: "gold", until: null })).status).toBe(400);
  });

  it("one trial per phone: setting the same phone up again continues or ends it, never restarts it", async () => {
    const first = await enrolledPhone();
    await ackAll();
    h.clock.advance(3 * 24 * 60 * 60_000);
    await checkin("CheckOut", first.ps);

    const second = await enrolledPhone();
    expect((await call("GET", "/v1/device", second.token)).json["plan"]).toEqual({ tier: "trial", until: "2026-12-15T15:00:00.000Z" });
    await ackAll();
    h.clock.advance(5 * 24 * 60 * 60_000);
    await runWorker();
    h.mdm.take();
    await checkin("CheckOut", second.ps);

    const third = await enrolledPhone();
    const state = (await call("GET", "/v1/device", third.token)).json;
    expect(state["plan"]).toEqual({ tier: "ended", until: null });
    expect(h.mdm.take().filter((c) => c.requestType === "InstallProfile")).toHaveLength(0);
  });

  it("the portal and support act on a phone by ID, and the activity says who did it", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    const { enrollmentId: id } = await linked(token);
    expect((await service("PUT", `/enrollments/${id}/preset`, { preset: "maximum", actor: "support" })).json["state"].preset).toBe("maximum");
    expect((await service("POST", `/enrollments/${id}/shades-up`, { duration: "untilResumed", actor: "support" })).json["state"].shadesUp).not.toBeNull();
    expect((await service("DELETE", `/enrollments/${id}/shades-up?actor=support`)).json["state"].shadesUp).toBeNull();
    const activity = (await call("GET", "/v1/device", token)).json["activity"];
    expect(activity.slice(0, 3).map((a: any) => [a.actor, a.action])).toEqual([["support", "shadesUp.ended"], ["support", "shadesUp.started"], ["support", "preset.changed"]]);
    expect((await service("PUT", `/enrollments/${id}/preset`, { preset: "maximum", actor: "phone-shade" })).status).toBe(400);

    expect((await service("DELETE", `/enrollments/${id}`)).json).toEqual({ outcome: "removing" });
    expect(h.mdm.take().some((c) => c.requestType === "RemoveProfile" && c.identifier === "app.phoneshade.enrollment")).toBe(true);
  });

  it("a plan that loses the Bluetooth switch turns Bluetooth back on first", async () => {
    const { token } = await enrolledPhone();
    await ackAll((c) => (c.requestType === "DeviceInformation" ? { QueryResponses: { OSVersion: "26.2", IsSupervised: true } } : {}));
    await ackAll();
    expect((await call("PUT", "/v1/device/quick-controls/bluetooth", token, { off: true })).json["quickControls"].bluetooth).toEqual({ off: true, switchable: true });
    await ackAll();
    const { enrollmentId: id } = await linked(token);
    const state = (await service("PUT", `/enrollments/${id}/plan`, { tier: "ended", until: null })).json["state"];
    expect(state.quickControls.bluetooth).toEqual({ off: false, switchable: false });
    expect(h.mdm.take().some((c) => c.requestType === "Settings")).toBe(true);
  });

  it("the plans migration puts phones that were already set up into the one-trial record", async () => {
    const { ps } = await enrolledPhone();
    await sql`DELETE FROM shade.trials`;
    // The migration's own statement, but stamped with the test clock: the database's now()
    // drifts away from it as real days pass.
    await sql.unsafe(`INSERT INTO shade.trials (phone_hash, started_at)
      SELECT encode(sha256(convert_to('phoneshade:phone:' || udid, 'UTF8')), 'hex'), $1 FROM shade.enrollments WHERE udid IS NOT NULL`, [h.clock.now()]);
    h.clock.advance(8 * 24 * 60 * 60_000);
    await checkin("CheckOut", ps);
    const again = await enrolledPhone();
    expect((await call("GET", "/v1/device", again.token)).json["plan"].tier).toBe("ended");
  });

  it("own switches and an own lookup service are Pro: used on Pro and the trial, refused and ignored on Starter", async () => {
    const { token } = await enrolledPhone("basic");
    await ackAll();
    const custom = h.catalog.entries.filter((e) => e.customizable && e.enforcement.kind === "profile" && !e.needsSupervision);
    const extra = custom.find((e) => !e.presets.includes("basic"))!;
    const on = await call("PUT", "/v1/device/custom", token, { turnedOn: [extra.key], turnedOff: [] });
    expect(on.json["custom"]).toEqual({ turnedOn: [extra.key], turnedOff: [] });
    expect(h.mdm.take().map((c) => c.identifier)).toEqual(["app.phoneshade.controls"]);
    expect((await call("PUT", "/v1/device/custom", token, { turnedOn: ["made.up"], turnedOff: [] })).status).toBe(400);
    expect((await call("PUT", "/v1/device/custom", token, { turnedOn: [extra.key], turnedOff: [extra.key] })).status).toBe(400);

    const dns = await call("PUT", "/v1/device/dns", token, { provider: "nextdns", input: "https://dns.nextdns.io/abc123" });
    expect(dns.json["dns"]).toEqual({ provider: "nextdns" });
    expect(dns.json["items"].skipped.some((s: any) => s.reason === "own_dns_service")).toBe(true);
    const sent = h.mdm.take();
    expect(sent.some((c) => c.requestType === "InstallProfile" && c.identifier === "app.phoneshade.dns")).toBe(true);
    for (const c of sent) await reply(c);
    const bad = await call("PUT", "/v1/device/dns", token, { provider: "nextdns", input: "https://evil.example/abc123" });
    expect(bad.status).toBe(400);
    expect(bad.json["error"]).toBe("invalid_input");

    // Down to Starter: the choices are kept but no longer applied, and can't be changed.
    const { enrollmentId: id } = await linked(token);
    await service("PUT", `/enrollments/${id}/plan`, { tier: "starter", until: null });
    const after = h.mdm.take();
    expect(after.some((c) => c.requestType === "RemoveProfile" && c.identifier === "app.phoneshade.dns")).toBe(true);
    expect(after.some((c) => c.requestType === "InstallProfile" && c.identifier === "app.phoneshade.filter")).toBe(true);
    const refused = await call("PUT", "/v1/device/custom", token, { turnedOn: [], turnedOff: [] });
    expect(refused.status).toBe(409);
    expect(refused.json["error"]).toBe("needs_pro");
    expect((await call("DELETE", "/v1/device/dns", token)).json["dns"]).toBeNull();
  });

  it("removal from Settings is recorded, and NanoMDM's copy of the phone is deleted", async () => {
    const { token, ps } = await enrolledPhone();
    await ackAll();
    await sql`INSERT INTO public.devices (id, authenticate, authenticate_at, serial_number) VALUES (${UDID}, 'x', now(), 'SERIAL123')`;
    const [stored] = await sql`SELECT serial_number, authenticate FROM public.devices WHERE id = ${UDID}`;
    expect(stored).toEqual({ serialNumber: null, authenticate: "redacted" });
    await checkin("CheckOut", ps);
    const state = (await call("GET", "/v1/device", token)).json;
    expect(state["protection"]).toBe("removed");
    expect(await sql`SELECT id FROM public.devices`).toHaveLength(0);
  });

  it("a second phone using the same setup link is refused", async () => {
    const { ps } = await enrolledPhone();
    const other = "00008140-FFFFFFFFFFFFFFFF";
    await h.app.request(
      "/internal/mdm-events",
      signedWebhook({ topic: "mdm.Authenticate", checkin_event: { udid: other, raw_payload: plistBody({ MessageType: "Authenticate" }), url_params: { ps } } }),
    );
    const [row] = await sql`SELECT udid FROM shade.enrollments WHERE id = ${ps}`;
    expect(row!["udid"]).toBe(UDID);
  });

  it("refuses unsigned webhooks, unknown tokens, and bad input", async () => {
    const bad = await h.app.request("/internal/mdm-events", signedWebhook({ topic: "mdm.CheckOut" }, "wrong".repeat(10)));
    expect(bad.status).toBe(403);
    expect((await call("GET", "/v1/device", "A".repeat(43))).status).toBe(401);
    const { token } = await enrolledPhone();
    expect((await call("PUT", "/v1/device/preset", token, { preset: "everything" })).status).toBe(400);
    expect((await call("PUT", "/v1/device/checklist/manual.not.real", token, { state: "done" })).status).toBe(409);
  });

  it("refuses MDM requests whose signature doesn't match the enrollment they claim", async () => {
    const res = await h.app.request("/mdm?ps=e_someoneelse000000", { method: "PUT", body: "x", headers: { "mdm-signature": "AAAA" } });
    expect(res.status).toBe(403);
  });

  it("refuses a correctly signed MDM request that names another phone's UDID", async () => {
    await enrolledPhone();
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const xml = await (await h.app.request(downloadPath(created.json["state"].enrollment.enrollUrl))).text();
    const mdm = (parsePlistXml(xml)["PayloadContent"] as Record<string, unknown>[]).find((p) => p["PayloadType"] === "com.apple.mdm")!;
    const ps = new URL(mdm["ServerURL"] as string).searchParams.get("ps")!;
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>MessageType</key><string>Authenticate</string><key>UDID</key><string>${UDID}</string></dict></plist>`;
    const res = await h.app.request(`/mdm?ps=${ps}`, { method: "PUT", body, headers: { "mdm-signature": await phoneSignature(ps, body) } });
    expect(res.status).toBe(403);
  });

  it("rate limits setup by address", async () => {
    const make = () => h.app.request("/v1/devices", { method: "POST", body: JSON.stringify({ preset: "basic" }), headers: { "x-forwarded-for": "198.51.100.7" } });
    for (let i = 0; i < 10; i++) expect((await make()).status).toBe(201);
    expect((await make()).status).toBe(429);
  });

  it("when NanoMDM is unreachable the choice is saved and the command is delivered later, once", async () => {
    const { token } = await enrolledPhone();
    await ackAll();
    h.mdm.failing = true;
    const res = await call("PUT", "/v1/device/quick-controls/camera", token, { off: true });
    expect(res.status).toBe(200);
    expect(res.json["quickControls"].camera.off).toBe(true);
    expect(h.mdm.take()).toEqual([]);
    h.mdm.failing = false;
    await h.service.dispatchPending();
    await h.service.dispatchPending();
    expect(h.mdm.take().map((c) => c.identifier)).toEqual(["app.phoneshade.controls"]);
  });

  it("the setup page guides without using up the link, and setup reports its step", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const url = created.json["state"].enrollment.enrollUrl as string;
    expect(new URL(url).pathname).toMatch(/^\/setup\//);
    expect(created.json["state"].enrollment.setupStep).toBe("download");
    for (let i = 0; i < 2; i++) {
      const page = await h.app.request(new URL(url).pathname);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
      const html = await page.text();
      expect(html).toContain(`href="${downloadPath(url)}"`);
      // One script, allowed by its hash and nothing else.
      expect(html.match(/<script/gi)?.length).toBe(1);
      expect(page.headers.get("content-security-policy")).toContain(`script-src ${SETUP_SCRIPT_CSP};`);
      // "MDM" appears only inside the closed explainer that defines it.
      expect(html.match(/\bMDM\b/g)?.length).toBe(2);
      expect(html).toContain("<summary>What is device management?</summary>");
    }
    expect((await h.app.request(downloadPath(url))).status).toBe(200);
    const token = created.json["deviceToken"];
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupStep).toBe("approve");
    // After a download the page welcomes the person back and still offers the download.
    const back = await h.app.request(new URL(url).pathname);
    expect(back.status).toBe(200);
    const backHtml = await back.text();
    expect(backHtml).toContain("Welcome back.");
    expect(backHtml).toContain(`href="${downloadPath(url)}"`);
    expect(backHtml).toContain('href="phoneshade://setup"');
  });

  it("a setup link downloads again after iPhone's security delay, until the phone finishes setup", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const url = created.json["state"].enrollment.enrollUrl as string;
    // First download: iPhone starts its security delay and discards it.
    expect((await h.app.request(downloadPath(url))).status).toBe(200);
    h.clock.advance(80 * 60_000);
    // After the wait: the same link works, and the phone sets up with it.
    const again = await h.app.request(downloadPath(url));
    expect(again.status).toBe(200);
    const mdm = (parsePlistXml(await again.text())["PayloadContent"] as Record<string, unknown>[]).find((p) => p["PayloadType"] === "com.apple.mdm")!;
    const ps = new URL(mdm["ServerURL"] as string).searchParams.get("ps")!;
    await checkin("Authenticate", ps, { OSVersion: "26.2", ProductName: "iPhone17,1" });
    await checkin("TokenUpdate", ps);
    expect((await call("GET", "/v1/device", created.json["deviceToken"])).json["enrollment"].status).toBe("active");

    // Once set up, the link no longer downloads; it sends the person to a page that says so.
    const after = await h.app.request(downloadPath(url));
    expect(after.status).toBe(303);
    const done = await h.app.request(after.headers.get("location")!);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("You're all set.");
  });

  it("estimates when iPhone's security delay ends, from the download that started it", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const token = created.json["deviceToken"];
    const url = created.json["state"].enrollment.enrollUrl as string;
    expect(created.json["state"].enrollment.setupWaitEndsAt).toBeNull();
    const started = h.clock.now();
    await h.app.request(downloadPath(url));
    const ends = new Date(started.getTime() + 60 * 60_000).toISOString();
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupWaitEndsAt).toBe(ends);

    // A download during the wait (iPhone says it's still running) doesn't move it.
    h.clock.advance(20 * 60_000);
    await h.app.request(downloadPath(url));
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupWaitEndsAt).toBe(ends);
    const page = await (await h.app.request(new URL(url).pathname)).text();
    expect(page).toContain(`<time datetime="${ends}">40 minutes from now</time>`);

    // Past the wait and the hour after it, there's nothing to estimate until a new download.
    h.clock.advance(101 * 60_000);
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupWaitEndsAt).toBeNull();
    await h.app.request(downloadPath(url));
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupWaitEndsAt).toBe(
      new Date(h.clock.now().getTime() + 60 * 60_000).toISOString(),
    );
  });

  it("a setup link stops after too many downloads or a day, and the app's new link works", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const url = created.json["state"].enrollment.enrollUrl as string;
    const token = created.json["deviceToken"];
    expect(created.json["state"].enrollment.setupLinkLive).toBe(true);
    for (let i = 0; i < 10; i++) expect((await h.app.request(downloadPath(url))).status).toBe(200);
    expect((await h.app.request(downloadPath(url))).status).toBe(303);
    // The app learns the link is used up, so it asks for a new one instead of reopening it.
    expect((await call("GET", "/v1/device", token)).json["enrollment"].setupLinkLive).toBe(false);
    const page = await h.app.request(new URL(url).pathname);
    expect(page.status).toBe(404);
    expect(await page.text()).toContain("This setup link has expired.");

    const fresh = await call("POST", "/v1/device/enroll-link", token);
    expect(fresh.json["enrollment"].setupStep).toBe("download");
    const freshUrl = fresh.json["enrollment"].enrollUrl as string;
    expect((await h.app.request(downloadPath(freshUrl))).status).toBe(200);
    expect((await h.app.request(downloadPath(url))).status).toBe(303);
    h.clock.advance(25 * 60 * 60_000);
    expect((await h.app.request(downloadPath(freshUrl))).status).toBe(303);
  });

  it("a phone that already belongs to a live setup can't be claimed by another one", async () => {
    const victim = await enrolledPhone();
    await ackAll();
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    const xml = await (await h.app.request(downloadPath(created.json["state"].enrollment.enrollUrl))).text();
    const mdm = (parsePlistXml(xml)["PayloadContent"] as Record<string, unknown>[]).find((p) => p["PayloadType"] === "com.apple.mdm")!;
    const attackerPs = new URL(mdm["ServerURL"] as string).searchParams.get("ps")!;
    expect(await h.service.mayCheckIn(attackerPs, UDID)).toBe(false);
    expect(await h.service.mayCheckIn(victim.ps, UDID)).toBe(true);
    await checkin("Authenticate", attackerPs);
    await checkin("TokenUpdate", attackerPs);
    const [row] = await sql`SELECT status, udid FROM shade.enrollments WHERE id = ${victim.ps}`;
    expect(row).toEqual({ status: "active", udid: UDID });
    const [attacker] = await sql`SELECT status, udid FROM shade.enrollments WHERE id = ${attackerPs}`;
    expect(attacker).toEqual({ status: "waiting", udid: null });
  });

  it("a lost reply doesn't leave a profile 'applying' forever: the next profile list settles it", async () => {
    const { token } = await enrolledPhone();
    const sent = h.mdm.take();
    // The phone installed both profiles, but those two replies were lost.
    for (const c of sent.filter((c) => c.requestType !== "InstallProfile")) await reply(c, "Acknowledged", c.requestType === "ProfileList" ? { ProfileList: [] } : {});
    h.mdm.take();
    await call("POST", "/v1/device/refresh", token);
    const list = h.mdm.take().find((c) => c.requestType === "ProfileList")!;
    const installs = sent.filter((c) => c.requestType === "InstallProfile");
    const reported = installs.map((c) => {
      const inner = parsePlistXml(Buffer.from(((parsePlistXml(c.xml)["Command"] as any)["Payload"] as PlistData).bytes).toString());
      return { PayloadIdentifier: inner["PayloadIdentifier"], PayloadUUID: inner["PayloadUUID"] };
    });
    await reply(list, "Acknowledged", { ProfileList: reported });
    expect((await call("GET", "/v1/device", token)).json["protection"]).toBe("applied");
  });

  it("re-issuing a link keeps an old setup alive through housekeeping", async () => {
    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    h.clock.advance(20 * 24 * 60 * 60_000);
    await sql`UPDATE shade.enrollments SET link_issued_at = now() - interval '20 days', created_at = now() - interval '20 days'`;
    await call("POST", "/v1/device/enroll-link", created.json["deviceToken"]);
    await sql`UPDATE shade.timers SET due_at = now() - interval '1 minute' WHERE kind = 'housekeeping'`;
    const stop = startWorker({ sql, service: h.service, now: () => new Date(), log: () => {} });
    await new Promise((r) => setTimeout(r, 200));
    await stop();
    expect((await call("GET", "/v1/device", created.json["deviceToken"])).status).toBe(200);
  });

  it("removing from the app sends the enrollment removal, and a setup that never finished is deleted", async () => {
    const { token } = await enrolledPhone();
    h.mdm.take();
    expect((await call("DELETE", "/v1/device", token)).json).toEqual({ outcome: "removing" });
    const [cmd] = h.mdm.take();
    const inner = parsePlistXml(cmd!.xml)["Command"];
    expect(isDict(inner) && inner["Identifier"]).toBe("app.phoneshade.enrollment");

    const created = await call("POST", "/v1/devices", undefined, { preset: "basic" });
    expect((await call("DELETE", "/v1/device", created.json["deviceToken"])).json).toEqual({ outcome: "deleted" });
  });
});
