/**
 * Prints the profile each preset produces, plus what goes to the filter and the checklist.
 *   pnpm sample-profiles                      supervised phone on iOS 27.0
 *   pnpm sample-profiles --unsupervised --ios 26.4
 *   pnpm sample-profiles --out ./samples      also writes .mobileconfig files
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PRESET_IDS, readBuiltCatalog } from "@phoneshade/catalog";
import { compileControlsProfile, compileFilterProfile, resolvePlan } from "../src/index.js";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    unsupervised: { type: "boolean", default: false },
    ios: { type: "string", default: "27.0" },
    out: { type: "string" },
  },
});

const catalog = readBuiltCatalog();
const device = { supervised: !values.unsupervised, osVersion: values.ios };
const SAMPLE_ENROLLMENT = "sample-enrollment-0001";
if (values.out) mkdirSync(values.out, { recursive: true });

console.log(`Catalog ${catalog.contentHash.slice(0, 12)} · ${device.supervised ? "supervised" : "not supervised"} · iOS ${device.osVersion}\n`);
for (const preset of PRESET_IDS) {
  const plan = resolvePlan(catalog, { preset }, device);
  const profile = compileControlsProfile(plan, { enrollmentId: SAMPLE_ENROLLMENT });
  const title = preset[0]!.toUpperCase() + preset.slice(1);
  console.log(`━━ ${title} ━━`);
  console.log(`settings ${plan.profile.length} · filter ${plan.filter.length} · checklist ${plan.checklist.length} · skipped ${plan.skipped.length}`);
  if (plan.skipped.length) console.log(`skipped: ${plan.skipped.map((s) => `${s.key} (${s.reason})`).join(", ")}`);
  console.log(`filter: ${plan.filter.map((f) => f.enforcement.feature).join(", ")}`);
  if (profile) {
    console.log(`content hash ${profile.contentHash}\n`);
    console.log(profile.xml);
    if (values.out) writeFileSync(join(values.out, `phoneshade-${preset}.mobileconfig`), profile.xml);
  } else {
    console.log("(no settings profile for this preset)\n");
  }
  const filter = compileFilterProfile(plan, { enrollmentId: SAMPLE_ENROLLMENT });
  if (filter) {
    console.log(`filtering profile, content hash ${filter.contentHash}\n`);
    console.log(filter.xml);
    if (values.out) writeFileSync(join(values.out, `phoneshade-${preset}-filter.mobileconfig`), filter.xml);
  }
}
