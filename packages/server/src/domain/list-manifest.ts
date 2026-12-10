import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";

/** The largest single list accepted. Today's biggest is under 4 MB. */
export const MAX_LIST_BYTES = 16 * 1024 * 1024;

const schema = z
  .object({
    version: z.literal(1),
    issuedAt: z.iso.datetime({ offset: true }),
    lists: z
      .array(
        z
          .object({
            name: z.string().regex(/^[a-z][a-z-]{0,40}$/),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            bytes: z.number().int().positive().max(MAX_LIST_BYTES),
            entries: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict();

/** What a signed manifest says: which list files make up the block lists as of `issuedAt`. */
export type ListManifest = z.infer<typeof schema>;

/** DER prefix that turns a raw 32-byte Ed25519 public key into a SubjectPublicKeyInfo. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Reads a manifest only if `signature` (base64, Ed25519) is valid for exactly these bytes
 * under `publicKey` (base64 of the raw key). Null for a bad signature, key or shape: the
 * caller never learns which, and neither does whoever sent it.
 */
export function verifyManifest(manifest: string, signature: string, publicKey: string): ListManifest | null {
  try {
    const raw = Buffer.from(publicKey, "base64");
    if (raw.length !== 32) return null;
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(manifest, "utf8"), key, Buffer.from(signature, "base64"))) return null;
    const parsed = schema.safeParse(JSON.parse(manifest));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
