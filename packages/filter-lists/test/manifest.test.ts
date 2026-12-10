import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encodeList } from "../scripts/format.js";
import { buildManifest, publicKeyOf, signManifest } from "../scripts/manifest.js";

const seed = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { seed: privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64"), publicKey };
};

describe("the signed list manifest", () => {
  const lists = [
    { name: "trackers", bytes: encodeList(["tracker.example", "ads.example"]) },
    { name: "allow", bytes: encodeList(["ok.example"]) },
  ];

  it("names each list by hash, size and entry count, in a stable order", () => {
    const manifest = JSON.parse(buildManifest(lists, new Date("2026-12-10T00:00:00Z")));
    expect(manifest).toMatchObject({ version: 1, issuedAt: "2026-12-10T00:00:00.000Z" });
    expect(manifest.lists.map((l: { name: string }) => l.name)).toEqual(["allow", "trackers"]);
    expect(manifest.lists[1]).toMatchObject({ bytes: lists[0]!.bytes.length, entries: 2 });
    expect(manifest.lists[1].sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("signs the exact text, and the public half checks it", () => {
    const k = seed();
    const signed = signManifest(buildManifest(lists, new Date()), k.seed);
    const sig = Buffer.from(signed.signature, "base64");
    expect(verify(null, Buffer.from(signed.manifest), k.publicKey, sig)).toBe(true);
    expect(verify(null, Buffer.from(signed.manifest + " "), k.publicKey, sig)).toBe(false);
    expect(publicKeyOf(k.seed)).toBe(k.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"));
  });

  it("refuses a key that isn't 32 bytes", () => {
    expect(() => signManifest("{}", "c2hvcnQ=")).toThrow(/32 bytes/);
  });
});
