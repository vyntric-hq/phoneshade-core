import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeList, parseDomains } from "./format.js";
import { problems } from "./guard.js";

/**
 * Downloads the upstream lists, builds one PSBL file per filtering feature into the Swift
 * package, and records exactly what was used in manifest.json. Run by a maintainer, then
 * committed; CI and app builds never download anything.
 *
 * Licenses: HaGeZi DNS blocklists GPL-3.0, NoCoin MIT, Phone Shade's own lists CC0. All are
 * compatible with shipping inside this AGPL-3.0 project; attribution is in the manifest.
 */
const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "..", "..", "swift", "Sources", "PhoneShadeFilterKit", "Resources", "lists");
const HAGEZI = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard";

interface Source {
  id: string;
  url: string;
  license: string;
}

const SOURCES: Source[] = [
  { id: "hagezi-light", url: `${HAGEZI}/light.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-pro", url: `${HAGEZI}/pro.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-tif-mini", url: `${HAGEZI}/tif.mini.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-doh", url: `${HAGEZI}/doh.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-fake", url: `${HAGEZI}/fake.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-native-apple", url: `${HAGEZI}/native.apple.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-native-tiktok", url: `${HAGEZI}/native.tiktok.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-native-amazon", url: `${HAGEZI}/native.amazon.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "hagezi-native-winoffice", url: `${HAGEZI}/native.winoffice.txt`, license: "GPL-3.0 (HaGeZi)" },
  { id: "nocoin", url: "https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/hosts.txt", license: "MIT (NoCoin)" },
];

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

const local = (name: string) => readFileSync(join(here, "..", "sources", name), "utf8");

const fetched = new Map<string, { domains: string[]; sha256: string }>();
for (const s of SOURCES) {
  const text = await fetchText(s.url);
  fetched.set(s.id, { domains: parseDomains(text), sha256: createHash("sha256").update(text).digest("hex") });
}
const d = (id: string) => fetched.get(id)!.domains;
const allow = new Set(parseDomains(local("allow.txt")));
const light = new Set(d("hagezi-light"));

/** Feature → domains. Pro minus Light, so "ads" adds only what Basic's tracker list doesn't already block. */
const FEATURES: Record<string, string[]> = {
  trackers: d("hagezi-light"),
  ads: d("hagezi-pro").filter((x) => !light.has(x)),
  telemetry: [...d("hagezi-native-apple"), ...d("hagezi-native-tiktok"), ...d("hagezi-native-amazon"), ...d("hagezi-native-winoffice")],
  "resolver-bypass": d("hagezi-doh"),
  cryptomining: d("nocoin"),
  malicious: d("hagezi-tif-mini"),
  "social-trackers": parseDomains(local("social-trackers.txt")),
  scams: d("hagezi-fake"),
};

// Checked against the last lists a person committed, before anything is written.
const MANIFEST = join(OUT, "..", "lists-manifest.json");
const committed = JSON.parse(readFileSync(MANIFEST, "utf8")) as { lists: Record<string, { entries: number }> };
const wrong = problems({
  features: Object.fromEntries(Object.entries(FEATURES).map(([f, domains]) => [f, domains.filter((x) => !allow.has(x))])),
  previous: Object.fromEntries(Object.entries(committed.lists).map(([f, l]) => [f, l.entries])),
  neverBlock: parseDomains(local("never-block.txt")),
});
if (wrong.length > 0) throw new Error(`These lists are not safe to ship:\n  ${wrong.join("\n  ")}`);

mkdirSync(OUT, { recursive: true });
const manifest: Record<string, unknown> = { builtAt: new Date().toISOString(), sources: [], lists: {} };
for (const [feature, domains] of Object.entries(FEATURES)) {
  const bin = encodeList(domains.filter((x) => !allow.has(x)));
  writeFileSync(join(OUT, `${feature}.bin`), bin);
  (manifest["lists"] as Record<string, unknown>)[feature] = { entries: bin.readUInt32LE(8), bytes: bin.length };
}
const allowBin = encodeList(allow);
writeFileSync(join(OUT, "allow.bin"), allowBin);
(manifest["lists"] as Record<string, unknown>)["allow"] = { entries: allowBin.readUInt32LE(8), bytes: allowBin.length };
manifest["sources"] = SOURCES.map((s) => ({ ...s, sha256: fetched.get(s.id)!.sha256, entries: fetched.get(s.id)!.domains.length }));
writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest["lists"], null, 2));
