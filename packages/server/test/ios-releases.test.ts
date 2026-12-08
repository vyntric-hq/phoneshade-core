import { describe, expect, it } from "vitest";
import { compareVersions, IosReleases, parseReleaseFeed } from "../src/apple/ios-releases.js";

describe("iOS releases", () => {
  it("reads Apple's feed and skips entries that aren't the expected shape", () => {
    const releases = parseReleaseFeed({
      PublicAssetSets: {
        iOS: [
          { ProductVersion: "27.2.1", SupportedDevices: ["iPhone17,1", 7] },
          { ProductVersion: "not a version", SupportedDevices: ["iPhone17,1"] },
          { ProductVersion: "26.7" },
          null,
        ],
      },
    });
    expect(releases).toEqual([{ version: "27.2.1", devices: ["iPhone17,1"] }]);
    expect(() => parseReleaseFeed({})).toThrow();
    expect(() => parseReleaseFeed({ PublicAssetSets: { iOS: [] } })).toThrow();
  });

  it("compares versions by number, not by text", () => {
    expect(compareVersions("26.10", "26.9")).toBeGreaterThan(0);
    expect(compareVersions("27", "27.0.0")).toBe(0);
    expect(compareVersions("26.7.3", "27.0")).toBeLessThan(0);
  });

  it("knows nothing until a fetch works, and keeps the last good list when one fails", async () => {
    let next: () => Promise<{ version: string; devices: string[] }[]> = async () => {
      throw new Error("offline");
    };
    const releases = new IosReleases(() => next());
    await releases.refresh();
    expect(releases.isLatest("iPhone17,1", "27.2")).toBeNull();

    next = async () => [{ version: "27.2.1", devices: ["iPhone17,1"] }];
    await releases.refresh();
    expect(releases.isLatest("iPhone17,1", "27.2.1")).toBe(true);
    expect(releases.isLatest("iPhone17,1", "27.3")).toBe(true);
    expect(releases.isLatest("iPhone17,1", "27.2")).toBe(false);
    expect(releases.isLatest("iPhone9,9", "27.2.1")).toBeNull();
    expect(releases.isLatest(null, "27.2.1")).toBeNull();

    next = async () => {
      throw new Error("offline again");
    };
    await releases.refresh();
    expect(releases.latestFor("iPhone17,1")).toBe("27.2.1");
  });
});
