import { isOnIOS } from "@phoneshade/catalog";
import { CONTROLS_IDENTIFIER, FILTER_IDENTIFIER, type Plan } from "@phoneshade/profile-engine";
import type { ChecklistState, DeviceProfile, Enrollment, PlanTier } from "../store/enrollments.js";
import { hasPro } from "./desired.js";
import type { AuditEntry } from "../store/audit.js";
import type { SavedSetup } from "../store/saved-setups.js";

/** The JSON the app reads. Documented in docs/api.md; change both together. */
export type StepHold = "preparing" | "refused";

export interface DeviceState {
  enrollment: {
    status: "waiting" | "active" | "removed";
    /** The setup page to open in Safari; only right after a link is issued. */
    enrollUrl: string | null;
    /**
     * Where setup stands while waiting: "download" until the settings are downloaded,
     * "approve" once they are (the person finishes in Settings, maybe after Apple's
     * safety wait). Null once active or removed.
     */
    setupStep: "download" | "approve" | null;
    /** While waiting: whether the last link issued still downloads. If not, the app asks for a new one. */
    setupLinkLive: boolean;
    /** While waiting: when iPhone's security delay should be over (an estimate; null if none is likely running). */
    setupWaitEndsAt: string | null;
    supervised: boolean | null;
    osVersion: string | null;
    model: string | null;
    lastSeenAt: string | null;
  };
  preset: Plan["preset"];
  /** "ended": the plan ran out and Phone Shade has lifted everything until one is active again. */
  protection: "waiting" | "applying" | "applied" | "paused" | "attention" | "removed" | "ended";
  plan: { tier: PlanTier; until: string | null };
  /** The person's own switches on top of the level (Pro). */
  custom: { turnedOn: string[]; turnedOff: string[] };
  /** Their own encrypted lookup service, if one is set (Pro). */
  dns: null | { provider: "nextdns" | "controld" };
  /**
   * New settings in the level. `waiting` are the ones held back until the person agrees
   * (catalog keys); always empty when `automatic` is on.
   */
  levelUpdate: { waiting: string[]; automatic: boolean };
  /** Named setups the person saved (Pro), oldest first. `own` counts their own switches in it. */
  /** `inUse`: the phone is set exactly as this one was saved. */
  savedSetups: { id: string; name: string; preset: Plan["preset"]; own: number; inUse: boolean }[];
  quickControls: {
    camera: { off: boolean };
    /** Only switchable from the app on supervised phones; otherwise the app guides the user. */
    bluetooth: { off: boolean; switchable: boolean };
    /**
     * Where the app gets the "Phone Shade Switch" shortcut, which flips Wi-Fi and Bluetooth
     * on any phone through the Shortcuts app. Null when the server has no signed copy.
     */
    switchShortcut: string | null;
    /** The version of that shortcut, so an app that needs a newer one doesn't offer it. Null with no shortcut. */
    switchShortcutVersion: number | null;
  };
  shadesUp: null | { since: string; until: string | null };
  items: { applied: string[]; skipped: { key: string; reason: string }[] };
  /**
   * `hold` is set while a step isn't the person's to do yet: "preparing" while Phone Shade
   * is still getting the phone ready for it, "refused" when the phone said no to that.
   */
  checklist: { key: string; state: ChecklistState; check: "confirmed" | "notYet" | "selfReported"; hold?: StepHold }[];
  activity: { at: string; actor: string; action: string; detail: Record<string, unknown> }[];
  catalogHash: string;
}

/** What the server knows beyond the phone's own row. */
export interface ViewFacts {
  /** Whether the phone is on the newest iOS for its model; null when Apple's feed can't say. */
  onLatestIos: boolean | null;
  switchShortcutUrl: string | null;
  switchShortcutVersion: number;
}

/** Checklist items the server can confirm itself, so the person is never asked to check them. */
const SERVER_CHECKS: Record<string, (e: Enrollment, facts: ViewFacts) => boolean | null> = {
  "manual.protection.passcodeSet": (e) => e.passcodePresent,
  "manual.protection.findMy": (e) => e.activationLock,
  "manual.protection.latestIos": (_e, facts) => facts.onLatestIos,
};

/**
 * The level's checklist as this phone has it: a setting Apple added or removed in another
 * iOS version is left out. Until the phone has reported its version, nothing is left out.
 */
export function checklistOnPhone(checklist: Plan["checklist"], osVersion: string | null): Plan["checklist"] {
  const major = osVersion === null ? NaN : Number.parseInt(osVersion, 10);
  if (!Number.isInteger(major)) return checklist;
  return checklist.filter((item) => item.enforcement.kind !== "manual" || isOnIOS(item.enforcement, major));
}

export function buildView(args: {
  enrollment: Enrollment;
  /** Steps not yet the person's to do, by checklist key. */
  holds?: Record<string, StepHold>;
  plan: Plan;
  profiles: DeviceProfile[];
  checklist: { key: string; state: ChecklistState }[];
  activity: AuditEntry[];
  savedSetups: SavedSetup[];
  enrollUrl: string | null;
  setupLinkLive: boolean;
  setupWaitEndsAt: Date | null;
  facts: ViewFacts;
}): DeviceState {
  const { enrollment: e, plan, profiles } = args;
  const states = new Map(args.checklist.map((c) => [c.key, c.state]));
  // An item is reported as applied only once the phone has confirmed the profile carrying it.
  const confirmed = (identifier: string) => !e.pausedAt && e.planTier !== "ended" && profiles.some((p) => p.identifier === identifier && p.state === "installed");
  const applied = [
    ...(confirmed(CONTROLS_IDENTIFIER) ? plan.profile : []),
    ...(confirmed(FILTER_IDENTIFIER) ? plan.filter : []),
  ]
    .filter((i) => !i.quickControl)
    .map((i) => i.key);
  return {
    enrollment: {
      status: e.status,
      enrollUrl: e.status === "waiting" ? args.enrollUrl : null,
      setupStep: e.status !== "waiting" ? null : e.profileDownloads > 0 ? "approve" : "download",
      setupLinkLive: args.setupLinkLive,
      setupWaitEndsAt: args.setupWaitEndsAt?.toISOString() ?? null,
      supervised: e.supervised,
      osVersion: e.osVersion,
      model: e.model,
      lastSeenAt: e.lastSeenAt?.toISOString() ?? null,
    },
    preset: e.preset,
    protection: protectionOf(e, profiles),
    plan: { tier: e.planTier, until: e.planUntil?.toISOString() ?? null },
    custom: { turnedOn: e.turnedOn, turnedOff: e.turnedOff },
    dns: e.dnsProvider ? { provider: e.dnsProvider } : null,
    levelUpdate: { waiting: plan.skipped.filter((s) => s.reason === "waiting_for_you").map((s) => s.key), automatic: e.autoUpdate },
    savedSetups: args.savedSetups.map((s) => ({
      id: s.id,
      name: s.name,
      preset: s.preset,
      own: s.turnedOn.length + s.turnedOff.length,
      inUse: s.preset === e.preset && sameKeys(s.turnedOn, e.turnedOn) && sameKeys(s.turnedOff, e.turnedOff),
    })),
    quickControls: {
      camera: { off: e.cameraOff },
      bluetooth: { off: e.bluetoothOff, switchable: e.supervised === true && hasPro(e) },
      switchShortcut: args.facts.switchShortcutUrl,
      switchShortcutVersion: args.facts.switchShortcutUrl ? args.facts.switchShortcutVersion : null,
    },
    shadesUp: e.pausedAt ? { since: e.pausedAt.toISOString(), until: e.pauseUntil?.toISOString() ?? null } : null,
    items: { applied, skipped: plan.skipped },
    checklist: checklistOnPhone(plan.checklist, e.osVersion).map((item) => {
      const fact = SERVER_CHECKS[item.key]?.(e, args.facts) ?? null;
      const check = fact === true ? "confirmed" : fact === false ? "notYet" : "selfReported";
      const chosen = states.get(item.key) ?? "todo";
      // What the phone reports wins over an earlier "done": an item that stopped being true is asked again.
      const state = fact === true ? "done" : fact === false && chosen === "done" ? "todo" : chosen;
      const hold = fact === true ? undefined : args.holds?.[item.key];
      return { key: item.key, state, check, ...(hold ? { hold } : {}) };
    }),
    activity: args.activity.map((a) => ({ at: a.at.toISOString(), actor: a.actor, action: a.action, detail: a.detail })),
    catalogHash: plan.catalogHash,
  };
}

function sameKeys(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
}

function protectionOf(e: Enrollment, profiles: DeviceProfile[]): DeviceState["protection"] {
  if (e.status === "waiting") return "waiting";
  if (e.status === "removed") return "removed";
  // "Ended" is only said once the phone has confirmed everything is off it.
  if (e.planTier === "ended") return profiles.length > 0 ? "applying" : "ended";
  if (e.pausedAt) return profiles.some((p) => p.state === "removing") ? "applying" : "paused";
  if (profiles.some((p) => p.state === "failed")) return "attention";
  if (profiles.length === 0 || profiles.some((p) => p.state !== "installed")) return "applying";
  return "applied";
}
