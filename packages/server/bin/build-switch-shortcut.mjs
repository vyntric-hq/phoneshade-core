#!/usr/bin/env node
// Builds and signs "Phone Shade Switch", the shortcut the app runs to flip Wi-Fi and
// Bluetooth and to open a page of Settings (no app may do either itself; Shortcuts can).
// Run once on a Mac signed in to iCloud, then commit assets/phone-shade-switch.shortcut:
//
//   pnpm --filter @phoneshade/server shortcut
//
// It also keeps the unsigned shortcut in assets/unsigned, so a Mac without Node can sign it:
//
//   shortcuts sign --mode anyone --input "packages/server/assets/unsigned/Phone Shade Switch.shortcut" \
//     --output packages/server/assets/phone-shade-switch.shortcut
//
// Apple signs shared shortcuts with the signed-in iCloud account, so this can't run in CI.
// The shortcut takes one piece of text as input and does exactly one thing for it: one of
// six switch words sets or flips that switch; text that begins "settings-navigation://" (the
// address form only Settings answers) is opened as it stands; anything else is taken as the
// name of a Settings page ("WIFI") and opened as "prefs:root=WIFI", a prefix the shortcut
// writes itself. Text with a space, tab or line break in it opens nothing. It ends on "Nothing", so it
// hands no output back to whoever ran it.
// Versions (the app re-offers the shortcut to phones holding an older one):
//   2 reads the input as text first, and adds the Settings branch.
//   3 adds "wifi-toggle" and "bluetooth-toggle" (the app can't read either switch well
//     enough to choose a direction), and the empty ending.
//   4 opens "settings-navigation://" addresses too: on iOS 27 most pages below the first
//     level of Settings have only that form.
//   5 opens a page twice, two seconds apart: run from the app, Settings at times stops on
//     the screen above the page (8 of 23 opens on a phone), and a second ask has always landed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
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

/** The other address form. Only the Settings app answers it, so text that begins with it is opened whole. */
export const NAVIGATION_PREFIX = "settings-navigation://";

/** "Open <the text>." */
const openAsWritten = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.openurl</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>WFInput</key>
        <dict>
          <key>Value</key>
          <dict>
            <key>string</key><string>\uFFFC</string>
            <key>attachmentsByRange</key>
            <dict>
              <key>{0, 1}</key>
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

/** How long Settings is given to come up before it is asked the second time. */
export const SECOND_ASK_AFTER_SECONDS = 2;

/** "Wait." */
const wait = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.delay</string>
      <key>WFWorkflowActionParameters</key><dict><key>WFDelayTime</key><real>${SECOND_ASK_AFTER_SECONDS}</real></dict>
    </dict>`;

/**
 * Settings is asked twice. Started from the app it sometimes stops on the screen above the
 * page; asked again once it is up, it goes the rest of the way (DECISIONS.md, version 5).
 * Already on the page, the second ask changes nothing.
 */
const twice = (open) => open + wait + open;

/** "If the text begins with settings-navigation://: open it. Otherwise: open prefs:root=<the text>." */
const openOnePage = marker("settings-navigation", 0, `
        <key>WFCondition</key><integer>8</integer>
        <key>WFConditionalActionString</key><string>${NAVIGATION_PREFIX}</string>
        <key>WFInput</key>
        <dict>
          <key>Type</key><string>Variable</string>
          <key>Variable</key>${inputText}
        </dict>`) + twice(openAsWritten) + marker("settings-navigation", 1) + twice(openSettings) + marker("settings-navigation", 2);

/**
 * Characters no Settings address has, each of which could let a second link ride along: Open
 * URLs opens every address it finds in its text, however they are separated.
 */
export const NEVER_IN_AN_ADDRESS = [
  { name: "line break", xml: "&#10;" },
  { name: "carriage return", xml: "&#13;" },
  { name: "space", xml: "&#32;" },
  { name: "tab", xml: "&#9;" },
];

/**
 * "If the text has a line break (space, tab…) in it: do nothing. Otherwise: open the page."
 *
 * This is still the version for finding addresses on a test phone (DECISIONS.md, "The switch
 * shortcut opens Settings pages"): the release version compares the text to a fixed list.
 */
const openPage = NEVER_IN_AN_ADDRESS.reduceRight((rest, { name, xml }) => marker(`never-${name}`, 0, `
        <key>WFCondition</key><integer>99</integer>
        <key>WFConditionalActionString</key><string>${xml}</string>
        <key>WFInput</key>
        <dict>
          <key>Type</key><string>Variable</string>
          <key>Variable</key>${inputText}
        </dict>`) + marker(`never-${name}`, 1) + rest + marker(`never-${name}`, 2), openOnePage);

/** "Nothing": the shortcut's result is empty, whatever ran before. */
const nothing = `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.nothing</string>
      <key>WFWorkflowActionParameters</key><dict/>
    </dict>`;

/** The switches, each tried in turn; what is none of them is a Settings page. */
const actions = () => readInput + SWITCHES.reduceRight((rest, sw) => branch(sw, rest), openPage) + nothing;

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
  const unsigned = join(here, "..", "assets", "unsigned", "Phone Shade Switch.shortcut");
  const signed = join(here, "..", "assets", "phone-shade-switch.shortcut");
  mkdirSync(dirname(unsigned), { recursive: true });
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
