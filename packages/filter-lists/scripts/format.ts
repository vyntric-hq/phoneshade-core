/**
 * The PSBL block list format read by PhoneShadeFilterKit:
 *   "PSBL" | u32 version = 1 | u32 count | count × u32 offsets | domains, concatenated
 * All integers little-endian. Domains are lowercase ASCII, sorted bytewise, deduplicated,
 * with no domain that is already covered by a parent domain in the same list. Offsets are
 * relative to the start of the domain section; domain i runs to offset i + 1, the last to the end.
 */
export function encodeList(domains: Iterable<string>): Buffer {
  const sorted = [...new Set(domains)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const set = new Set(sorted);
  const kept = sorted.filter((d) => !parents(d).some((p) => set.has(p)));
  const strings = kept.map((d) => Buffer.from(d, "ascii"));
  const header = Buffer.alloc(12 + 4 * kept.length);
  header.write("PSBL", 0, "ascii");
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(kept.length, 8);
  let offset = 0;
  strings.forEach((s, i) => {
    header.writeUInt32LE(offset, 12 + 4 * i);
    offset += s.length;
  });
  return Buffer.concat([header, ...strings]);
}

export function decodeList(buf: Buffer): string[] {
  if (buf.toString("ascii", 0, 4) !== "PSBL" || buf.readUInt32LE(4) !== 1) throw new Error("not a PSBL v1 list");
  const count = buf.readUInt32LE(8);
  const base = 12 + 4 * count;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const start = buf.readUInt32LE(12 + 4 * i);
    const end = i + 1 < count ? buf.readUInt32LE(12 + 4 * (i + 1)) : buf.length - base;
    out.push(buf.toString("ascii", base + start, base + end));
  }
  return out;
}

function parents(domain: string): string[] {
  const labels = domain.split(".");
  return labels.slice(1).map((_, i) => labels.slice(i + 1).join("."));
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;

/** Reads hosts, plain-domain, and "*.domain" wildcard lists; skips comments and anything that isn't a domain. */
export function parseDomains(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    let line = raw.replace(/#.*/, "").trim().toLowerCase();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length === 2 && (parts[0] === "0.0.0.0" || parts[0] === "127.0.0.1")) line = parts[1]!;
    line = line.replace(/^\*\./, "").replace(/\.$/, "");
    if (DOMAIN.test(line) && line !== "localhost") out.push(line);
  }
  return out;
}
