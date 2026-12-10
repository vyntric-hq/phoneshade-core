import { existsSync, readFileSync } from "node:fs";
import { readBuiltCatalog } from "@phoneshade/catalog";
import { serve } from "@hono/node-server";
import { DeviceService } from "./app/device-service.js";
import { FilterLists } from "./app/filter-lists.js";
import { fetchAppleReleases, IosReleases } from "./apple/ios-releases.js";
import { loadConfig } from "./config.js";
import { createSql } from "./db.js";
import { createApp, SWITCH_SHORTCUT_PATH } from "./http/app.js";
import { loadDeviceCa } from "./mdm/identity.js";
import { migrate } from "./migrate.js";
import { NanoMdmClient } from "./mdm/nanomdm.js";
import { startWorker } from "./worker.js";

const log = (msg: string, fields: Record<string, unknown> = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), msg, ...fields }));

const config = loadConfig();
const sql = createSql(config.DATABASE_URL, { max: 8 });
const nanomdm = new NanoMdmClient(config.NANOMDM_URL, config.NANOMDM_API_KEY);
const now = () => new Date();
const catalog = readBuiltCatalog();

// Migrations run at boot under an advisory lock, so replicas starting together take turns.
const applied = await migrate(sql);
if (applied.length) log("migrations applied", { applied });

/** Apple's list of current iOS releases, re-read every few hours; requests never wait on it. */
const RELEASES_REFRESH_MS = 6 * 60 * 60 * 1000;
const iosReleases = new IosReleases(fetchAppleReleases, log);
void iosReleases.refresh();
const releasesTimer = setInterval(() => void iosReleases.refresh(), RELEASES_REFRESH_MS);
releasesTimer.unref();

/** Built and signed by hand (bin/build-switch-shortcut.mjs); absent until then. */
const switchShortcutFile = new URL("../../assets/phone-shade-switch.shortcut", import.meta.url);
const switchShortcut = existsSync(switchShortcutFile) ? readFileSync(switchShortcutFile) : null;

const service = new DeviceService({
  sql,
  log,
  catalog,
  mdm: nanomdm,
  clock: { now },
  publicBaseUrl: config.PUBLIC_BASE_URL,
  pushTopic: config.MDM_PUSH_TOPIC,
  deviceCa: loadDeviceCa(config.MDM_DEVICE_CA_CERT_PEM, config.MDM_DEVICE_CA_KEY_PEM),
  isLatestIos: (model, osVersion) => iosReleases.isLatest(model, osVersion),
  switchShortcutUrl: config.SWITCH_SHORTCUT_ICLOUD_URL ?? (switchShortcut ? new URL(SWITCH_SHORTCUT_PATH, config.PUBLIC_BASE_URL).toString() : null),
  switchShortcutVersion: config.SWITCH_SHORTCUT_VERSION,
});

const healthy = async (): Promise<boolean> => {
  try {
    await sql`SELECT 1`;
    return await nanomdm.healthy();
  } catch {
    return false;
  }
};

const lists = new FilterLists({ sql, publicKey: config.LISTS_PUBLIC_KEY ?? null, now });
const app = createApp({ service, lists, sql, nanomdmUrl: config.NANOMDM_URL, webhookHmacKey: config.NANOMDM_WEBHOOK_HMAC_KEY, serviceKey: config.CORE_SERVICE_KEY ?? null, switchShortcut, healthy, now, log });
const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "::" }, (info) => log("listening", { port: info.port, catalog: catalog.contentHash.slice(0, 12) }));

/** NanoMDM needs the push certificate to wake phones. Uploading is idempotent, so every replica does it at boot. */
void (async () => {
  for (let attempt = 0; ; attempt++) {
    try {
      const topic = await nanomdm.putPushCert(config.MDM_PUSH_CERT_PEM, config.MDM_PUSH_KEY_PEM);
      if (topic !== config.MDM_PUSH_TOPIC) log("push certificate topic differs from MDM_PUSH_TOPIC", { topic });
      log("push certificate ready");
      return;
    } catch (err) {
      log("push certificate upload failed; retrying", { error: (err as Error).message });
      await new Promise((r) => setTimeout(r, Math.min(60_000, 2_000 * 2 ** attempt)));
    }
  }
})();

const stopWorker = config.RUN_WORKER ? startWorker({ sql, service, now, log }) : async () => {};

const shutdown = async (signal: string) => {
  log("shutting down", { signal });
  server.close();
  await stopWorker();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
