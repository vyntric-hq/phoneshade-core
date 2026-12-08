import { describe, expect, it } from "vitest";
import { decodeList, encodeList, parseDomains } from "../scripts/format.js";

describe("PSBL format", () => {
  it("round-trips sorted, deduplicated domains and drops ones a parent already covers", () => {
    const bin = encodeList(["b.example.com", "a.test", "example.com", "a.test", "ads.example.com"]);
    expect(decodeList(bin)).toEqual(["a.test", "example.com"]);
    expect(bin.toString("ascii", 0, 4)).toBe("PSBL");
  });

  it("encodes an empty list", () => {
    expect(decodeList(encodeList([]))).toEqual([]);
  });
});

describe("parseDomains", () => {
  it("reads hosts, plain and wildcard lines and ignores the rest", () => {
    const text = "# comment\n0.0.0.0 tracker.example\n*.ads.example.com\nplain.example.org\nlocalhost\nnot a domain\n||adblock^\n";
    expect(parseDomains(text)).toEqual(["tracker.example", "ads.example.com", "plain.example.org"]);
  });
});
