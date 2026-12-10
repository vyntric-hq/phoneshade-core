import type { Catalog, CatalogEntry } from "@phoneshade/catalog";
import { parsePlistXml, type SafeCommand } from "@phoneshade/profile-engine";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "../src/db.js";
// Test assertions walk loosely typed JSON replies.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { freshDatabase, makeApp, plistBody, SERVICE_KEY, signedWebhook, TEST_DB } from "./harness.js";

const UDID = "00008140-000A1B2C3D4E001E";

describe.skipIf(!TEST_DB)("level updates and saved setups, through the HTTP API", () => {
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
  const event = (topic: string, payload: Record<string, unknown>) =>
    h.app.request("/internal/mdm-events", signedWebhook({ topic, created_at: new Date().toISOString(), ...payload }));
  const checkin = (topic: string, ps: string, raw: Record<string, unknown> = {}) =>
    event(`mdm.${topic}`, { checkin_event: { udid: UDID, raw_payload: plistBody({ MessageType: topic, UDID, ...raw }), url_params: { ps } } });
  const ackAll = async () => {
    for (const c of h.mdm.take() as SafeCommand[]) {
      await event("mdm.Connect", { acknowledge_event: { udid: UDID, status: "Acknowledged", raw_payload: plistBody({ CommandUUID: c.uuid, Status: "Acknowledged", UDID }) } });
    }
  };
  const installs = () => (h.mdm.take() as SafeCommand[]).filter((c) => c.xml.includes("InstallProfile")).length;

  /** Sets up a phone on Enhanced and acknowledges everything it was sent. Returns the app's token. */
  async function enrolledPhone(): Promise<string> {
    const created = await call("POST", "/v1/devices", undefined, { preset: "enhanced" });
    const token = created.json["deviceToken"] as string;
    const path = new URL(created.json["state"].enrollment.enrollUrl as string).pathname.replace(/^\/setup\//, "/enroll/");
    const xml = await (await h.app.request(path)).text();
    const mdm = (parsePlistXml(xml)["PayloadContent"] as Record<string, unknown>[]).find((p) => p["PayloadType"] === "com.apple.mdm")!;
    const ps = new URL(mdm["ServerURL"] as string).searchParams.get("ps")!;
    await checkin("Authenticate", ps, { OSVersion: "26.2", ProductName: "iPhone17,1" });
    await checkin("TokenUpdate", ps);
    await ackAll();
    return token;
  }

  /** A setting Enhanced enforces on any phone, and the catalog as it was before that setting joined the level. */
  function beforeAndAfter(): { added: string; older: Catalog } {
    const full = h.catalog;
    const entry = full.entries.find(
      (e: CatalogEntry) => e.presets.includes("enhanced") && !e.presets.includes("basic") && e.enforcement.kind === "profile" && !e.needsSupervision && e.enforcement.introduced <= "26.0",
    )!;
    return { added: entry.key, older: { ...full, contentHash: "older", entries: full.entries.filter((e: CatalogEntry) => e.key !== entry.key) } };
  }

  it("a level's new settings wait for a yes, and agreeing puts them on the phone once", async () => {
    const { added, older } = beforeAndAfter();
    h = makeApp(sql, { catalog: older });
    const token = await enrolledPhone();
    h = makeApp(sql); // the catalog gains the setting

    const waiting = await call("POST", "/v1/device/refresh", token);
    expect(waiting.json["levelUpdate"]).toEqual({ waiting: [added], automatic: false });
    expect(waiting.json["items"].skipped).toContainEqual({ key: added, reason: "waiting_for_you" });
    expect(installs(), "nothing new reaches the phone before the yes").toBe(0);

    const other = await call("POST", "/v1/device/level-update/agree", token, { keys: ["something.the.app.never.showed"] });
    expect(other.json["levelUpdate"].waiting, "a yes covers only what was shown").toEqual([added]);
    expect(installs()).toBe(0);
    expect((await call("POST", "/v1/device/level-update/agree", token, {})).status).toBe(400);

    const agreed = await call("POST", "/v1/device/level-update/agree", token, { keys: [added] });
    expect(agreed.json["levelUpdate"].waiting).toEqual([]);
    expect(installs()).toBe(1);
    expect(agreed.json["activity"][0]).toMatchObject({ actor: "you", action: "level.updated", detail: { added: 1 } });

    const again = await call("POST", "/v1/device/level-update/agree", token, { keys: [added] });
    expect(installs(), "a second yes changes nothing").toBe(0);
    expect(again.json["activity"].filter((a: any) => a.action === "level.updated")).toHaveLength(1);
  });

  it("with automatic updates on, new settings apply by themselves and What happened says so", async () => {
    const { older } = beforeAndAfter();
    h = makeApp(sql, { catalog: older });
    const token = await enrolledPhone();
    expect((await call("PUT", "/v1/device/level-update/automatic", token, { on: true })).json["levelUpdate"].automatic).toBe(true);
    h = makeApp(sql);

    const state = await call("POST", "/v1/device/refresh", token);
    expect(installs()).toBe(1);
    expect(state.json["levelUpdate"].waiting).toEqual([]);
    const after = await call("GET", "/v1/device", token);
    expect(after.json["activity"].find((a: any) => a.action === "level.updated")).toMatchObject({ actor: "phone-shade", detail: { added: 1, automatic: true } });
  });

  it("choosing a level is agreeing to it as it stands", async () => {
    const { older } = beforeAndAfter();
    h = makeApp(sql, { catalog: older });
    const token = await enrolledPhone();
    h = makeApp(sql);
    await call("PUT", "/v1/device/preset", token, { preset: "maximum" });
    const back = await call("PUT", "/v1/device/preset", token, { preset: "enhanced" });
    expect(back.json["levelUpdate"].waiting).toEqual([]);
  });

  it("going back to a saved setup on the same level agrees to nothing new; a setting that left the level is asked about again", async () => {
    const { added, older } = beforeAndAfter();
    h = makeApp(sql, { catalog: older });
    const token = await enrolledPhone();
    const id = (await call("POST", "/v1/device/saved-setups", token, { name: "Everyday" })).json["savedSetups"][0].id as string;
    h = makeApp(sql); // the level gains a setting

    const applied = await call("POST", `/v1/device/saved-setups/${id}/apply`, token);
    expect(applied.json["levelUpdate"].waiting, "still waiting for a yes").toEqual([added]);
    await call("POST", "/v1/device/level-update/agree", token, { keys: [added] });

    h = makeApp(sql, { catalog: older }); // it leaves the level...
    await call("POST", "/v1/device/refresh", token);
    h = makeApp(sql); // ...and comes back
    expect((await call("POST", "/v1/device/refresh", token)).json["levelUpdate"].waiting).toEqual([added]);
  });

  it("saves a setup under a name, goes back to it, replaces it by name, and removes it", async () => {
    const token = await enrolledPhone();
    const own = h.catalog.entries.find((e: CatalogEntry) => e.customizable && !e.presets.includes("enhanced") && e.enforcement.kind === "profile" && !e.needsSupervision)!;
    await call("PUT", "/v1/device/custom", token, { turnedOn: [own.key], turnedOff: [] });

    const saved = await call("POST", "/v1/device/saved-setups", token, { name: "  Travel " });
    expect(saved.json["savedSetups"]).toMatchObject([{ name: "Travel", preset: "enhanced", own: 1, inUse: true }]);
    const id = saved.json["savedSetups"][0].id as string;

    const changed = await call("PUT", "/v1/device/custom", token, { turnedOn: [], turnedOff: [] });
    expect(changed.json["savedSetups"][0].inUse, "one switch differs").toBe(false);
    await call("PUT", "/v1/device/preset", token, { preset: "basic" });
    const applied = await call("POST", `/v1/device/saved-setups/${id}/apply`, token);
    expect(applied.json["savedSetups"][0].inUse).toBe(true);
    expect(applied.json["preset"]).toBe("enhanced");
    expect(applied.json["custom"]).toEqual({ turnedOn: [own.key], turnedOff: [] });

    await call("PUT", "/v1/device/preset", token, { preset: "maximum" });
    const replaced = await call("POST", "/v1/device/saved-setups", token, { name: "Travel" });
    expect(replaced.json["savedSetups"]).toMatchObject([{ id, name: "Travel", preset: "maximum" }]);

    expect((await call("DELETE", `/v1/device/saved-setups/${id}`, token)).json["savedSetups"]).toEqual([]);
    expect((await call("POST", `/v1/device/saved-setups/${id}/apply`, token)).json).toMatchObject({ error: "unknown_setup" });
  });

  it("refuses a setup without Pro, a ninth setup, and names that aren't one short line", async () => {
    const token = await enrolledPhone();
    for (const name of ["", " ", "x".repeat(41), "two\nlines"]) {
      expect((await call("POST", "/v1/device/saved-setups", token, { name })).status, JSON.stringify(name)).toBe(400);
    }
    expect((await call("POST", "/v1/device/saved-setups/nope/apply", token)).status).toBe(400);
    for (let i = 1; i <= 8; i++) expect((await call("POST", "/v1/device/saved-setups", token, { name: `Setup ${i}` })).status).toBe(200);
    expect((await call("POST", "/v1/device/saved-setups", token, { name: "Setup 9" })).json).toMatchObject({ error: "too_many" });
    expect((await call("POST", "/v1/device/saved-setups", token, { name: "Setup 8" })).status, "an existing name still saves").toBe(200);

    const { enrollmentId } = (await sql`SELECT id AS "enrollmentId" FROM shade.enrollments`)[0] as { enrollmentId: string };
    await h.app.request(`/service/v1/enrollments/${enrollmentId}/plan`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ tier: "starter", until: null }),
    });
    expect((await call("POST", "/v1/device/saved-setups", token, { name: "Later" })).json).toMatchObject({ error: "needs_pro" });
  });
});
