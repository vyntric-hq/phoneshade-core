import { createHash, randomBytes } from "node:crypto";
import type { Catalog, PresetId } from "@phoneshade/catalog";
import {
  ALLOWED_DEVICE_QUERIES,
  ALLOW_ACTIVATION_LOCK,
  assertCommandSafe,
  buildCommand,
  type CommandSpec,
  compileEnrollmentProfile,
  type DnsProvider,
  ENROLLMENT_PROFILE_IDENTIFIER,
  parseIntegrationInput,
  PHONESHADE_PROFILE_IDENTIFIERS,
  resolvePlan,
} from "@phoneshade/profile-engine";
import type postgres from "postgres";
import { inTx, type Sql } from "../db.js";
import { desiredState, hasPro, OLDEST_SUPPORTED_IOS } from "../domain/desired.js";
import { isCurrent, levelKeys } from "../domain/level-update.js";
import { driftedProfiles, reconcileActions } from "../domain/reconcile.js";
import { buildView, type DeviceState, type StepHold } from "../domain/view.js";
import { type DeviceCa, issueIdentity } from "../mdm/identity.js";
import type { MdmQueue } from "../mdm/nanomdm.js";
import { checkinFacts, deviceInfoOf, errorSummary, parseReport, passcodePresentOf, profileListOf } from "../mdm/results.js";
import { type Actor, audit, auditPage, recentAudit } from "../store/audit.js";
import {
  enrollmentsWithUnsent,
  findCommand,
  hasPendingCommand,
  labelledOutcome,
  hasSettledOrRecentCommand,
  labelCommand,
  lockOutbox,
  markSent,
  recordCommand,
  setCommandStatus,
  unsentCommand,
} from "../store/commands.js";
import * as enrollments from "../store/enrollments.js";
import type { ChecklistState, Enrollment, PlanTier } from "../store/enrollments.js";
import * as plans from "../store/plans.js";
import * as savedSetups from "../store/saved-setups.js";
import * as timers from "../store/timers.js";

export type ShadesUpDuration = "15m" | "1h" | "untilResumed";
const DURATIONS: Record<Exclude<ShadesUpDuration, "untilResumed">, number> = { "15m": 15 * 60_000, "1h": 60 * 60_000 };
const ENROLL_LINK_TTL_MS = 24 * 60 * 60_000;
/** A setup must finish within this long after its link was issued, or the phone is refused. */
const SETUP_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Downloads per link: enough for several security delays, few enough to bound identities minted. */
const MAX_PROFILE_DOWNLOADS = 10;

/** iPhone's Stolen Device Protection delay. Apple doesn't expose it; an hour is its documented length. */
export const SECURITY_DELAY_MS = 60 * 60_000;

export type SetupLinkState =
  | { kind: "ready" }
  | { kind: "downloadAgain"; waitEndsAt: Date | null }
  | { kind: "done" }
  | { kind: "expired" };
const DRIFT_CHECK_EVERY_MS = 6 * 60 * 60_000;
/** Every phone's first week, before any account or payment exists. One per phone, ever. */
export const TRIAL_MS = 7 * 24 * 60 * 60_000;
const LINK_CODE_TTL_MS = 5 * 60_000;
/**
 * How long a phone stays set up after its plan or trial ends, with nothing of Phone Shade's in
 * force, before Phone Shade takes itself off entirely. Long enough to come back without setting
 * up again; short enough that nobody who has stopped is left managed.
 */
export const ENDED_REMOVAL_MS = 14 * 24 * 60 * 60_000;

/** Which phone a request is about: the app's bearer token, or (for the website backend) the enrollment ID. */
export type PhoneRef = string | { enrollmentId: string };

/** What the website backend gets back about a phone. */
export interface ServiceView {
  enrollmentId: string;
  /** A one-way hash of the phone's hardware ID; null until the phone has finished setup. */
  phoneHash: string | null;
  state: DeviceState;
}

/** A one-way hash of a phone's hardware ID: the key for "one trial per phone". */
export const phoneHashOf = (udid: string): string => createHash("sha256").update(`phoneshade:phone:${udid}`).digest("hex");
const BASIC_QUERIES = ["OSVersion", "ProductName", "IsSupervised", "IsActivationLockEnabled"].filter((q) => ALLOWED_DEVICE_QUERIES.has(q));

type TxSql = postgres.TransactionSql;

/** Thrown for requests that make no sense in the phone's current state. Mapped to 409. */
export class ConflictError extends Error {
  override name = "ConflictError";
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface Clock {
  now(): Date;
}

export interface DeviceServiceDeps {
  log?: (msg: string, fields?: Record<string, unknown>) => void;
  sql: Sql;
  catalog: Catalog;
  mdm: MdmQueue;
  clock: Clock;
  publicBaseUrl: string;
  pushTopic: string;
  deviceCa: DeviceCa;
  /** Whether a phone (model, iOS version) is on the newest iOS; null when it can't be told. */
  isLatestIos: (model: string | null, osVersion: string | null) => boolean | null;
  /** The public address of the signed switch shortcut, or null when there isn't one. */
  switchShortcutUrl: string | null;
  /** Which version of the shortcut that address holds. */
  switchShortcutVersion: number;
}

export const sha256 = (s: string): Buffer => createHash("sha256").update(s).digest();
const token = (bytes: number): string => randomBytes(bytes).toString("base64url");

/**
 * Every use case the app and the phone can trigger. Each one is a single transaction that
 * locks the phone's row, changes what the user chose, and then reconciles: it works out
 * which profiles should be on the phone and queues only the commands needed to get there.
 */
export class DeviceService {
  constructor(private readonly d: DeviceServiceDeps) {}

  /* ---------- App-facing ---------- */

  async createDevice(preset: PresetId): Promise<{ deviceToken: string; state: DeviceState }> {
    const deviceToken = token(32);
    const enrollSecret = token(24);
    const id = `e_${token(16)}`;
    const planUntil = new Date(this.d.clock.now().getTime() + TRIAL_MS);
    return inTx(this.d.sql, async (tx) => {
      await enrollments.insertEnrollment(tx, {
        id,
        tokenHash: sha256(deviceToken),
        enrollSecretHash: sha256(enrollSecret),
        enrollSecretExpiresAt: new Date(this.d.clock.now().getTime() + ENROLL_LINK_TTL_MS),
        linkIssuedAt: this.d.clock.now(),
        preset,
        planUntil,
        agreedKeys: levelKeys(this.d.catalog, preset),
      });
      await timers.schedule(tx, "plan-end", id, planUntil);
      await audit(tx, id, "you", "setup.started", { preset });
      const e = (await enrollments.findById(tx, id))!;
      return { deviceToken, state: await this.view(tx, e, this.enrollUrl(enrollSecret)) };
    });
  }

  /**
   * The enrollment profile behind a setup link, or null if the link is unknown, expired, used
   * up, or its phone has finished setup. The link works more than once on purpose: iPhone's
   * security delay discards the first download, so the person downloads again when the wait
   * is over. Each download carries a fresh identity for the same setup; the first phone to
   * check in is bound to it (mayCheckIn), after which no other identity for it is accepted.
   */
  async enrollmentProfile(enrollSecret: string): Promise<string | null> {
    return inTx(this.d.sql, async (tx) => {
      const e = await enrollments.findByEnrollSecret(tx, sha256(enrollSecret), this.d.clock.now());
      if (!e || !this.linkCanDownload(e)) return null;
      const identity = await issueIdentity(this.d.deviceCa, e.id, this.d.clock.now());
      const now = this.d.clock.now();
      // A download starts iPhone's security delay unless one is already running or still
      // open (its hour plus the hour after). We can't see iOS's timer; this is the estimate.
      const startsWait = !e.setupWaitStartedAt || now.getTime() - e.setupWaitStartedAt.getTime() > 2 * SECURITY_DELAY_MS;
      await enrollments.updateEnrollment(tx, e.id, {
        profileDownloads: e.profileDownloads + 1,
        ...(startsWait ? { setupWaitStartedAt: now } : {}),
      });
      await audit(tx, e.id, "you", "setup.profileDownloaded");
      return compileEnrollmentProfile({
        enrollmentId: e.id,
        serverUrl: new URL("/mdm", this.d.publicBaseUrl).toString(),
        topic: this.d.pushTopic,
        identity,
      });
    });
  }

  /** Where the setup behind a link stands, for the setup page. Looking doesn't change anything. */
  async setupLink(enrollSecret: string): Promise<SetupLinkState> {
    return inTx(this.d.sql, async (tx) => {
      const e = await enrollments.findBySetupLink(tx, sha256(enrollSecret));
      if (e?.status === "active") return { kind: "done" };
      if (!e || !this.linkCanDownload(e)) return { kind: "expired" };
      return e.profileDownloads > 0 ? { kind: "downloadAgain", waitEndsAt: this.waitEndsAt(e) } : { kind: "ready" };
    });
  }

  async state(phone: PhoneRef): Promise<DeviceState | null> {
    return inTx(this.d.sql, async (tx) => {
      const e = await this.find(tx, phone);
      return e ? this.view(tx, e, null) : null;
    });
  }

  /** One page of what happened on this phone, newest first; `next` is the cursor for the page after it. */
  async activity(phone: PhoneRef, before: string | null, limit: number): Promise<{ entries: DeviceState["activity"]; next: string | null } | null> {
    return inTx(this.d.sql, async (tx) => {
      const e = await this.find(tx, phone);
      if (!e) return null;
      const page = await auditPage(tx, e.id, before, limit);
      return { entries: page.entries.map((a) => ({ at: a.at.toISOString(), actor: a.actor, action: a.action, detail: a.detail })), next: page.next };
    });
  }

  /** Issues a fresh enrollment link, for when the first one expired before the profile was installed. */
  async newEnrollLink(deviceToken: string): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (e.status === "active") throw new ConflictError("already_enrolled", "This phone is already set up.");
      const secret = token(24);
      await enrollments.updateEnrollment(tx, e.id, {
        status: "waiting",
        enrollSecretHash: sha256(secret),
        enrollSecretExpiresAt: new Date(this.d.clock.now().getTime() + ENROLL_LINK_TTL_MS),
        linkIssuedAt: this.d.clock.now(),
        profileDownloads: 0,
      });
      return this.enrollUrl(secret);
    });
  }

  async setPreset(phone: PhoneRef, preset: PresetId, actor: Actor = "you"): Promise<DeviceState | null> {
    return this.mutate(phone, async (tx, e) => {
      if (e.preset === preset) return;
      // Choosing a level is agreeing to it as it stands today.
      await enrollments.updateEnrollment(tx, e.id, { preset, agreedKeys: levelKeys(this.d.catalog, preset) });
      await audit(tx, e.id, actor, "preset.changed", { from: e.preset, to: preset });
    });
  }

  /**
   * The person says yes to settings their level has gained: exactly the ones named, which
   * are the ones their app showed them. Anything else that is waiting (an older app may not
   * know how to describe it) keeps waiting. Safe to repeat.
   */
  async agreeToLevelUpdate(deviceToken: string, shown: readonly string[]): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (isCurrent(this.d.catalog, e)) return;
      const level = levelKeys(this.d.catalog, e.preset);
      const before = new Set(e.agreedKeys ?? level);
      const yes = new Set(shown);
      const agreed = level.filter((k) => before.has(k) || yes.has(k));
      const added = agreed.filter((k) => !before.has(k)).length;
      await enrollments.updateEnrollment(tx, e.id, { agreedKeys: agreed });
      if (added > 0) await audit(tx, e.id, "you", "level.updated", { added });
    });
  }

  /** Whether new settings in the level apply without asking. Turning it on agrees to what is waiting now. */
  async setAutoUpdate(deviceToken: string, on: boolean): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (e.autoUpdate === on) return;
      await enrollments.updateEnrollment(tx, e.id, { autoUpdate: on });
      await audit(tx, e.id, "you", on ? "level.automatic.on" : "level.automatic.off");
    });
  }

  /* ---------- Saved setups (Pro) ---------- */

  /** Keeps the current level and own switches under a name. The same name again replaces it. */
  async saveSetup(deviceToken: string, name: string): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (!hasPro(e)) throw new ConflictError("needs_pro", "Saved setups are part of Pro.");
      const existing = await savedSetups.list(tx, e.id);
      if (existing.length >= savedSetups.MAX_SAVED_SETUPS && !existing.some((s) => s.name === name)) {
        throw new ConflictError("too_many", `You can keep ${savedSetups.MAX_SAVED_SETUPS} setups. Remove one to save another.`);
      }
      await savedSetups.save(tx, e.id, { id: `s_${token(12)}`, name, preset: e.preset, turnedOn: e.turnedOn, turnedOff: e.turnedOff });
      await audit(tx, e.id, "you", "setup.saved");
    });
  }

  /** Goes back to a saved setup: its level, and those of its switches the catalog still has. */
  async applySetup(deviceToken: string, id: string): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (!hasPro(e)) throw new ConflictError("needs_pro", "Saved setups are part of Pro.");
      const saved = await savedSetups.find(tx, e.id, id);
      if (!saved) throw new ConflictError("unknown_setup", "That setup isn't saved any more.");
      const customizable = new Set(this.d.catalog.entries.filter((x) => x.customizable).map((x) => x.key));
      const turnedOn = saved.turnedOn.filter((k) => customizable.has(k));
      const turnedOff = saved.turnedOff.filter((k) => customizable.has(k) && !turnedOn.includes(k));
      // Moving to another level is choosing it as it stands, as with any level change. Staying
      // on the same one agrees to nothing new: what was waiting keeps waiting.
      const agreed = saved.preset === e.preset ? {} : { agreedKeys: levelKeys(this.d.catalog, saved.preset) };
      await enrollments.updateEnrollment(tx, e.id, { preset: saved.preset, turnedOn, turnedOff, ...agreed });
      await audit(tx, e.id, "you", "setup.applied", { preset: saved.preset });
    });
  }

  async removeSetup(deviceToken: string, id: string): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (await savedSetups.remove(tx, e.id, id)) await audit(tx, e.id, "you", "setup.removed");
    });
  }

  /**
   * The person's own switches on top of their level (Pro). Replaces the whole set; keys must
   * be catalog items that can be toggled on their own.
   */
  async setCustom(deviceToken: string, turnedOn: string[], turnedOff: string[]): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (!hasPro(e)) throw new ConflictError("needs_pro", "Your own switches are part of Pro.");
      const on = [...new Set(turnedOn)].sort();
      const off = [...new Set(turnedOff)].sort();
      // Refuses unknown keys, items that can't be toggled, and a key that is both on and off.
      resolvePlan(this.d.catalog, { preset: e.preset, turnedOn: on, turnedOff: off }, { supervised: false, osVersion: OLDEST_SUPPORTED_IOS });
      await enrollments.updateEnrollment(tx, e.id, { turnedOn: on, turnedOff: off });
      await audit(tx, e.id, "you", "custom.changed", { on: on.length, off: off.length });
    });
  }

  /** Points the phone at the person's own NextDNS or Control D account (Pro); null goes back to Phone Shade's filtering. */
  async setDns(deviceToken: string, choice: { provider: DnsProvider; input: string } | null): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (choice === null) {
        if (!e.dnsProvider) return;
        await enrollments.updateEnrollment(tx, e.id, { dnsProvider: null, dnsId: null });
        await audit(tx, e.id, "you", "dns.off");
        return;
      }
      if (!hasPro(e)) throw new ConflictError("needs_pro", "Using your own service is part of Pro.");
      const parsed = parseIntegrationInput(choice.provider, choice.input);
      if (e.dnsProvider === parsed.provider && e.dnsId === parsed.id) return;
      await enrollments.updateEnrollment(tx, e.id, { dnsProvider: parsed.provider, dnsId: parsed.id });
      await audit(tx, e.id, "you", "dns.on", { provider: parsed.provider });
    });
  }

  /* ---------- Plans, and the website backend's door ---------- */

  /** A single-use code the app hands to the website, so the website learns which phone this is. */
  async linkCode(deviceToken: string): Promise<{ code: string; expiresAt: string } | null> {
    return inTx(this.d.sql, async (tx) => {
      const e = await enrollments.findByTokenHash(tx, sha256(deviceToken));
      if (!e) return null;
      const code = token(32);
      const expiresAt = new Date(this.d.clock.now().getTime() + LINK_CODE_TTL_MS);
      await plans.insertLinkCode(tx, sha256(code), e.id, expiresAt);
      return { code, expiresAt: expiresAt.toISOString() };
    });
  }

  /** Uses up a link code and says which phone it was for. Null if unknown, used or expired. */
  async redeemLinkCode(code: string): Promise<ServiceView | null> {
    return inTx(this.d.sql, async (tx) => {
      const id = await plans.takeLinkCode(tx, sha256(code), this.d.clock.now());
      const e = id ? await enrollments.findById(tx, id) : null;
      return e ? this.serviceView(tx, e) : null;
    });
  }

  async phone(enrollmentId: string): Promise<ServiceView | null> {
    return inTx(this.d.sql, async (tx) => {
      const e = await enrollments.findById(tx, enrollmentId);
      return e ? this.serviceView(tx, e) : null;
    });
  }

  /**
   * Sets a phone's plan. "ended" lifts everything Phone Shade put on the phone until a plan
   * is active again; any other tier with an end date ends by itself when the date passes.
   * Safe to repeat.
   */
  async setPlan(enrollmentId: string, tier: PlanTier, until: Date | null): Promise<DeviceState | null> {
    return this.mutate({ enrollmentId }, async (tx, e) => {
      const planUntil = tier === "ended" ? null : until;
      if (e.planTier === tier && (e.planUntil?.getTime() ?? null) === (planUntil?.getTime() ?? null)) return;
      await this.applyPlan(tx, e, tier, planUntil);
    });
  }

  private async applyPlan(tx: TxSql, e: Enrollment, tier: PlanTier, until: Date | null): Promise<void> {
    await enrollments.updateEnrollment(tx, e.id, { planTier: tier, planUntil: until });
    if (until) await timers.schedule(tx, "plan-end", e.id, until);
    else await timers.cancel(tx, "plan-end", e.id);
    // An ended phone is taken off entirely two weeks on, unless a plan comes back first.
    if (tier !== "ended") await timers.cancel(tx, "ended-removal", e.id);
    else if (e.planTier !== "ended") await timers.schedule(tx, "ended-removal", e.id, new Date(this.d.clock.now().getTime() + ENDED_REMOVAL_MS));
    if (tier !== e.planTier) await audit(tx, e.id, "phone-shade", tier === "ended" ? "plan.ended" : "plan.changed", { from: e.planTier, to: tier });    // Bluetooth stays however the last command left it, and only Pro can switch it: a plan
    // that loses the switch gets Bluetooth back on first, so it is never stuck off.
    const losesSwitch = tier !== "pro" && tier !== "trial";
    if (losesSwitch && e.bluetoothOff && e.supervised && e.status === "active" && e.udid !== null) {
      await this.send(tx, e, { type: "SetBluetooth", enabled: true });
      await enrollments.updateEnrollment(tx, e.id, { bluetoothOff: false });
      await audit(tx, e.id, "phone-shade", "bluetooth.on");
    }
  }

  private async serviceView(tx: TxSql, e: Enrollment): Promise<ServiceView> {
    return { enrollmentId: e.id, phoneHash: e.udid ? phoneHashOf(e.udid) : null, state: await this.view(tx, e, null) };
  }

  private find(tx: TxSql, phone: PhoneRef, opts: { lock?: boolean } = {}): Promise<Enrollment | null> {
    return typeof phone === "string" ? enrollments.findByTokenHash(tx, sha256(phone), opts) : enrollments.findById(tx, phone.enrollmentId, opts);
  }

  async setCamera(deviceToken: string, off: boolean): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (e.cameraOff === off) return;
      await enrollments.updateEnrollment(tx, e.id, { cameraOff: off });
      await audit(tx, e.id, "you", off ? "camera.off" : "camera.on");
    });
  }

  async setBluetooth(deviceToken: string, off: boolean): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (e.status !== "active" || e.udid === null) throw new ConflictError("not_enrolled", "Finish setting up Phone Shade first.");
        if (e.supervised !== true || !hasPro(e)) throw new ConflictError("needs_supervision", "This phone switches Bluetooth in Settings.");
      if (e.bluetoothOff === off) return;
      await enrollments.updateEnrollment(tx, e.id, { bluetoothOff: off });
      const cmd = await this.send(tx, e, { type: "SetBluetooth", enabled: !off });
      await labelCommand(tx, cmd.uuid, off ? "bluetooth.off" : "bluetooth.on");
      await audit(tx, e.id, "you", off ? "bluetooth.off" : "bluetooth.on");
    });
  }

  async startShadesUp(phone: PhoneRef, duration: ShadesUpDuration, actor: Actor = "you"): Promise<DeviceState | null> {
    return this.mutate(phone, async (tx, e) => {
      const now = this.d.clock.now();
      const until = duration === "untilResumed" ? null : new Date(now.getTime() + DURATIONS[duration]);
      await enrollments.updateEnrollment(tx, e.id, { pausedAt: e.pausedAt ?? now, pauseUntil: until });
      if (until) await timers.schedule(tx, "shades-down", e.id, until);
      else await timers.cancel(tx, "shades-down", e.id);
      await audit(tx, e.id, actor, "shadesUp.started", { until: until?.toISOString() ?? null });
    });
  }

  async endShadesUp(phone: PhoneRef, actor: Actor = "you"): Promise<DeviceState | null> {
    return this.mutate(phone, async (tx, e) => {
      if (!e.pausedAt) return;
      await this.lowerShades(tx, e, actor);
    });
  }

  async setChecklist(deviceToken: string, key: string, state: ChecklistState): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (!this.d.catalog.entries.some((x) => x.key === key && x.enforcement.kind === "manual")) {
        throw new ConflictError("unknown_item", "That isn't a checklist item.");
      }
      await enrollments.setChecklist(tx, e.id, key, state);
    });
  }

  /** Asks the phone to report what is installed and its basic facts now, instead of at the next drift check. */
  async refresh(deviceToken: string): Promise<DeviceState | null> {
    return this.mutate(deviceToken, async (tx, e) => {
      if (e.status === "active") await this.askForReport(tx, e);
    });
  }

  /**
   * Removes Phone Shade from the phone: the enrollment profile goes, and with it everything
   * Phone Shade installed. Before the phone has enrolled, the record is simply deleted.
   */
  async remove(phone: PhoneRef): Promise<"removing" | "deleted" | null> {
    const result = await inTx(this.d.sql, async (tx) => {
      const e = await this.find(tx, phone, { lock: true });
      if (!e) return null;
      if (e.status !== "active" || e.udid === null) {
        await forgetPhone(tx, e.udid);
        await enrollments.deleteEnrollment(tx, e.id);
        return { outcome: "deleted" as const, id: e.id };
      }
      await this.unenroll(tx, e, "you", "removal.requested");
      return { outcome: "removing" as const, id: e.id };
    });
    if (result?.outcome === "removing") await this.dispatch(result.id);
    return result?.outcome ?? null;
  }

  /* ---------- Phone-facing (NanoMDM webhook) ---------- */

  async handleEvent(event: MdmEvent): Promise<void> {
    const id = await inTx(this.d.sql, async (tx) => (event.kind === "checkin" ? this.onCheckin(tx, event) : this.onReport(tx, event)));
    if (id) await this.dispatch(id);
  }

  /**
   * Decides whether an MDM request from a phone may go on to NanoMDM: the enrollment it
   * names (proven by its signing certificate) must be in setup or active, and the UDID in
   * the signed body must be the one bound to it, or not yet bound to any other phone.
   */
  async mayCheckIn(enrollmentId: string, udid: string): Promise<boolean> {
    return inTx(this.d.sql, async (tx) => {
      const e = await enrollments.findById(tx, enrollmentId);
      if (!e || !this.acceptsPhone(e)) return false;
      if (e.udid !== null) return e.udid === udid;
      const holder = await enrollments.findByUdid(tx, udid);
      return holder === null;
    });
  }

  private acceptsPhone(e: Enrollment): boolean {
    if (e.status === "active") return true;
    return e.status === "waiting" && e.linkIssuedAt !== null && this.d.clock.now().getTime() - e.linkIssuedAt.getTime() < SETUP_WINDOW_MS;
  }

  private async onCheckin(tx: TxSql, ev: Extract<MdmEvent, { kind: "checkin" }>): Promise<string | null> {
    const now = this.d.clock.now();
    const e = ev.enrollmentId ? await enrollments.findById(tx, ev.enrollmentId, { lock: true }) : await enrollments.findByUdid(tx, ev.udid, { lock: true });
    if (!e) return null;

    if (ev.topic === "CheckOut") {
      if (e.status === "active" && e.udid === ev.udid) await this.markRemoved(tx, e, { forgetPhone: true });
      return null;
    }
    if (!this.acceptsPhone(e)) return null;
    if (!(await this.bindPhone(tx, e, ev.udid))) return null;

    if (ev.topic === "Authenticate") {
      const facts = checkinFacts(ev.raw);
      await enrollments.updateEnrollment(tx, e.id, { osVersion: facts.osVersion, model: facts.model, lastSeenAt: now });
      return null;
    }

    // TokenUpdate
    await enrollments.updateEnrollment(tx, e.id, { lastSeenAt: now });
    if (e.status === "active") return null;
    // The link stays known (but can't download) so its setup page can say "You're all set".
    await enrollments.updateEnrollment(tx, e.id, { status: "active", enrollSecretExpiresAt: null, linkIssuedAt: null });
    await audit(tx, e.id, "your-phone", "setup.finished");
    await timers.schedule(tx, "drift-check", e.id, new Date(now.getTime() + DRIFT_CHECK_EVERY_MS));
    const active = (await enrollments.findById(tx, e.id))!;
    await this.askForReport(tx, active);
    await this.reconcile(tx, active);
    return e.id;
  }

  /**
   * Ties a phone to a setup the first time it checks in. A setup already tied to a
   * different phone, or a phone already tied to a different live setup, is refused: one
   * phone can never take over another's management.
   */
  private async bindPhone(tx: TxSql, e: Enrollment, udid: string): Promise<boolean> {
    if (e.udid === udid) return true;
    if (e.udid !== null) {
      await audit(tx, e.id, "phone-shade", "setup.secondPhoneRefused");
      return false;
    }
    const holder = await enrollments.findByUdid(tx, udid);
    if (holder && holder.id !== e.id) {
      await audit(tx, e.id, "phone-shade", "setup.phoneAlreadyManaged");
      return false;
    }
    await enrollments.updateEnrollment(tx, e.id, { udid });
    await this.settleTrial(tx, e, udid);
    return true;
  }

  /**
   * One trial per phone. The first setup of a phone starts its trial; setting the same phone
   * up again continues that trial where it stood, or starts as "ended" if it ran out. Only
   * touches phones still on the trial every setup starts with.
   */
  private async settleTrial(tx: TxSql, e: Enrollment, udid: string): Promise<void> {
    if (e.planTier !== "trial") return;
    const now = this.d.clock.now();
    const hash = phoneHashOf(udid);
    const started = await plans.trialStart(tx, hash);
    if (!started) return plans.recordTrial(tx, hash, now);
    const until = new Date(started.getTime() + TRIAL_MS);
    if (until <= now) await this.applyPlan(tx, e, "ended", null);
    else await this.applyPlan(tx, e, "trial", until);
  }

  private async onReport(tx: TxSql, ev: Extract<MdmEvent, { kind: "report" }>): Promise<string | null> {
    const report = parseReport(ev.raw);
    const e = await enrollments.findByUdid(tx, ev.udid, { lock: true });
    if (!e || e.status !== "active") return null;
    await enrollments.updateEnrollment(tx, e.id, { lastSeenAt: this.d.clock.now() });
    if (!report.commandUuid) return null;
    const cmd = await findCommand(tx, report.commandUuid);
    if (!cmd || cmd.enrollmentId !== e.id) return null;
    await setCommandStatus(tx, cmd.uuid, report.status);
    if (report.status === "NotNow") return null;
    const ok = report.status === "Acknowledged";

    switch (cmd.requestType) {
      case "InstallProfile": {
        const error = ok ? null : errorSummary(report.body);
        await enrollments.setProfileState(tx, e.id, cmd.identifier!, ok ? "installed" : "failed", { onlyIfCommand: cmd.uuid, error });
        if (!ok) await audit(tx, e.id, "your-phone", "profile.refused", { identifier: cmd.identifier, error });
        break;
      }
      case "RemoveProfile":
        if (cmd.identifier === ENROLLMENT_PROFILE_IDENTIFIER && ok) {
          await this.markRemoved(tx, e, { forgetPhone: true });
        } else if (cmd.identifier && PHONESHADE_PROFILE_IDENTIFIERS.has(cmd.identifier)) {
          // Even on error: the next drift check sees whatever is really still there.
          await enrollments.deleteProfile(tx, e.id, cmd.identifier, { onlyIfCommand: cmd.uuid });
        }
        break;
      case "ProfileList": {
        if (!ok) break;
        const reported = profileListOf(report.body);
        const onPhone = new Map(reported.map((r) => [r.identifier, r.payloadUuid]));
        // Records still waiting on a reply from before this list was asked for: the list is
        // the truth, so a lost reply can't leave a profile "applying" forever.
        for (const p of await enrollments.listProfiles(tx, e.id)) {
          if (p.updatedAt >= cmd.createdAt || (p.state !== "installing" && p.state !== "removing")) continue;
          const present = onPhone.get(p.identifier) === p.payloadUuid;
          if (p.state === "installing" && present) await enrollments.upsertProfile(tx, e.id, { ...p, state: "installed" });
          else if (p.state === "installing") await enrollments.deleteProfile(tx, e.id, p.identifier);
          else if (!onPhone.has(p.identifier)) await enrollments.deleteProfile(tx, e.id, p.identifier);
          else await enrollments.upsertProfile(tx, e.id, { ...p, state: "installed" });
        }
        // Only records settled before the list was asked for are judged by it; anything
        // confirmed since is newer than this list and stays as it is.
        const current = await enrollments.listProfiles(tx, e.id);
        const known = new Set(current.map((p) => p.identifier));
        const settledBefore = current.filter((p) => p.updatedAt < cmd.createdAt);
        const drift = driftedProfiles(reported, settledBefore, PHONESHADE_PROFILE_IDENTIFIERS);
        drift.unexpected = drift.unexpected.filter((id) => !known.has(id));
        for (const id of drift.missing) await enrollments.deleteProfile(tx, e.id, id);
        for (const id of drift.unexpected) {
          await enrollments.upsertProfile(tx, e.id, { identifier: id, contentHash: "unknown", payloadUuid: "unknown", state: "installed", commandUuid: null });
        }
        if (drift.missing.length || drift.unexpected.length) await audit(tx, e.id, "phone-shade", "drift.corrected", drift);
        await this.reconcile(tx, e, { retryFailed: true });
        break;
      }
      case "DeviceInformation": {
        if (!ok) break;
        const info = deviceInfoOf(report.body);
        await enrollments.updateEnrollment(tx, e.id, {
          ...(info.osVersion ? { osVersion: info.osVersion } : {}),
          ...(info.model ? { model: info.model } : {}),
          ...(info.supervised !== undefined ? { supervised: info.supervised } : {}),
          ...(info.activationLock !== undefined ? { activationLock: info.activationLock } : {}),
        });
        if (info.supervised !== e.supervised || (info.osVersion && info.osVersion !== e.osVersion)) {
          await this.reconcile(tx, (await enrollments.findById(tx, e.id))!);
        }
        // Apple switches Activation Lock off on a supervised phone until its management
        // server allows it. Every such phone gets it back, whatever its plan or level.
        if (info.supervised === true && e.status === "active" && !(await hasSettledOrRecentCommand(tx, e.id, ALLOW_ACTIVATION_LOCK))) {
          await this.send(tx, e, { type: "AllowActivationLock" });
        }
        break;
      }
      case "SecurityInfo":
        if (ok) await enrollments.updateEnrollment(tx, e.id, { passcodePresent: passcodePresentOf(report.body) });
        break;
      case "Settings": {
        if (cmd.identifier === ALLOW_ACTIVATION_LOCK) {
          await audit(tx, e.id, "phone-shade", ok ? "activation-lock.allowed" : "activation-lock.refused", ok ? {} : { error: errorSummary(report.body) });
          break;
        }
        if (ok) break;
        await audit(tx, e.id, "your-phone", "bluetooth.refused", { error: errorSummary(report.body) });
        // The phone kept Bluetooth as it was, so the control goes back to match, unless the
        // person has since asked for the other state.
        const askedOff = cmd.identifier === "bluetooth.off";
        if (cmd.identifier?.startsWith("bluetooth.") && e.bluetoothOff === askedOff) {
          await enrollments.updateEnrollment(tx, e.id, { bluetoothOff: !askedOff });
        }
        break;
      }
    }
    return e.id;
  }

  /* ---------- Timers ---------- */

  /** Runs one claimed timer inside the claiming transaction. */
  async runTimer(tx: TxSql, t: timers.Timer): Promise<void> {
    const now = this.d.clock.now();
    if (t.kind === "housekeeping") {
      await housekeeping(tx, now);
      await timers.schedule(tx, "housekeeping", null, new Date(now.getTime() + 60 * 60_000));
      return;
    }
    const e = t.enrollmentId ? await enrollments.findById(tx, t.enrollmentId, { lock: true }) : null;
    if (!e) return timers.finish(tx, t.key);
    if (t.kind === "shades-down") {
      await timers.finish(tx, t.key);
      if (e.pausedAt && e.pauseUntil && e.pauseUntil <= now) await this.lowerShades(tx, e, "phone-shade");
      return;
    }
    if (t.kind === "plan-end") {
      await timers.finish(tx, t.key);
      if (e.planTier !== "ended" && e.planUntil && e.planUntil <= now) {
        await this.applyPlan(tx, e, "ended", null);
        await this.reconcile(tx, (await enrollments.findById(tx, e.id))!);
      }
      return;
    }
    if (t.kind === "ended-removal") {
      await timers.finish(tx, t.key);
      if (e.status === "active" && e.udid !== null && e.planTier === "ended") await this.unenroll(tx, e, "phone-shade", "removal.planEnded");
      return;
    }
    if (t.kind === "drift-check") {
      if (e.status !== "active") return timers.finish(tx, t.key);
      await this.askForReport(tx, e);
      await timers.schedule(tx, "drift-check", e.id, new Date(now.getTime() + DRIFT_CHECK_EVERY_MS));
    }
  }

  /* ---------- Internals ---------- */

  private async mutate(
    phone: PhoneRef,
    change: (tx: TxSql, e: Enrollment) => Promise<string | void>,
  ): Promise<DeviceState | null> {
    const result = await inTx(this.d.sql, async (tx) => {
      const e = await this.find(tx, phone, { lock: true });
      if (!e) return null;
      const enrollUrl = (await change(tx, e)) ?? null;
      const updated = (await enrollments.findById(tx, e.id))!;
      await this.reconcile(tx, updated);
      return { id: e.id, view: await this.view(tx, updated, enrollUrl) };
    });
    if (!result) return null;
    await this.dispatch(result.id);
    return result.view;
  }

  /**
   * Sends a phone's recorded commands to NanoMDM, in order, after the transaction that
   * recorded them has committed. If NanoMDM can't be reached the commands stay in the
   * outbox and the worker retries; the user's choice is already saved either way.
   */
  async dispatch(enrollmentId: string): Promise<void> {
    try {
      await inTx(this.d.sql, async (tx) => {
        const uuids = await lockOutbox(tx, enrollmentId);
        for (const uuid of uuids ?? []) {
          const c = await unsentCommand(tx, uuid);
          if (!c) continue;
          await this.d.mdm.enqueue(c.udid, assertCommandSafe(c.xml));
          await markSent(tx, uuid);
        }
      });
    } catch (err) {
      this.d.log?.("dispatch failed; will retry", { error: (err as Error).name, message: (err as Error).message });
    }
  }

  /** Retries outboxes that weren't sent right away (NanoMDM was down, or a timer queued them). */
  async dispatchPending(): Promise<void> {
    const ids = await enrollmentsWithUnsent(this.d.sql);
    for (const id of ids) await this.dispatch(id);
  }

  private async lowerShades(tx: TxSql, e: Enrollment, actor: Actor): Promise<void> {
    await enrollments.updateEnrollment(tx, e.id, { pausedAt: null, pauseUntil: null });
    await timers.cancel(tx, "shades-down", e.id);
    await audit(tx, e.id, actor, "shadesUp.ended");
    await this.reconcile(tx, (await enrollments.findById(tx, e.id))!);
  }

  /**
   * Records that Phone Shade is gone from a phone. With forgetPhone, NanoMDM's own record of
   * the phone (its UDID, identity certificate, push token and command history) is deleted
   * too; not when a phone re-enrolls, because NanoMDM is writing that same record right then.
   */
  private async markRemoved(tx: TxSql, e: Enrollment, opts: { forgetPhone?: boolean } = {}): Promise<void> {
    if (opts.forgetPhone) await forgetPhone(tx, e.udid);
    await enrollments.updateEnrollment(tx, e.id, { status: "removed", udid: null, pausedAt: null, pauseUntil: null, bluetoothOff: false });
    await enrollments.deleteAllProfiles(tx, e.id);
    await timers.cancel(tx, "shades-down", e.id);
    await timers.cancel(tx, "drift-check", e.id);
    await timers.cancel(tx, "ended-removal", e.id);
    await audit(tx, e.id, "your-phone", "removal.finished");
  }

  /** Asks the phone to drop Phone Shade altogether: the enrollment goes, and with it everything Phone Shade installed. */
  private async unenroll(tx: TxSql, e: Enrollment, actor: Actor, action: string): Promise<void> {
    // Bluetooth stays however the last command left it, so switch it back on first.
    if (e.supervised && e.bluetoothOff) await this.send(tx, e, { type: "SetBluetooth", enabled: true });
    await this.send(tx, e, { type: "RemoveEnrollment" });
    await audit(tx, e.id, actor, action);
  }

  /**
   * Keeps the record of what the person agreed to in step where no question is needed: a
   * phone from before agreement was recorded starts from its level as it stands, and a
   * phone set to update by itself takes the level's new settings and says so.
   */
  private async settleLevel(tx: TxSql, e: Enrollment): Promise<Enrollment> {
    if (e.agreedKeys !== null && !e.autoUpdate) {
      // A setting that left the level is forgotten, so if it ever comes back it is asked about again.
      const level = new Set(levelKeys(this.d.catalog, e.preset));
      const kept = e.agreedKeys.filter((k) => level.has(k));
      if (kept.length === e.agreedKeys.length) return e;
      await enrollments.updateEnrollment(tx, e.id, { agreedKeys: kept });
      return { ...e, agreedKeys: kept };
    }
    if (e.agreedKeys !== null && isCurrent(this.d.catalog, e)) return e;
    const keys = levelKeys(this.d.catalog, e.preset);
    await enrollments.updateEnrollment(tx, e.id, { agreedKeys: keys });
    if (e.agreedKeys !== null) {
      const before = new Set(e.agreedKeys);
      const added = keys.filter((k) => !before.has(k)).length;
      if (added > 0) await audit(tx, e.id, "phone-shade", "level.updated", { added, automatic: true });
    }
    return { ...e, agreedKeys: keys };
  }

  private async reconcile(tx: TxSql, stored: Enrollment, opts: { retryFailed?: boolean } = {}): Promise<void> {
    const e = await this.settleLevel(tx, stored);
    if (e.status !== "active" || e.udid === null) return;
    const desired = desiredState(this.d.catalog, e);
    const current = await enrollments.listProfiles(tx, e.id);
    for (const action of reconcileActions(desired.profiles, current, opts)) {
      if (action.kind === "install") {
        const cmd = await this.send(tx, e, { type: "InstallProfile", profile: action.profile });
        await enrollments.upsertProfile(tx, e.id, {
          identifier: action.profile.identifier,
          contentHash: action.profile.contentHash,
          payloadUuid: action.profile.payloadUuid,
          state: "installing",
          commandUuid: cmd.uuid,
        });
      } else {
        const cmd = await this.send(tx, e, { type: "RemoveProfile", identifier: action.identifier });
        await enrollments.upsertProfile(tx, e.id, { ...action.current, state: "removing", commandUuid: cmd.uuid });
      }
    }
  }

  private async askForReport(tx: TxSql, e: Enrollment): Promise<void> {
    if (!(await hasPendingCommand(tx, e.id, "DeviceInformation"))) await this.send(tx, e, { type: "DeviceInformation", queries: BASIC_QUERIES });
    if (!(await hasPendingCommand(tx, e.id, "SecurityInfo"))) await this.send(tx, e, { type: "SecurityInfo" });
    if (!(await hasPendingCommand(tx, e.id, "ProfileList"))) await this.send(tx, e, { type: "ProfileList" });
  }

  /** Builds, records, and queues one command. The record is written first, so a reply can always be matched. */
  private async send(tx: TxSql, e: Enrollment, spec: CommandSpec) {
    if (!e.udid) throw new ConflictError("not_enrolled", "Finish setting up Phone Shade first.");
    const cmd = buildCommand(spec);
    await recordCommand(tx, e.id, e.udid, cmd);
    return cmd;
  }

  private async view(tx: TxSql, e: Enrollment, enrollUrl: string | null): Promise<DeviceState> {
    const [profiles, checklist, activity, saved] = await Promise.all([
      enrollments.listProfiles(tx, e.id),
      enrollments.listChecklist(tx, e.id),
      recentAudit(tx, e.id, 30),
      savedSetups.list(tx, e.id),
    ]);
    return buildView({ enrollment: e, holds: await this.holds(tx, e), savedSetups: saved, plan: desiredState(this.d.catalog, e).plan, profiles, checklist, activity, enrollUrl, setupLinkLive: this.linkCanDownload(e), setupWaitEndsAt: this.waitEndsAt(e), facts: { onLatestIos: this.d.isLatestIos(e.model, e.osVersion), switchShortcutUrl: this.d.switchShortcutUrl, switchShortcutVersion: this.d.switchShortcutVersion } });
  }

  /**
   * Steps the person shouldn't be asked to do yet. Find My switched on before a supervised
   * phone has accepted that Activation Lock may be used would come on without it, so that
   * step is held until the phone has said yes: while it isn't known whether the phone is
   * supervised, and from then until the command is acknowledged. A refusal is said as one.
   */
  private async holds(tx: TxSql, e: Enrollment): Promise<Record<string, StepHold>> {
    if (e.status !== "active" || e.supervised === false) return {};
    const outcome = e.supervised === null ? "pending" : await labelledOutcome(tx, e.id, ALLOW_ACTIVATION_LOCK);
    return outcome === "done" ? {} : { "manual.protection.findMy": outcome === "refused" ? "refused" : "preparing" };
  }

  /**
   * When iPhone's security delay should be over, while it's worth saying: from the download
   * that started it until an hour after it ends (when iPhone would ask for a new one).
   */
  private waitEndsAt(e: Enrollment): Date | null {
    if (e.status !== "waiting" || !e.setupWaitStartedAt) return null;
    const ends = new Date(e.setupWaitStartedAt.getTime() + SECURITY_DELAY_MS);
    return this.d.clock.now().getTime() < ends.getTime() + SECURITY_DELAY_MS ? ends : null;
  }

  /** Whether the setup's current link still downloads (the same rule enrollmentProfile applies). */
  private linkCanDownload(e: Enrollment): boolean {
    return (
      e.status === "waiting" &&
      e.enrollSecretExpiresAt !== null &&
      e.enrollSecretExpiresAt > this.d.clock.now() &&
      e.profileDownloads < MAX_PROFILE_DOWNLOADS
    );
  }

  private enrollUrl(secret: string): string {
    return new URL(`/setup/${secret}`, this.d.publicBaseUrl).toString();
  }
}

export type MdmEvent =
  | { kind: "checkin"; topic: "Authenticate" | "TokenUpdate" | "CheckOut"; udid: string; enrollmentId: string | null; raw: Buffer }
  | { kind: "report"; udid: string; raw: Buffer };

/** Deletes NanoMDM's own record of a phone: UDID, identity certificate, push token, commands. */
async function forgetPhone(tx: TxSql, udid: string | null): Promise<void> {
  if (!udid) return;
  await tx`DELETE FROM public.devices WHERE id = ${udid}`;
  await tx`DELETE FROM public.cert_auth_associations WHERE id = ${udid}`;
}

async function housekeeping(tx: TxSql, now: Date): Promise<void> {
  const day = 24 * 60 * 60_000;
  await tx`DELETE FROM shade.rate_limits WHERE window_start < ${new Date(now.getTime() - day)}`;
  await tx`DELETE FROM shade.commands WHERE created_at < ${new Date(now.getTime() - 30 * day)}`;
  await plans.deleteExpiredLinkCodes(tx, now);
  // Setups not finished within a week of their latest link are forgotten, and so is NanoMDM's
  // record of any phone that got halfway.
  const stale = await tx<{ id: string; udid: string | null }[]>`
    SELECT id, udid FROM shade.enrollments
    WHERE status = 'waiting' AND (link_issued_at IS NULL OR link_issued_at < ${new Date(now.getTime() - 8 * day)}) LIMIT 500`;
  for (const s of stale) {
    await forgetPhone(tx, s.udid);
    await tx`DELETE FROM shade.enrollments WHERE id = ${s.id}`;
  }
  // A removed phone's record (its choices and activity) is kept 30 days, then deleted.
  await tx`DELETE FROM shade.enrollments WHERE status = 'removed' AND updated_at < ${new Date(now.getTime() - 30 * day)}`;
  // Activity older than a year is deleted.
  await tx`DELETE FROM shade.audit_log WHERE at < ${new Date(now.getTime() - 365 * day)}`;
  // NanoMDM keeps every command and reply; Phone Shade keeps a week of them.
  await tx`DELETE FROM public.commands c WHERE c.created_at < ${new Date(now.getTime() - 7 * day)}
           AND NOT EXISTS (SELECT 1 FROM public.enrollment_queue q LEFT JOIN public.command_results r
                           ON r.id = q.id AND r.command_uuid = q.command_uuid
                           WHERE q.command_uuid = c.command_uuid AND (r.status IS NULL OR r.status = 'NotNow'))`;
}
