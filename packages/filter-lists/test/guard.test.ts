import { describe, expect, it } from "vitest";
import { problems } from "../scripts/guard.js";

const many = (n: number, tag = "t") => Array.from({ length: n }, (_, i) => `${tag}${i}.example`);

describe("the check before lists are shipped or signed", () => {
  const neverBlock = ["apple.com", "itunes.apple.com", "dns.quad9.net"];

  it("passes ordinary day-to-day change", () => {
    expect(problems({ features: { trackers: [...many(1100), "ads.apple.com"] }, previous: { trackers: 1000 }, neverBlock })).toEqual([]);
  });

  it("stops a list that would cut off a protected domain, directly or from above", () => {
    expect(problems({ features: { ads: ["apple.com"] }, previous: {}, neverBlock })).toEqual([
      "ads would block apple.com (entry apple.com)",
      "ads would block itunes.apple.com (entry apple.com)",
    ]);
    expect(problems({ features: { ads: ["quad9.net"] }, previous: {}, neverBlock })).toEqual(["ads would block dns.quad9.net (entry quad9.net)"]);
    expect(problems({ features: { ads: ["com"] }, previous: {}, neverBlock: ["apple.com"] })).toEqual(["ads would block apple.com (entry com)"]);
  });

  it("stops a list that balloons or collapses overnight, but lets small lists move", () => {
    expect(problems({ features: { trackers: many(1600) }, previous: { trackers: 1000 }, neverBlock })).toEqual(["trackers grew from 1000 to 1600"]);
    expect(problems({ features: { trackers: many(400) }, previous: { trackers: 1000 }, neverBlock })).toEqual(["trackers shrank from 1000 to 400"]);
    expect(problems({ features: { social: many(60) }, previous: { social: 20 }, neverBlock })).toEqual([]);
  });
});
