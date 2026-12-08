import { describe, expect, it } from "vitest";
import { enrollmentIdFromSignature } from "../src/mdm/signature.js";
import { phoneSignature } from "./harness.js";

describe("Mdm-Signature", () => {
  it("names the enrollment the signing identity was issued for", async () => {
    expect(enrollmentIdFromSignature(await phoneSignature("e_abcdefgh12345678", "<plist/>"))).toBe("e_abcdefgh12345678");
  });

  it("gives nothing for garbage or a missing header", () => {
    expect(enrollmentIdFromSignature(undefined)).toBeNull();
    expect(enrollmentIdFromSignature("AAAA")).toBeNull();
    expect(enrollmentIdFromSignature("not base64 at all")).toBeNull();
  });
});
