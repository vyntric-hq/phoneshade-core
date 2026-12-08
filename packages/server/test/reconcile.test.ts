import { describe, expect, it } from "vitest";
import type { DesiredProfile } from "../src/domain/desired.js";
import { driftedProfiles, reconcileActions } from "../src/domain/reconcile.js";
import type { DeviceProfile } from "../src/store/enrollments.js";

const want = (identifier: string, contentHash: string): DesiredProfile => ({ identifier, contentHash, xml: "", payloadUuid: `u-${contentHash}` });
const have = (identifier: string, contentHash: string, state: DeviceProfile["state"]): DeviceProfile => ({
  identifier,
  contentHash,
  payloadUuid: `u-${contentHash}`,
  state,
  commandUuid: "c",
  error: null,
  updatedAt: new Date(),
});

describe("reconcileActions", () => {
  it("installs what is missing or changed and removes what is no longer wanted", () => {
    const actions = reconcileActions([want("a", "1"), want("b", "2")], [have("a", "0", "installed"), have("c", "9", "installed")]);
    expect(actions.map((a) => `${a.kind}:${a.kind === "install" ? a.profile.identifier : a.identifier}`)).toEqual(["install:a", "install:b", "remove:c"]);
  });

  it("sends nothing while commands are in flight or everything matches", () => {
    expect(reconcileActions([want("a", "1")], [have("a", "1", "installing")])).toEqual([]);
    expect(reconcileActions([want("a", "1")], [have("a", "1", "installed")])).toEqual([]);
    expect(reconcileActions([], [have("a", "1", "removing")])).toEqual([]);
  });

  it("reinstalls something mid-removal when it is wanted again (Shades Up ended early)", () => {
    expect(reconcileActions([want("a", "1")], [have("a", "1", "removing")])).toHaveLength(1);
  });

  it("leaves a refused profile alone unless retrying", () => {
    expect(reconcileActions([want("a", "1")], [have("a", "1", "failed")])).toEqual([]);
    expect(reconcileActions([want("a", "1")], [have("a", "1", "failed")], { retryFailed: true })).toHaveLength(1);
  });
});

describe("driftedProfiles", () => {
  const ids = new Set(["a", "b"]);
  it("finds installed profiles the phone doesn't have, and Phone Shade profiles it didn't expect", () => {
    const drift = driftedProfiles([{ identifier: "b", payloadUuid: "x" }, { identifier: "com.other", payloadUuid: "y" }], [have("a", "1", "installed")], ids);
    expect(drift).toEqual({ missing: ["a"], unexpected: ["b"] });
  });
});
