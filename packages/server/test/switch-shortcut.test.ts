import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script with no types of its own
import { NAVIGATION_PREFIX, SETTINGS_PREFIX, shortcutXml } from "../bin/build-switch-shortcut.mjs";

describe("the switch shortcut", () => {
  const xml: string = shortcutXml();

  it("opens a settings-navigation address as written, and anything else behind prefs:root=", () => {
    const opens = xml.split("is.workflow.actions.openurl").length - 1;
    expect(opens).toBe(2);
    // "Begins with" the one scheme only Settings answers; never "contains".
    expect(xml).toContain(`<key>WFCondition</key><integer>8</integer>\n        <key>WFConditionalActionString</key><string>${NAVIGATION_PREFIX}</string>`);
    expect(xml).toContain(`<key>string</key><string>${SETTINGS_PREFIX}￼</string>`);
    expect(NAVIGATION_PREFIX).toBe("settings-navigation://");
  });

  it("opens nothing for text with a second line, which could be a link to anywhere", () => {
    const guard = xml.indexOf("<key>WFCondition</key><integer>99</integer>\n        <key>WFConditionalActionString</key><string>&#10;</string>");
    const otherwise = xml.indexOf("<key>WFControlFlowMode</key><integer>1</integer>", guard);
    const firstOpen = xml.indexOf("is.workflow.actions.openurl");
    // Both Open URLs sit in the guard's Otherwise; nothing sits in its If.
    expect(guard).toBeGreaterThan(0);
    expect(otherwise).toBeGreaterThan(guard);
    expect(firstOpen).toBeGreaterThan(otherwise);
    // The only action between the guard and its Otherwise is the Otherwise marker itself.
    const between = xml.slice(guard, otherwise).match(/<key>WFWorkflowActionIdentifier<\/key><string>([^<]+)/g) ?? [];
    expect(between).toEqual(["<key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.conditional"]);
  });

  it("keeps every If block closed", () => {
    const count = (mode: number) => xml.split(`<key>WFControlFlowMode</key><integer>${mode}</integer>`).length - 1;
    expect(count(0)).toBe(8);
    expect(count(1)).toBe(8);
    expect(count(2)).toBe(8);
  });

  it("is the shortcut kept unsigned for signing by hand", () => {
    const kept = readFileSync(new URL("../assets/unsigned/Phone Shade Switch.shortcut", import.meta.url), "utf8");
    expect(kept).toBe(xml);
  });
});
