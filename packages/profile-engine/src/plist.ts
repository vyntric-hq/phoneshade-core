/**
 * A deliberately small XML property list writer.
 *
 * Profiles only ever contain strings, booleans, numbers, arrays, and dictionaries,
 * so this covers exactly that. Numbers must say whether they are integers or reals,
 * because Apple rejects a <real> where it expects an <integer> and vice versa.
 * Output is byte-for-byte deterministic for the same input.
 */

export class PlistInteger {
  constructor(readonly value: number) {
    if (!Number.isSafeInteger(value)) throw new TypeError(`not an integer: ${value}`);
  }
}

export class PlistReal {
  constructor(readonly value: number) {
    if (!Number.isFinite(value)) throw new TypeError(`not a finite number: ${value}`);
  }
}

/** Raw bytes, written as base64 <data>. Used only for command payloads and enrollment identities. */
export class PlistData {
  constructor(readonly bytes: Uint8Array) {}
}

export type PlistValue = string | boolean | PlistInteger | PlistReal | PlistData | readonly PlistValue[] | PlistDict;
export interface PlistDict {
  readonly [key: string]: PlistValue;
}

// XML 1.0 allows tab, newline, carriage return and everything from U+0020 up,
// except the surrogate halves and U+FFFE/U+FFFF.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function escapeXml(text: string): string {
  if (INVALID_XML_CHARS.test(text)) throw new TypeError("text contains a character XML cannot hold");
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function write(value: PlistValue, depth: number, out: string[]): void {
  const pad = "\t".repeat(depth);
  if (typeof value === "string") out.push(`${pad}<string>${escapeXml(value)}</string>`);
  else if (typeof value === "boolean") out.push(`${pad}<${value ? "true" : "false"}/>`);
  else if (value instanceof PlistInteger) out.push(`${pad}<integer>${value.value}</integer>`);
  else if (value instanceof PlistReal) out.push(`${pad}<real>${value.value}</real>`);
  else if (value instanceof PlistData) out.push(`${pad}<data>${Buffer.from(value.bytes).toString("base64")}</data>`);
  else if (Array.isArray(value)) {
    out.push(`${pad}<array>`);
    for (const item of value as readonly PlistValue[]) write(item, depth + 1, out);
    out.push(`${pad}</array>`);
  } else if (typeof value === "object" && value !== null) {
    out.push(`${pad}<dict>`);
    for (const [k, v] of Object.entries(value)) {
      out.push(`${pad}\t<key>${escapeXml(k)}</key>`);
      write(v, depth + 1, out);
    }
    out.push(`${pad}</dict>`);
  } else {
    throw new TypeError(`cannot write ${typeof value} to a property list`);
  }
}

export function toPlistXml(root: PlistDict): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
  ];
  write(root, 0, out);
  out.push("</plist>", "");
  return out.join("\n");
}
