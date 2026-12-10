import forge from "node-forge";
import { IosReleases, type IosRelease } from "../src/apple/ios-releases.js";
import { issueIdentity } from "../src/mdm/identity.js";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { type Catalog, readBuiltCatalog } from "@phoneshade/catalog";
import { type SafeCommand, toPlistXmlForTests } from "./plist.js";
import { DeviceService } from "../src/app/device-service.js";
import { FilterLists } from "../src/app/filter-lists.js";
import { createSql, type Sql } from "../src/db.js";
import { createApp } from "../src/http/app.js";
import { createDeviceCa, loadDeviceCa } from "../src/mdm/identity.js";
import type { MdmQueue } from "../src/mdm/nanomdm.js";
import { migrate } from "../src/migrate.js";

export const TEST_DB = process.env["TEST_DATABASE_URL"];
export const HMAC_KEY = "k".repeat(40);
const ca = createDeviceCa(new Date("2026-01-01T00:00:00Z"));
export const DEVICE_CA = loadDeviceCa(ca.certPem, ca.keyPem);

/** Records commands instead of sending them; can be told to fail like an unreachable NanoMDM. */
export class FakeMdm implements MdmQueue {
  sent: { udid: string; command: SafeCommand }[] = [];
  failing = false;
  async enqueue(udid: string, command: SafeCommand): Promise<void> {
    if (this.failing) throw new Error("nanomdm unreachable");
    this.sent.push({ udid, command });
  }
  take(): SafeCommand[] {
    const out = this.sent.map((s) => s.command);
    this.sent = [];
    return out;
  }
}

export const SERVICE_KEY = "test-service-key-0123456789-0123456789";

export class TestClock {
  constructor(public t = new Date("2026-12-08T15:00:00Z")) {}
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

export async function freshDatabase(): Promise<Sql> {
  const sql = createSql(TEST_DB!, { max: 4 });
  await sql.unsafe("DROP SCHEMA IF EXISTS shade CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(sql);
  return sql;
}

/** A throwaway key pair standing in for the one CI signs block lists with. */
const listsKeyPair = generateKeyPairSync("ed25519");
export const LISTS_KEY = {
  privateKey: listsKeyPair.privateKey,
  publicKey: listsKeyPair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
};

export function makeApp(sql: Sql, opts: { catalog?: Catalog } = {}) {
  const mdm = new FakeMdm();
  const clock = new TestClock();
  const catalog = opts.catalog ?? readBuiltCatalog();
  /** What Apple's release feed says; empty (unknown) until a test fills it and refreshes. */
  const feed: { list: IosRelease[] } = { list: [] };
  const releases = new IosReleases(async () => feed.list);
  const service = new DeviceService({
    sql,
    catalog,
    mdm,
    clock,
    publicBaseUrl: "https://api.test",
    pushTopic: "com.apple.mgmt.External.test",
    deviceCa: DEVICE_CA,
    isLatestIos: (model, osVersion) => releases.isLatest(model, osVersion),
    switchShortcutUrl: "https://api.test/shortcuts/phone-shade-switch.shortcut",
    switchShortcutVersion: 3,
  });
  const lists = new FilterLists({ sql, publicKey: LISTS_KEY.publicKey, now: clock.now });
  const app = createApp({
    service,
    lists,
    sql,
    nanomdmUrl: "http://nanomdm.invalid:9000",
    webhookHmacKey: HMAC_KEY,
    serviceKey: SERVICE_KEY,
    switchShortcut: Buffer.from("signed-shortcut-bytes"),
    healthy: async () => true,
    now: clock.now,
    log: () => {},
  });
  return { app, mdm, clock, service, catalog, feed, releases };
}

export function plistBody(dict: Record<string, unknown>): string {
  return Buffer.from(toPlistXmlForTests(dict)).toString("base64");
}

export function signedWebhook(event: unknown, key = HMAC_KEY): RequestInit {
  const body = JSON.stringify(event);
  return {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-hmac-signature": createHmac("sha256", key).update(body).digest("base64") },
  };
}

/** Signs a body the way a phone does with SignMessage: a detached CMS signature with its identity. */
export async function phoneSignature(enrollmentId: string, body: string): Promise<string> {
  const id = await issueIdentity(DEVICE_CA, enrollmentId, new Date());
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(Buffer.from(id.pkcs12).toString("binary")), id.password);
  const key = p12.getBags({ bagType: forge.pki.oids["pkcs8ShroudedKeyBag"]! })[forge.pki.oids["pkcs8ShroudedKeyBag"]!]![0]!.key!;
  const cert = p12.getBags({ bagType: forge.pki.oids["certBag"]! })[forge.pki.oids["certBag"]!]![0]!.cert!;
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(body);
  p7.addCertificate(cert);
  p7.addSigner({ key, certificate: cert, digestAlgorithm: forge.pki.oids["sha256"]! });
  p7.sign({ detached: true });
  return forge.util.encode64(forge.asn1.toDer(p7.toAsn1()).getBytes());
}

