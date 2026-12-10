import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, signManifest } from "./manifest.ts";

/**
 * Signs the lists `build-lists` just wrote and hands them to a management server, which
 * serves them to phones. Run by the daily workflow, never by a server.
 *
 *   LISTS_SIGNING_KEY   base64 of the 32-byte Ed25519 seed (a CI secret, nowhere else)
 *   LISTS_PUBLISH_URL   the server, e.g. https://phoneshade-api-staging.up.railway.app
 *   CORE_SERVICE_KEY    that server's service key
 *
 * Safe to run twice: files are stored by their hash and the same manifest is "unchanged".
 */
const here = dirname(fileURLToPath(import.meta.url));
const LISTS = join(here, "..", "..", "..", "swift", "Sources", "PhoneShadeFilterKit", "Resources", "lists");
const TIMEOUT_MS = 120_000;

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const base = need("LISTS_PUBLISH_URL").replace(/\/$/, "");
const serviceKey = need("CORE_SERVICE_KEY");
const seed = need("LISTS_SIGNING_KEY");

const lists = readdirSync(LISTS)
  .filter((f) => f.endsWith(".bin"))
  .sort()
  .map((f) => ({ name: f.replace(/\.bin$/, ""), bytes: readFileSync(join(LISTS, f)) }));
if (lists.length === 0) throw new Error(`no lists in ${LISTS}; run build-lists first`);

async function put(path: string, body: BodyInit, contentType: string): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${serviceKey}`, "content-type": contentType },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // The reply never holds anything secret; the key is not echoed.
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

for (const l of lists) await put("/service/v1/filter-lists/files", new Uint8Array(l.bytes), "application/octet-stream");
const signed = signManifest(buildManifest(lists, new Date()), seed);
const result = await put("/service/v1/filter-lists/manifest", JSON.stringify(signed), "application/json");
console.log(`${lists.length} lists, ${lists.reduce((n, l) => n + l.bytes.length, 0)} bytes:`, JSON.stringify(result));
