import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script with no types of its own
import { NAVIGATION_PREFIX, NEVER_IN_AN_ADDRESS, SECOND_ASK_AFTER_SECONDS, SETTINGS_PREFIX, shortcutXml } from "../bin/build-switch-shortcut.mjs";

describe("the switch shortcut", () => {
  const xml: string = shortcutXml();

  it("opens a settings-navigation address as written, and anything else behind prefs:root=", () => {
    // Each form is opened twice (see "asks Settings twice").
    const opens = xml.split("is.workflow.actions.openurl").length - 1;
    expect(opens).toBe(4);
    // "Begins with" the one scheme only Settings answers; never "contains".
    expect(xml).toContain(`<key>WFCondition</key><integer>8</integer>\n        <key>WFConditionalActionString</key><string>${NAVIGATION_PREFIX}</string>`);
    expect(xml).toContain(`<key>string</key><string>${SETTINGS_PREFIX}￼</string>`);
    expect(NAVIGATION_PREFIX).toBe("settings-navigation://");
  });

  it("opens nothing for text with a space, tab or line break, which could carry a second link", () => {
    const firstOpen = xml.indexOf("is.workflow.actions.openurl");
    for (const { xml: character } of NEVER_IN_AN_ADDRESS) {
      const guard = xml.indexOf(`<key>WFCondition</key><integer>99</integer>\n        <key>WFConditionalActionString</key><string>${character}</string>`);
      const otherwise = xml.indexOf("<key>WFControlFlowMode</key><integer>1</integer>", guard);
      // Both Open URLs sit in the guard's Otherwise; the only action before it is the Otherwise marker.
      expect(guard).toBeGreaterThan(0);
      expect(otherwise).toBeGreaterThan(guard);
      expect(firstOpen).toBeGreaterThan(otherwise);
      const between = xml.slice(guard, otherwise).match(/<key>WFWorkflowActionIdentifier<\/key><string>([^<]+)/g) ?? [];
      expect(between).toEqual(["<key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.conditional"]);
    }
    expect(NEVER_IN_AN_ADDRESS.map((c: { name: string }) => c.name)).toEqual(["line break", "carriage return", "space", "tab"]);
  });

  it("asks Settings twice for a page, with a wait between, and never waits before a switch", () => {
    const actions = [...xml.matchAll(/<key>WFWorkflowActionIdentifier<\/key><string>is\.workflow\.actions\.([a-z.]+)/g)].map((m) => m[1]);
    const pages = actions.filter((a) => a === "openurl" || a === "delay");
    expect(pages).toEqual(["openurl", "delay", "openurl", "openurl", "delay", "openurl"]);
    expect(xml).toContain(`<key>WFDelayTime</key><real>${SECOND_ASK_AFTER_SECONDS}</real>`);
    expect(actions.indexOf("delay")).toBeGreaterThan(actions.lastIndexOf("bluetooth.set"));
  });

  it("keeps every If block closed", () => {
    const count = (mode: number) => xml.split(`<key>WFControlFlowMode</key><integer>${mode}</integer>`).length - 1;
    expect(count(0)).toBe(11);
    expect(count(1)).toBe(11);
    expect(count(2)).toBe(11);
  });

  it("is the shortcut kept unsigned for signing by hand", () => {
    const kept = readFileSync(new URL("../assets/unsigned/Phone Shade Switch.shortcut", import.meta.url), "utf8");
    expect(kept).toBe(xml);
  });
});
