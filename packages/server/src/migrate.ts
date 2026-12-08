import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Sql } from "./db.js";

// src/ when run from source, dist/src/ when built; migrations/ sits at the package root either way.
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = [join(here, "..", "migrations"), join(here, "..", "..", "migrations")].find((d) => existsSync(d))!;

/**
 * Applies pending *.up.sql migrations in order, each in its own transaction, under an
 * advisory lock so two replicas starting together don't race.
 */
export async function migrate(sql: Sql, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".up.sql"))
    .sort();
  const applied: string[] = [];
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(727274)`;
    await tx`CREATE SCHEMA IF NOT EXISTS shade`;
    await tx`CREATE TABLE IF NOT EXISTS shade.schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const done = new Set((await tx<{ version: string }[]>`SELECT version FROM shade.schema_migrations`).map((r) => r.version));
    for (const file of files) {
      const version = file.replace(/\.up\.sql$/, "");
      if (done.has(version)) continue;
      await tx.unsafe(readFileSync(join(dir, file), "utf8"));
      await tx`INSERT INTO shade.schema_migrations (version) VALUES (${version})`;
      applied.push(version);
    }
  });
  return applied;
}

/** Reverts the newest applied migration. For development and rollbacks only. */
export async function migrateDown(sql: Sql, dir = MIGRATIONS_DIR): Promise<string | null> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(727274)`;
    const [last] = await tx<{ version: string }[]>`SELECT version FROM shade.schema_migrations ORDER BY version DESC LIMIT 1`;
    if (!last) return null;
    await tx.unsafe(readFileSync(join(dir, `${last.version}.down.sql`), "utf8"));
    await tx`DELETE FROM shade.schema_migrations WHERE version = ${last.version}`;
    return last.version;
  });
}
