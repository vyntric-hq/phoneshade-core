import { request } from "node:https";

/**
 * Apple's release feed is served under Apple's own root, which isn't in the public trust
 * store. This is that root (public; SHA-256 B0:B1:73:0E…10:01:F0:24, expires 2035), pinned
 * so the request trusts nothing else.
 */
const APPLE_ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIEuzCCA6OgAwIBAgIBAjANBgkqhkiG9w0BAQUFADBiMQswCQYDVQQGEwJVUzET
MBEGA1UEChMKQXBwbGUgSW5jLjEmMCQGA1UECxMdQXBwbGUgQ2VydGlmaWNhdGlv
biBBdXRob3JpdHkxFjAUBgNVBAMTDUFwcGxlIFJvb3QgQ0EwHhcNMDYwNDI1MjE0
MDM2WhcNMzUwMjA5MjE0MDM2WjBiMQswCQYDVQQGEwJVUzETMBEGA1UEChMKQXBw
bGUgSW5jLjEmMCQGA1UECxMdQXBwbGUgQ2VydGlmaWNhdGlvbiBBdXRob3JpdHkx
FjAUBgNVBAMTDUFwcGxlIFJvb3QgQ0EwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAw
ggEKAoIBAQDkkakJH5HbHkdQ6wXtXnmELes2oldMVeyLGYne+Uts9QerIjAC6Bg+
+FAJ039BqJj50cpmnCRrEdCju+QbKsMflZ56DKRHi1vUFjczy8QPTc4UadHJGXL1
XQ7Vf1+b8iUDulWPTV0N8WQ1IxVLFVkds5T39pyez1C6wVhQZ48ItCD3y6wsIG9w
tj8BMIy3Q88PnT3zK0koGsj+zrW5DtleHNbLPbU6rfQPDgCSC7EhFi501TwN22IW
q6NxkkdTVcGvL0Gz+PvjcM3mo0xFfh9Ma1CWQYnEdGILEINBhzOKgbEwWOxaBDKM
aLOPHd5lc/9nXmW8Sdh2nzMUZaF3lMktAgMBAAGjggF6MIIBdjAOBgNVHQ8BAf8E
BAMCAQYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUK9BpR5R2Cf70a40uQKb3
R01/CF4wHwYDVR0jBBgwFoAUK9BpR5R2Cf70a40uQKb3R01/CF4wggERBgNVHSAE
ggEIMIIBBDCCAQAGCSqGSIb3Y2QFATCB8jAqBggrBgEFBQcCARYeaHR0cHM6Ly93
d3cuYXBwbGUuY29tL2FwcGxlY2EvMIHDBggrBgEFBQcCAjCBthqBs1JlbGlhbmNl
IG9uIHRoaXMgY2VydGlmaWNhdGUgYnkgYW55IHBhcnR5IGFzc3VtZXMgYWNjZXB0
YW5jZSBvZiB0aGUgdGhlbiBhcHBsaWNhYmxlIHN0YW5kYXJkIHRlcm1zIGFuZCBj
b25kaXRpb25zIG9mIHVzZSwgY2VydGlmaWNhdGUgcG9saWN5IGFuZCBjZXJ0aWZp
Y2F0aW9uIHByYWN0aWNlIHN0YXRlbWVudHMuMA0GCSqGSIb3DQEBBQUAA4IBAQBc
NplMLXi37Yyb3PN3m/J20ncwT8EfhYOFG5k9RzfyqZtAjizUsZAS2L70c5vu0mQP
y3lPNNiiPvl4/2vIB+x9OYOLUyDTOMSxv5pPCmv/K/xZpwUJfBdAVhEedNO3iyM7
R6PVbyTi69G3cN8PReEnyvFteO3ntRcXqNx+IjXKJdXZD9Zr1KIkIxH3oayPc4Fg
xhtbCS+SsvhESPBgOJ4V9T0mZyCKM2r3DYLP3uujL/lTaltkwGMzd/c6ByxW69oP
IQ7aunMZT7XZNn/Bh1XZp5m5MkL72NVxnn6hUrcbvZNCJBIqxw8dtk2cXmPIS4AX
UKqK1drk/NAJBzewdXUh
-----END CERTIFICATE-----
`;

const FEED_URL = "https://gdmf.apple.com/v2/pmv";
const FEED_TIMEOUT_MS = 10_000;

export interface IosRelease {
  version: string;
  devices: string[];
}

/** Fetches the releases Apple currently offers. Throws on any failure; the caller keeps its last good copy. */
export type FetchReleases = () => Promise<IosRelease[]>;

const FEED_MAX_BYTES = 2_000_000;

export const fetchAppleReleases: FetchReleases = () =>
  new Promise((resolve, reject) => {
    const req = request(FEED_URL, { ca: APPLE_ROOT_CA, timeout: FEED_TIMEOUT_MS }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`release feed answered ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > FEED_MAX_BYTES) req.destroy(new Error("release feed too large"));
        else chunks.push(chunk);
      });
      res.on("end", () => {
        try {
          resolve(parseReleaseFeed(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
        } catch (err) {
          reject(err as Error);
        }
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("release feed timed out")));
    req.on("error", reject);
    req.end();
  });

/** Reads the feed's public iOS releases; entries that aren't the expected shape are skipped. */
export function parseReleaseFeed(body: unknown): IosRelease[] {
  const sets = (body as { PublicAssetSets?: { iOS?: unknown } } | null)?.PublicAssetSets?.iOS;
  if (!Array.isArray(sets)) throw new Error("release feed has no iOS list");
  const releases: IosRelease[] = [];
  for (const entry of sets as { ProductVersion?: unknown; SupportedDevices?: unknown }[]) {
    const { ProductVersion: version, SupportedDevices: devices } = entry ?? {};
    if (typeof version !== "string" || !/^\d+(\.\d+){0,2}$/.test(version) || !Array.isArray(devices)) continue;
    releases.push({ version, devices: devices.filter((d): d is string => typeof d === "string") });
  }
  // An empty list would read as "nothing is known" and wipe a good copy; treat it as a bad answer.
  if (releases.length === 0) throw new Error("release feed lists no iOS releases");
  return releases;
}

/** Negative, zero or positive as `a` is older than, the same as, or newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The newest iOS each iPhone model can run, kept in memory and refreshed in the background
 * so reading it never waits on Apple. Until the first good fetch it knows nothing, and says so.
 */
export class IosReleases {
  private releases: IosRelease[] = [];

  constructor(
    private readonly fetchReleases: FetchReleases,
    private readonly log: (msg: string, fields?: Record<string, unknown>) => void = () => {},
  ) {}

  /** One fetch; a failure keeps the last good list. */
  async refresh(): Promise<void> {
    try {
      this.releases = await this.fetchReleases();
    } catch (err) {
      this.log("ios release feed unavailable; keeping the last copy", { error: (err as Error).message });
    }
  }

  /** The newest release for this model (e.g. "iPhone17,1"), or null if unknown. */
  latestFor(model: string | null): string | null {
    if (!model) return null;
    let latest: string | null = null;
    for (const r of this.releases) {
      if (r.devices.includes(model) && (latest === null || compareVersions(r.version, latest) > 0)) latest = r.version;
    }
    return latest;
  }

  /** Whether a phone is on the newest iOS for its model; null when that can't be told. */
  isLatest(model: string | null, osVersion: string | null): boolean | null {
    const latest = this.latestFor(model);
    if (!latest || !osVersion || !/^\d+(\.\d+){0,2}$/.test(osVersion)) return null;
    return compareVersions(osVersion, latest) >= 0;
  }
}
