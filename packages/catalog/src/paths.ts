import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AppleSnapshot } from "./build.js";

/** Source locations, for the build script and tests that run from the package source. */
export const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));

export function readAppleRestrictions(): AppleSnapshot {
  const url = new URL("../apple/restrictions.ios.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as AppleSnapshot;
}
