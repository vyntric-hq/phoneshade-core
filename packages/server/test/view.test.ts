import { describe, expect, it } from "vitest";
import { readBuiltCatalog } from "@phoneshade/catalog";
import type { Plan } from "@phoneshade/profile-engine";
import { checklistOnPhone } from "../src/domain/view.js";

describe("the checklist a phone is shown", () => {
  const manual = readBuiltCatalog().entries.filter((e) => e.enforcement.kind === "manual") as Plan["checklist"];
  const keys = (osVersion: string | null) => checklistOnPhone(manual, osVersion).map((e) => e.key);

  it("leaves out a setting the phone's iOS version doesn't have", () => {
    expect(keys("26.4")).toContain("manual.lockScreen.accessories");
    expect(keys("27.2.1")).not.toContain("manual.lockScreen.accessories");
    expect(keys("26.4")).not.toContain("manual.siri.excludedApps");
    expect(keys("27.2.1")).toContain("manual.siri.excludedApps");
    expect(keys("27.2.1")).toContain("manual.analytics.improveSiri");
  });

  it("leaves nothing out until the phone has reported its version", () => {
    expect(keys(null)).toEqual(manual.map((e) => e.key));
    expect(keys("unknown")).toEqual(manual.map((e) => e.key));
  });
});
