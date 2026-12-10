import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";

/**
 * The signed manifest phones refresh their block lists from:
 *   { "version": 1, "issuedAt": iso, "lists": [{ "name", "sha256", "bytes", "entries" }] }
 * The signature (Ed25519, base64) covers the manifest's exact text, so the text is passed
 * around as a string and never re-serialised.
 */
export interface SignedManifest {
  manifest: string;
  signature: string;
}

export function buildManifest(lists: { name: string; bytes: Buffer }[], issuedAt: Date): string {
  const entries = lists
    .map((l) => ({ name: l.name, sha256: createHash("sha256").update(l.bytes).digest("hex"), bytes: l.bytes.length, entries: l.bytes.readUInt32LE(8) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return JSON.stringify({ version: 1, issuedAt: issuedAt.toISOString(), lists: entries });
}

/** DER prefix that turns a raw 32-byte Ed25519 seed into a PKCS#8 private key. */
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** `seed` is base64 of the 32-byte Ed25519 private seed, as kept in the CI secret. */
export function signManifest(manifest: string, seed: string): SignedManifest {
  const raw = Buffer.from(seed.trim(), "base64");
  if (raw.length !== 32) throw new Error("the signing key must be 32 bytes, base64");
  const key = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
  return { manifest, signature: sign(null, Buffer.from(manifest, "utf8"), key).toString("base64") };
}

/** The public half, base64 of the raw key: what the server and the app are given. */
export function publicKeyOf(seed: string): string {
  const key = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed.trim(), "base64")]), format: "der", type: "pkcs8" });
  return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
}
