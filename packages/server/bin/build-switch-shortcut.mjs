#!/usr/bin/env node
// Builds and signs "Phone Shade Switch", the shortcut the app runs to flip Wi-Fi and
// Bluetooth (no app may switch them itself; Shortcuts can). Run once on a Mac signed in
// to iCloud, then commit assets/phone-shade-switch.shortcut:
//
//   pnpm --filter @phoneshade/server shortcut
//
// Apple signs shared shortcuts with the signed-in iCloud account, so this can't run in CI.
// The shortcut takes one word as input and does exactly one thing for it; nothing else.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SWITCHES = [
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

/** "If the input is <word>: set the switch. End if." */
const branch = ({ input, action, on }) => `
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.conditional</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>GroupingIdentifier</key><string>${groupId(input)}</string>
        <key>WFControlFlowMode</key><integer>0</integer>
        <key>WFCondition</key><integer>4</integer>
        <key>WFConditionalActionString</key><string>${esc(input)}</string>
        <key>WFInput</key>
        <dict>
          <key>Type</key><string>Variable</string>
          <key>Variable</key>
          <dict>
            <key>Value</key><dict><key>Type</key><string>ExtensionInput</string></dict>
            <key>WFSerializationType</key><string>WFTextTokenAttachment</string>
          </dict>
        </dict>
      </dict>
    </dict>
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>${action}</string>
      <key>WFWorkflowActionParameters</key><dict><key>OnValue</key><${on}/></dict>
    </dict>
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.conditional</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>GroupingIdentifier</key><string>${groupId(input)}</string>
        <key>WFControlFlowMode</key><integer>2</integer>
      </dict>
    </dict>`;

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
  <array>${SWITCHES.map(branch).join("")}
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
