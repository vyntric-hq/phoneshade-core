/** Builds and validates the catalog, then writes dist/catalog.json. Fails on any problem. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CatalogError, loadCatalog } from "../src/build.js";
import { DATA_DIR, PACKAGE_ROOT, readAppleRestrictions } from "../src/paths.js";

try {
  const catalog = loadCatalog(DATA_DIR, readAppleRestrictions());
  const out = join(PACKAGE_ROOT, "dist");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
  const count = (p: string) => catalog.entries.filter((e) => e.presets.includes(p as never)).length;
  console.log(
    `catalog: ${catalog.entries.length} entries in ${catalog.areas.length} areas, ` +
      `${catalog.exclusions.length} Apple keys excluded on purpose; ` +
      `Basic ${count("basic")}, Enhanced ${count("enhanced")}, Maximum ${count("maximum")}`,
  );
} catch (err) {
  console.error(err instanceof CatalogError ? err.message : err);
  process.exit(1);
}
