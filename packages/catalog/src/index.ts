import { readFileSync } from "node:fs";
import type { Catalog } from "./schema.js";

export * from "./schema.js";
export * from "./rules.js";
export {
  buildCatalog,
  CatalogError,
  loadCatalog,
  readCatalogSources,
  validateCatalog,
  type AppleKey,
  type AppleSnapshot,
  type CatalogSources,
} from "./build.js";

/** The built, validated catalog that ships with this package (dist/catalog.json). */
export function readBuiltCatalog(): Catalog {
  const url = new URL("../catalog.json", import.meta.url);
  const catalog = JSON.parse(readFileSync(url, "utf8")) as Catalog;
  // A shallow shape check; the profile engine re-checks every value it sends.
  if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.entries) || typeof catalog.contentHash !== "string") {
    throw new Error("catalog.json is not a schema version 1 catalog");
  }
  return catalog;
}
