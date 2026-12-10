import { describe, expect, it } from "vitest";
import { resolvePlan, SelectionError } from "../src/plan.js";
import { fixture, SUPERVISED_27, UNSUPERVISED_26 } from "./helpers.js";

const keys = (items: { key: string }[]) => items.map((i) => i.key);

describe("resolvePlan", () => {
  it("splits a preset by who enforces each item", () => {
    const plan = resolvePlan(fixture, { preset: "basic" }, SUPERVISED_27);
    expect(keys(plan.profile)).toEqual(["restrictions.forceLimitAdTracking"]);
    expect(keys(plan.filter)).toEqual(["filter.trackers"]);
    expect(keys(plan.checklist)).toEqual(["manual.protection.findMy"]);
    expect(plan.skipped).toEqual([]);
  });

  it("reports supervision-only items as skipped on an unsupervised phone, never drops them silently", () => {
    const plan = resolvePlan(fixture, { preset: "maximum" }, UNSUPERVISED_26);
    expect(keys(plan.profile)).not.toContain("restrictions.allowAirDrop");
    expect(plan.skipped).toContainEqual({ key: "restrictions.allowAirDrop", reason: "needs_supervision" });
  });

  it("skips settings newer than the phone's iOS", () => {
    const plan = resolvePlan(fixture, { preset: "basic", turnedOn: ["restrictions.allowSiriAI"] }, UNSUPERVISED_26);
    expect(plan.skipped).toEqual([{ key: "restrictions.allowSiriAI", reason: "needs_newer_ios" }]);
    const newer = resolvePlan(fixture, { preset: "basic", turnedOn: ["restrictions.allowSiriAI"] }, SUPERVISED_27);
    expect(keys(newer.profile)).toContain("restrictions.allowSiriAI");
  });

  it("applies the user's own toggles on top of the preset", () => {
    const plan = resolvePlan(
      fixture,
      { preset: "enhanced", turnedOff: ["restrictions.safariAcceptCookies"], turnedOn: ["restrictions.allowSiriAI"] },
      SUPERVISED_27,
    );
    expect(keys(plan.profile)).toEqual(["restrictions.forceLimitAdTracking", "restrictions.allowSiriAI"]);
  });

  it("only blocks the camera through its quick control, on any phone", () => {
    expect(keys(resolvePlan(fixture, { preset: "maximum" }, SUPERVISED_27).profile)).not.toContain("restrictions.allowCamera");
    expect(keys(resolvePlan(fixture, { preset: "basic", cameraOff: true }, SUPERVISED_27).profile)).toContain("restrictions.allowCamera");
    const unsupervised = resolvePlan(fixture, { preset: "basic", cameraOff: true }, UNSUPERVISED_26);
    expect(keys(unsupervised.profile)).toContain("restrictions.allowCamera");
  });

  it("refuses unknown, non-toggleable, or contradictory toggles", () => {
    expect(() => resolvePlan(fixture, { preset: "basic", turnedOn: ["restrictions.allowChat"] }, SUPERVISED_27)).toThrow(SelectionError);
    expect(() => resolvePlan(fixture, { preset: "basic", turnedOn: ["restrictions.allowCamera"] }, SUPERVISED_27)).toThrow(/can't be toggled/);
    expect(() =>
      resolvePlan(fixture, { preset: "basic", turnedOn: ["restrictions.allowSiriAI"], turnedOff: ["restrictions.allowSiriAI"] }, SUPERVISED_27),
    ).toThrow(/both on and off/);
  });

  it("steps filtering aside, visibly, when the user brings their own DNS service", () => {
    const plan = resolvePlan(fixture, { preset: "basic", ownDnsService: true }, SUPERVISED_27);
    expect(plan.filter).toEqual([]);
    expect(plan.skipped).toContainEqual({ key: "filter.trackers", reason: "own_dns_service" });
  });

  it("holds back what the person hasn't agreed to, says so, and only asks about what the phone could take", () => {
    const held = ["restrictions.forceLimitAdTracking", "filter.trackers", "restrictions.allowAirDrop", "manual.protection.findMy"];
    const plan = resolvePlan(fixture, { preset: "maximum", heldBack: held }, UNSUPERVISED_26);
    expect(keys(plan.profile)).not.toContain("restrictions.forceLimitAdTracking");
    expect(keys(plan.filter)).not.toContain("filter.trackers");
    expect(plan.skipped).toContainEqual({ key: "restrictions.forceLimitAdTracking", reason: "waiting_for_you" });
    expect(plan.skipped).toContainEqual({ key: "filter.trackers", reason: "waiting_for_you" });
    // It can't apply here at all, so that is the reason given, and steps done by hand are never held.
    expect(plan.skipped).toContainEqual({ key: "restrictions.allowAirDrop", reason: "needs_supervision" });
    expect(keys(plan.checklist)).toContain("manual.protection.findMy");
  });

  it("rejects a malformed iOS version", () => {
    expect(() => resolvePlan(fixture, { preset: "basic" }, { supervised: true, osVersion: "27; rm" })).toThrow(RangeError);
  });
});
