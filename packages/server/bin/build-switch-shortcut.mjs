#!/usr/bin/env node
// Builds and signs "Phone Shade Switch", the shortcut the app runs to flip Wi-Fi and
// Bluetooth and to open a page of Settings (no app may do either itself; Shortcuts can).
// Run once on a Mac signed in to iCloud, then commit assets/phone-shade-switch.shortcut:
//
//   pnpm --filter @phoneshade/server shortcut
//
// Apple signs shared shortcuts with the signed-in iCloud account, so this can't run in CI.
// The shortcut takes one piece of text as input and does exactly one thing for it: one of
// six switch words sets or flips that switch; anything else is taken as the name of a
// Settings page ("WIFI") and opened as "prefs:root=WIFI". It always writes that prefix
// itself, so it can open a page of Settings and nothing else. It ends on "Nothing", so it
// hands no output back to whoever ran it.
// Versions (the app re-offers the shortcut to phones holding an older one):
//   2 reads the input as text first, and adds the Settings branch.
//   3 adds "wifi-toggle" and "bluetooth-toggle" (the app can't read either switch well
//     enough to choose a direction), and the empty ending.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SWITCHES = [
  { input: "wifi-toggle", action: "is.workflow.actions.wifi.set" },
  { input: "bluetooth-toggle", action: "is.workflow.actions.bluetooth.set" },
  { input: "wifi-on", action: "is.workflow.actions.wifi.set", on: true },
  { input: "wifi-off", action: "is.workflow.actions.wifi.set", on: false },
  { input: "bluetooth-on", action: "is.workflow.actions.bluetooth.set", on: true },
  { input: "bluetooth-off", action: "is.workflow.actions.bluetooth.set", on: false },
];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const groupId = (input) => {
  const h = createHash("sha256").update(`phoneshade-switch:${input}`).digest("hex").toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** The text the shortcut was run with, as the output of its first action. */
const TEXT_ID = groupId("input-text");
const inputText = `
          <dict>
            <key>Value</key>
            <dict>
              <key>Type</key><string>ActionOutput</string>
              <key>OutputName</key><string>Text</string>
              <key>OutputUUID</key><string>${TEXT_ID}</string>
            </dict>
            <key>WFSerializationType</key><string>WFTextTokenAttachment</string>
          </dict>`;

/** "Get text from the shortcut's input." */
const readInput = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.detect.text</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>UUID</key><string>${TEXT_ID}</string>
        <key>WFInput</key>
        <dict>
          <key>Value</key><dict><key>Type</key><string>ExtensionInput</string></dict>
          <key>WFSerializationType</key><string>WFTextTokenAttachment</string>
        </dict>
      </dict>
    </dict>`;

/** One marker of an If block: 0 opens it (with its condition), 1 is Otherwise, 2 ends it. */
const marker = (word, mode, condition = "") => `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.conditional</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>GroupingIdentifier</key><string>${groupId(word)}</string>
        <key>WFControlFlowMode</key><integer>${mode}</integer>${condition}
      </dict>
    </dict>`;

/** "If the text is <word>: set the switch on or off, or to its other position. Otherwise: <rest>. End if." */
const branch = ({ input, action, on }, rest) =>
  marker(input, 0, `
        <key>WFCondition</key><integer>4</integer>
        <key>WFConditionalActionString</key><string>${esc(input)}</string>
        <key>WFInput</key>
        <dict>
          <key>Type</key><string>Variable</string>
          <key>Variable</key>${inputText}
        </dict>`) + `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>${action}</string>
      <key>WFWorkflowActionParameters</key><dict>${on === undefined ? "<key>operation</key><string>toggle</string>" : `<key>OnValue</key><${on}/>`}</dict>
    </dict>` + marker(input, 1) + rest + marker(input, 2);

/** What every Settings address starts with; the shortcut writes it, the caller never does. */
export const SETTINGS_PREFIX = "prefs:root=";

/** "Open prefs:root=<the text>." The text sits at the one placeholder after the prefix. */
const openSettings = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.openurl</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>WFInput</key>
        <dict>
          <key>Value</key>
          <dict>
            <key>string</key><string>${SETTINGS_PREFIX}\uFFFC</string>
            <key>attachmentsByRange</key>
            <dict>
              <key>{${SETTINGS_PREFIX.length}, 1}</key>
              <dict>
                <key>Type</key><string>ActionOutput</string>
                <key>OutputName</key><string>Text</string>
                <key>OutputUUID</key><string>${TEXT_ID}</string>
              </dict>
            </dict>
          </dict>
          <key>WFSerializationType</key><string>WFTextTokenString</string>
        </dict>
      </dict>
    </dict>`;

/** "Nothing": the shortcut's result is empty, whatever ran before. */
const nothing = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.nothing</string>
      <key>WFWorkflowActionParameters</key><dict/>
    </dict>`;

/** The switches, each tried in turn; what is none of them is a Settings page. */
const actions = () => readInput + SWITCHES.reduceRight((rest, sw) => branch(sw, rest), openSettings) + nothing;

export const shortcutXml = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>WFWorkflowClientVersion</key><string>2607.0.2</string>
  <key>WFWorkflowMinimumClientVersion</key><integer>900</integer>
  <key>WFWorkflowMinimumClientVersionString</key><string>900</string>
  <key>WFWorkflowIcon</key>
  <dict>
    <key>WFWorkflowIconStartColor</key><integer>1263359489</integer>
    <key>WFWorkflowIconGlyphNumber</key><integer>59771</integer>
  </dict>
  <key>WFWorkflowImportQuestions</key><array/>
  <key>WFWorkflowTypes</key><array/>
  <key>WFQuickActionSurfaces</key><array/>
  <key>WFWorkflowHasShortcutInputVariables</key><true/>
  <key>WFWorkflowInputContentItemClasses</key><array><string>WFStringContentItem</string></array>
  <key>WFWorkflowOutputContentItemClasses</key><array/>
  <key>WFWorkflowHasOutputFallback</key><false/>
  <key>WFWorkflowActions</key>
  <array>${actions()}
  </array>
</dict>
</plist>
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const unsigned = join(mkdtempSync(join(tmpdir(), "phoneshade-shortcut-")), "Phone Shade Switch.shortcut");
  const signed = join(here, "..", "assets", "phone-shade-switch.shortcut");
  mkdirSync(dirname(signed), { recursive: true });
  writeFileSync(unsigned, shortcutXml());
  try {
    execFileSync("shortcuts", ["sign", "--mode", "anyone", "--input", unsigned, "--output", signed], { stdio: ["ignore", "inherit", "pipe"], timeout: 120_000 });
  } catch (err) {
    console.error(String(err.stderr ?? err.message).split("\n").filter((l) => l && !l.includes("Unrecognized attribute")).join("\n"));
    console.error("\nSigning failed. Sign in to iCloud on this Mac (System Settings, top of the list), open the Shortcuts app once, then run this again.");
    process.exit(1);
  }
  console.log(`Signed: ${signed}\nCommit it and deploy; the app offers the shortcut as soon as the server has it.`);
}
