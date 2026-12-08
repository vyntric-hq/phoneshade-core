/**
 * Pins the iOS-relevant parts of Apple's official Device Management schema
 * (github.com/apple/device-management) into small JSON snapshots that are
 * committed to this repository. The catalog build and its tests read only the
 * snapshots, so builds never touch the network and a schema change is always a
 * reviewed diff.
 *
 * Usage: pnpm --filter @phoneshade/catalog apple:snapshot [commit-sha]
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const DEFAULT_COMMIT = "9e7fdbe23990b2551c4b29b39bc8b0de956805eb";
const FETCH_TIMEOUT_MS = 30_000;

const SOURCES = [
  { payloadType: "com.apple.applicationaccess", file: "restrictions.ios.json" },
  { payloadType: "com.apple.dnsSettings.managed", file: "dns-settings.ios.json" },
] as const;

interface RawOsSupport {
  introduced?: string;
  deprecated?: string;
  removed?: string;
  supervised?: boolean;
  allowmanualinstall?: boolean;
  userenrollment?: { mode?: string };
}

interface RawKey {
  key: string;
  type?: string;
  default?: unknown;
  rangelist?: unknown[];
  content?: string;
  supportedOS?: { iOS?: RawOsSupport };
  subkeys?: RawKey[];
}

interface RawSchema {
  payload: { payloadtype: string; supportedOS: { iOS?: RawOsSupport } };
  payloadkeys: RawKey[];
}

export interface AppleKeySnapshot {
  key: string;
  type: string;
  default: unknown;
  allowedValues?: unknown[];
  introduced: string;
  deprecated?: string;
  removed?: string;
  supervised: boolean;
  manualInstallAllowed: boolean;
  userEnrollment: string;
  summary: string;
}

function stripTypeBrackets(type: string | undefined): string {
  return (type ?? "<any>").replace(/[<>]/g, "");
}

function firstSentence(text: string | undefined): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  const end = flat.search(/\.\s/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

export function extractIosKeys(schema: RawSchema): AppleKeySnapshot[] {
  const payloadIos = schema.payload.supportedOS.iOS ?? {};
  const out: AppleKeySnapshot[] = [];
  for (const raw of schema.payloadkeys) {
    const ios = raw.supportedOS?.iOS ?? {};
    // A key with no iOS entry, or with no own "introduced", inherits from the payload.
    const introduced = ios.introduced ?? payloadIos.introduced;
    if (!introduced || introduced === "n/a") continue;
    const snap: AppleKeySnapshot = {
      key: raw.key,
      type: stripTypeBrackets(raw.type),
      default: raw.default ?? null,
      introduced: String(introduced),
      supervised: ios.supervised ?? payloadIos.supervised ?? false,
      manualInstallAllowed: ios.allowmanualinstall ?? payloadIos.allowmanualinstall ?? true,
      userEnrollment: ios.userenrollment?.mode ?? payloadIos.userenrollment?.mode ?? "allowed",
      summary: firstSentence(raw.content),
    };
    if (raw.rangelist) snap.allowedValues = raw.rangelist;
    if (ios.deprecated) snap.deprecated = String(ios.deprecated);
    if (ios.removed) snap.removed = String(ios.removed);
    out.push(snap);
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

async function fetchSchema(commit: string, payloadType: string): Promise<RawSchema> {
  const url = `https://raw.githubusercontent.com/apple/device-management/${commit}/mdm/profiles/${payloadType}.yaml`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Fetching ${url} failed with HTTP ${res.status}`);
  return parse(await res.text()) as RawSchema;
}

async function main(): Promise<void> {
  const commit = process.argv[2] ?? DEFAULT_COMMIT;
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Not a full commit SHA: ${commit}`);
  for (const { payloadType, file } of SOURCES) {
    const schema = await fetchSchema(commit, payloadType);
    const snapshot = {
      source: "https://github.com/apple/device-management",
      commit,
      payloadType,
      payloadIntroduced: schema.payload.supportedOS.iOS?.introduced ?? null,
      payloadSupervised: schema.payload.supportedOS.iOS?.supervised ?? false,
      keys: extractIosKeys(schema),
    };
    const target = fileURLToPath(new URL(`../apple/${file}`, import.meta.url));
    writeFileSync(target, JSON.stringify(snapshot, null, 2) + "\n");
    console.log(`${payloadType}: ${snapshot.keys.length} iOS keys -> apple/${file}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
