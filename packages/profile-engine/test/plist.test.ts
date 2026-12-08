import { describe, expect, it } from "vitest";
import { escapeXml, PlistInteger, PlistReal, toPlistXml } from "../src/plist.js";

describe("property list writer", () => {
  it("escapes markup characters so text can't become structure", () => {
    expect(escapeXml(`a & b <key>x</key> "q" 'q'`)).toBe(`a &amp; b &lt;key&gt;x&lt;/key&gt; "q" 'q'`);
    const xml = toPlistXml({ "</key><true/><key>": "</string><true/>" });
    expect(xml).toContain("<key>&lt;/key&gt;&lt;true/&gt;&lt;key&gt;</key>");
    expect(xml).toContain("<string>&lt;/string&gt;&lt;true/&gt;</string>");
    expect(xml.match(/<true\/>/g)).toBeNull();
  });

  it("refuses characters XML can't carry rather than writing a broken file", () => {
    expect(() => escapeXml("bell\u0007")).toThrow();
    expect(() => escapeXml("lone \uD800 surrogate")).toThrow();
    expect(escapeXml("tab\tnewline\n emoji 🙂")).toBe("tab\tnewline\n emoji 🙂");
  });

  it("keeps integers and reals distinct", () => {
    const xml = toPlistXml({ a: new PlistInteger(2), b: new PlistReal(1.5), c: new PlistReal(2) });
    expect(xml).toContain("<integer>2</integer>");
    expect(xml).toContain("<real>1.5</real>");
    expect(xml).toContain("<real>2</real>");
    expect(() => new PlistInteger(1.5)).toThrow();
    expect(() => new PlistReal(Number.NaN)).toThrow();
  });

  it("writes nested arrays and dictionaries", () => {
    expect(toPlistXml({ list: [true, "x", { k: false }], empty: [] })).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
      <plist version="1.0">
      <dict>
      	<key>list</key>
      	<array>
      		<true/>
      		<string>x</string>
      		<dict>
      			<key>k</key>
      			<false/>
      		</dict>
      	</array>
      	<key>empty</key>
      	<array>
      	</array>
      </dict>
      </plist>
      "
    `);
  });
});
