import { describe, expect, it } from "vitest";
import { uuidV5 } from "../src/uuid.js";
import { compareVersions } from "../src/version.js";

describe("uuidV5", () => {
  it("matches the RFC 9562 test vector", () => {
    // RFC 9562 appendix A.4: v5 of "www.example.com" in the DNS namespace.
    expect(uuidV5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ED6657D-E927-568B-95E1-2665A8AEA6A2");
  });
});

describe("compareVersions", () => {
  it("compares numerically, not as text", () => {
    expect(compareVersions("26.10", "26.9")).toBe(1);
    expect(compareVersions("27", "27.0.0")).toBe(0);
    expect(compareVersions("26.4", "27.0")).toBe(-1);
  });
});
