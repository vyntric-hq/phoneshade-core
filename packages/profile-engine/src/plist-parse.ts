import { PlistData, PlistInteger, PlistReal } from "./plist.js";

/**
 * A strict reader for XML property lists, the counterpart of the writer in plist.ts.
 *
 * The management server uses it to re-read every command it is about to send, so the
 * safety rules are checked against the exact bytes that leave the server rather than
 * the objects that produced them. It also reads replies from phones, which are untrusted,
 * so it accepts only the plain property list elements, rejects anything else, and limits
 * nesting depth and size.
 */

export type ParsedPlistValue =
  | string
  | boolean
  | PlistInteger
  | PlistReal
  | PlistData
  | Date
  | ParsedPlistValue[]
  | ParsedPlistDict;
export interface ParsedPlistDict {
  [key: string]: ParsedPlistValue;
}

export class PlistParseError extends Error {
  override name = "PlistParseError";
}

const MAX_DEPTH = 32;
const MAX_LENGTH = 4 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeText(raw: string): string {
  if (raw.includes("<")) throw new PlistParseError("unexpected markup inside text");
  const text = raw.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]+);/g, (_, ref: string) => {
    if (ref.startsWith("#")) {
      const cp = ref.startsWith("#x") ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      if (!isXmlChar(cp)) throw new PlistParseError(`character reference &${ref}; is not allowed in XML`);
      return String.fromCodePoint(cp);
    }
    const named = ENTITIES[ref];
    if (named === undefined) throw new PlistParseError(`unknown entity &${ref};`);
    return named;
  });
  for (const ch of text) {
    if (!isXmlChar(ch.codePointAt(0)!)) throw new PlistParseError("text holds a character XML doesn't allow");
  }
  return text;
}

/** XML 1.0 Char: tab, newline, carriage return, and U+0020 up, minus surrogates and U+FFFE/U+FFFF. */
function isXmlChar(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

class Reader {
  pos = 0;
  constructor(readonly src: string) {}

  skipSpaceAndComments(): void {
    for (;;) {
      while (this.pos < this.src.length && /\s/.test(this.src[this.pos]!)) this.pos++;
      if (this.src.startsWith("<!--", this.pos)) {
        const end = this.src.indexOf("-->", this.pos + 4);
        if (end < 0) throw new PlistParseError("unterminated comment");
        this.pos = end + 3;
      } else return;
    }
  }

  /** Reads the next tag, returning its name and whether it is self-closing or a closing tag. */
  tag(): { name: string; closing: boolean; empty: boolean } {
    this.skipSpaceAndComments();
    if (this.src[this.pos] !== "<") throw new PlistParseError(`expected a tag at ${this.pos}`);
    const end = this.src.indexOf(">", this.pos);
    if (end < 0) throw new PlistParseError("unterminated tag");
    const inner = this.src.slice(this.pos + 1, end);
    this.pos = end + 1;
    const m = /^(\/?)([a-z]+)(?:\s+version="1\.0")?\s*(\/?)$/.exec(inner);
    if (!m) throw new PlistParseError(`unsupported tag <${inner.slice(0, 40)}>`);
    if (m[1] && m[3]) throw new PlistParseError("tag is both closing and empty");
    return { name: m[2]!, closing: m[1] === "/", empty: m[3] === "/" };
  }

  text(name: string): string {
    const close = `</${name}>`;
    const end = this.src.indexOf(close, this.pos);
    if (end < 0) throw new PlistParseError(`missing ${close}`);
    const raw = this.src.slice(this.pos, end);
    this.pos = end + close.length;
    return decodeText(raw);
  }

  value(depth: number): ParsedPlistValue {
    if (depth > MAX_DEPTH) throw new PlistParseError("nested too deeply");
    const t = this.tag();
    if (t.closing) throw new PlistParseError(`unexpected </${t.name}>`);
    switch (t.name) {
      case "true":
      case "false":
        if (!t.empty) throw new PlistParseError(`<${t.name}> must be empty`);
        return t.name === "true";
      case "string":
        return t.empty ? "" : this.text("string");
      case "integer": {
        const s = t.empty ? "" : this.text("integer").trim();
        if (!/^[+-]?\d+$/.test(s)) throw new PlistParseError(`bad integer "${s}"`);
        const n = Number(s);
        if (!Number.isSafeInteger(n)) throw new PlistParseError(`integer out of range "${s}"`);
        return new PlistInteger(n);
      }
      case "real": {
        const s = t.empty ? "" : this.text("real").trim();
        const n = Number(s);
        if (s === "" || !Number.isFinite(n)) throw new PlistParseError(`bad real "${s}"`);
        return new PlistReal(n);
      }
      case "data": {
        const s = t.empty ? "" : this.text("data").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new PlistParseError("bad base64 data");
        return new PlistData(new Uint8Array(Buffer.from(s, "base64")));
      }
      case "date": {
        const s = this.text("date").trim();
        const d = new Date(s);
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s) || Number.isNaN(d.getTime())) {
          throw new PlistParseError(`bad date "${s}"`);
        }
        return d;
      }
      case "array": {
        const items: ParsedPlistValue[] = [];
        if (t.empty) return items;
        for (;;) {
          this.skipSpaceAndComments();
          if (this.src.startsWith("</array>", this.pos)) {
            this.pos += "</array>".length;
            return items;
          }
          items.push(this.value(depth + 1));
        }
      }
      case "dict": {
        // A null-prototype object, so keys like "__proto__" from a phone are plain keys.
        const dict = Object.create(null) as ParsedPlistDict;
        if (t.empty) return dict;
        for (;;) {
          this.skipSpaceAndComments();
          if (this.src.startsWith("</dict>", this.pos)) {
            this.pos += "</dict>".length;
            return dict;
          }
          const k = this.tag();
          if (k.name !== "key" || k.closing) throw new PlistParseError("expected <key> in <dict>");
          const key = k.empty ? "" : this.text("key");
          if (Object.hasOwn(dict, key)) throw new PlistParseError(`duplicate key ${key}`);
          dict[key] = this.value(depth + 1);
        }
      }
      default:
        throw new PlistParseError(`unsupported element <${t.name}>`);
    }
  }
}

/** Parses an XML property list whose root is a dictionary. */
export function parsePlistXml(xml: string): ParsedPlistDict {
  if (xml.length > MAX_LENGTH) throw new PlistParseError("property list too large");
  let src = xml.replace(/^\uFEFF/, "");
  const prolog = /^\s*<\?xml version="1\.0" encoding="UTF-8"\?>\s*(<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">)?/i.exec(src);
  if (!prolog) throw new PlistParseError("missing XML declaration");
  src = src.slice(prolog[0].length);
  const r = new Reader(src);
  const open = r.tag();
  if (open.name !== "plist" || open.closing || open.empty) throw new PlistParseError("missing <plist>");
  const root = r.value(0);
  const close = r.tag();
  if (close.name !== "plist" || !close.closing) throw new PlistParseError("missing </plist>");
  r.skipSpaceAndComments();
  if (r.pos !== src.length) throw new PlistParseError("content after </plist>");
  if (typeof root !== "object" || root === null || Array.isArray(root) || root instanceof Date || root instanceof PlistData || root instanceof PlistInteger || root instanceof PlistReal) {
    throw new PlistParseError("root must be a dictionary");
  }
  return root;
}

export function isDict(v: ParsedPlistValue | undefined): v is ParsedPlistDict {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !(v instanceof PlistData) &&
    !(v instanceof PlistInteger) &&
    !(v instanceof PlistReal)
  );
}
