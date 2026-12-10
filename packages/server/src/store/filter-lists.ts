import type { Tx } from "../db.js";

export interface StoredManifest {
  manifest: string;
  signature: string;
  issuedAt: Date;
}

/** Keeps a list file under its hash. Uploading the same file twice is the same as once. */
export async function putFile(tx: Tx, sha256: string, bytes: Buffer): Promise<void> {
  await tx`INSERT INTO shade.filter_list_files (sha256, bytes) VALUES (${sha256}, ${bytes}) ON CONFLICT (sha256) DO NOTHING`;
}

export async function getFile(tx: Tx, sha256: string): Promise<Buffer | null> {
  const rows = await tx<{ bytes: Buffer }[]>`SELECT bytes FROM shade.filter_list_files WHERE sha256 = ${sha256}`;
  return rows[0]?.bytes ?? null;
}

/** Which of these hashes have no file stored. */
export async function missingFiles(tx: Tx, hashes: string[]): Promise<string[]> {
  const rows = await tx<{ sha256: string }[]>`SELECT sha256 FROM shade.filter_list_files WHERE sha256 = ANY(${hashes})`;
  const have = new Set(rows.map((r) => r.sha256));
  return hashes.filter((h) => !have.has(h));
}

/** The manifest in force, locked when a replacement is about to be decided. */
export async function currentManifest(tx: Tx, opts: { lock?: boolean } = {}): Promise<StoredManifest | null> {
  const rows = opts.lock
    ? await tx<StoredManifest[]>`SELECT manifest, signature, issued_at FROM shade.filter_list_manifest FOR UPDATE`
    : await tx<StoredManifest[]>`SELECT manifest, signature, issued_at FROM shade.filter_list_manifest`;
  return rows[0] ?? null;
}

/** Puts a manifest in force and drops every file it doesn't name, except ones uploaded in the last day (a publish in progress). */
export async function replaceManifest(tx: Tx, m: StoredManifest, keep: string[], now: Date): Promise<void> {
  await tx`
    INSERT INTO shade.filter_list_manifest (only_row, manifest, signature, issued_at, published_at)
    VALUES (true, ${m.manifest}, ${m.signature}, ${m.issuedAt}, ${now})
    ON CONFLICT (only_row) DO UPDATE SET
      manifest = EXCLUDED.manifest, signature = EXCLUDED.signature, issued_at = EXCLUDED.issued_at, published_at = EXCLUDED.published_at`;
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
  await tx`DELETE FROM shade.filter_list_files WHERE sha256 <> ALL(${keep}) AND uploaded_at < ${dayAgo}`;
}
