import { createHash } from "node:crypto";
import { inTx, type Sql } from "../db.js";
import { type ListManifest, MAX_LIST_BYTES, verifyManifest } from "../domain/list-manifest.js";
import * as store from "../store/filter-lists.js";

export type PublishOutcome = "published" | "unchanged" | "not_configured" | "bad_signature" | "missing_files" | "older";

/**
 * The block lists the phone's filter refreshes from. CI builds them from the open lists,
 * signs a manifest with a key this server never holds, and uploads both; phones check the
 * signature themselves, so a list this server was tricked into storing is never used.
 */
export class FilterLists {
  constructor(
    private readonly d: {
      sql: Sql;
      /** Base64 of the raw Ed25519 key CI signs with. Null: publishing is refused. */
      publicKey: string | null;
      now: () => Date;
    },
  ) {}

  /** Stores one list file and says what it is called from now on: its SHA-256. */
  async upload(bytes: Buffer): Promise<{ sha256: string } | null> {
    if (!looksLikeList(bytes)) return null;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await store.putFile(this.d.sql, sha256, bytes);
    return { sha256 };
  }

  /**
   * Puts a signed manifest in force. Refused unless the signature is good, every file it
   * names is already stored at the size it says, and it is newer than the one in force.
   * The same manifest again is "unchanged", so a retried publish is harmless.
   */
  async publish(manifest: string, signature: string): Promise<PublishOutcome> {
    if (!this.d.publicKey) return "not_configured";
    const parsed = verifyManifest(manifest, signature, this.d.publicKey);
    if (!parsed) return "bad_signature";
    const hashes = [...new Set(parsed.lists.map((l) => l.sha256))];
    return inTx(this.d.sql, async (tx) => {
      const current = await store.currentManifest(tx, { lock: true });
      if (current?.manifest === manifest) return "unchanged";
      const issuedAt = new Date(parsed.issuedAt);
      if (current && current.issuedAt.getTime() >= issuedAt.getTime()) return "older";
      if ((await store.missingFiles(tx, hashes)).length > 0) return "missing_files";
      await store.replaceManifest(tx, { manifest, signature, issuedAt }, hashes, this.d.now());
      return "published";
    });
  }

  /** The manifest in force with its signature, exactly as signed; null before the first publish. */
  async current(): Promise<{ manifest: string; signature: string } | null> {
    const m = await store.currentManifest(this.d.sql);
    return m ? { manifest: m.manifest, signature: m.signature } : null;
  }

  /** One file of the manifest in force. A file that was only uploaded, or belongs to an older manifest, isn't served. */
  async file(sha256: string): Promise<Buffer | null> {
    const m = await store.currentManifest(this.d.sql);
    // The stored text was checked when it was published.
    if (!m || !(JSON.parse(m.manifest) as ListManifest).lists.some((l) => l.sha256 === sha256)) return null;
    return store.getFile(this.d.sql, sha256);
  }
}

/** A PSBL file whose header agrees with its length: magic, version 1, a count, and room for that many offsets. */
function looksLikeList(bytes: Buffer): boolean {
  if (bytes.length < 12 || bytes.length > MAX_LIST_BYTES || bytes.toString("ascii", 0, 4) !== "PSBL") return false;
  return bytes.readUInt32LE(4) === 1 && 12 + 4 * bytes.readUInt32LE(8) <= bytes.length;
}
