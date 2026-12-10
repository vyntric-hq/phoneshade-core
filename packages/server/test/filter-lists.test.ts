import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "../src/db.js";
import { freshDatabase, LISTS_KEY, makeApp, SERVICE_KEY, TEST_DB } from "./harness.js";

/** A tiny valid PSBL list holding one domain. */
function list(domain: string): Buffer {
  const header = Buffer.alloc(16);
  header.write("PSBL", 0, "ascii");
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(1, 8);
  return Buffer.concat([header, Buffer.from(domain, "ascii")]);
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe.skipIf(!TEST_DB)("block lists: CI publishes, phones fetch", () => {
  let sql: Sql;
  let h: ReturnType<typeof makeApp>;
  beforeEach(async () => {
    sql = await freshDatabase();
    h = makeApp(sql);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 1 });
  });

  const upload = (bytes: Buffer, key: string | null = SERVICE_KEY) =>
    h.app.request("/service/v1/filter-lists/files", {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: new Uint8Array(bytes),
    });
  const manifestOf = (files: Record<string, Buffer>, issuedAt: string) =>
    JSON.stringify({ version: 1, issuedAt, lists: Object.entries(files).map(([name, b]) => ({ name, sha256: sha(b), bytes: b.length, entries: 1 })) });
  const publish = async (manifest: string, privateKey = LISTS_KEY.privateKey) => {
    const signature = sign(null, Buffer.from(manifest), privateKey).toString("base64");
    const res = await h.app.request("/service/v1/filter-lists/manifest", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ manifest, signature }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown>, signature };
  };

  it("has nothing to offer before the first publish", async () => {
    expect((await h.app.request("/v1/filter-lists")).status).toBe(404);
    expect((await h.app.request(`/v1/filter-lists/files/${"0".repeat(64)}`)).status).toBe(404);
    expect((await h.app.request("/v1/filter-lists/files/nope")).status).toBe(404);
  });

  it("serves a published manifest exactly as signed, and its files by hash, cacheable for good", async () => {
    const trackers = list("tracker.example");
    expect(await (await upload(trackers)).json()).toEqual({ sha256: sha(trackers) });
    expect((await h.app.request(`/v1/filter-lists/files/${sha(trackers)}`)).status, "uploaded isn't published").toBe(404);
    const manifest = manifestOf({ trackers }, "2026-12-10T00:00:00Z");
    const published = await publish(manifest);
    expect(published.json).toEqual({ outcome: "published" });

    const current = await h.app.request("/v1/filter-lists");
    expect(await current.json()).toEqual({ manifest, signature: published.signature });
    const file = await h.app.request(`/v1/filter-lists/files/${sha(trackers)}`);
    expect(Buffer.from(await file.arrayBuffer()).equals(trackers)).toBe(true);
    expect(file.headers.get("cache-control")).toContain("immutable");

    expect((await publish(manifest)).json, "a retried publish is harmless").toEqual({ outcome: "unchanged" });
  });

  it("refuses a manifest signed by anyone else, one naming a file it doesn't hold, and one older than what is in force", async () => {
    const trackers = list("tracker.example");
    await upload(trackers);
    const stranger = generateKeyPairSync("ed25519").privateKey;
    expect((await publish(manifestOf({ trackers }, "2026-12-10T00:00:00Z"), stranger)).json).toMatchObject({ error: "bad_signature" });
    expect((await publish(manifestOf({ trackers: list("never-uploaded.example") }, "2026-12-10T00:00:00Z"))).json).toMatchObject({ error: "missing_files" });
    expect((await h.app.request("/v1/filter-lists")).status).toBe(404);

    await publish(manifestOf({ trackers }, "2026-12-10T00:00:00Z"));
    expect((await publish(manifestOf({ trackers }, "2026-12-09T00:00:00Z"))).json).toMatchObject({ error: "older" });
  });

  it("takes uploads only with the service key, only as lists, and drops files a newer manifest no longer names", async () => {
    expect((await upload(list("a.example"), null)).status).toBe(401);
    expect((await upload(Buffer.from("not a list at all"))).status).toBe(400);
    expect((await upload(Buffer.alloc(0))).status).toBe(400);
    const lying = list("a.example");
    lying.writeUInt32LE(1_000_000, 8);
    expect((await upload(lying)).status, "a header that claims more entries than there is room for").toBe(400);

    const first = list("first.example");
    const second = list("second.example");
    await upload(first);
    await publish(manifestOf({ trackers: first }, "2026-12-10T00:00:00Z"));
    await upload(second);
    // Uploads from over a day ago are no longer "a publish in progress".
    await sql`UPDATE shade.filter_list_files SET uploaded_at = ${new Date(h.clock.now().getTime() - 2 * 24 * 60 * 60_000)}`;
    await publish(manifestOf({ trackers: second }, "2026-12-11T00:00:00Z"));
    expect((await h.app.request(`/v1/filter-lists/files/${sha(first)}`)).status).toBe(404);
    expect((await h.app.request(`/v1/filter-lists/files/${sha(second)}`)).status).toBe(200);
  });

  it("refuses to publish at all when no signing key is configured", async () => {
    const { FilterLists } = await import("../src/app/filter-lists.js");
    const lists = new FilterLists({ sql, publicKey: null, now: () => new Date() });
    expect(await lists.publish("{}", "x")).toBe("not_configured");
  });
});
