import { z } from "zod";

/** PEM values may be given as-is or base64-encoded (easier in some dashboards). */
const pem = z.string().transform((v, ctx) => {
  const text = v.trimStart().startsWith("-----") ? v : Buffer.from(v, "base64").toString("utf8");
  if (!text.includes("-----BEGIN ")) {
    ctx.addIssue({ code: "custom", message: "not a PEM value" });
    return z.NEVER;
  }
  return text;
});

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().default(8080),
  /** The public https address of this API, used in enrollment profiles. */
  PUBLIC_BASE_URL: z.url().refine((u) => u.startsWith("https://"), "must be https"),
  /** NanoMDM on the private network, e.g. http://nanomdm.railway.internal:9000 */
  NANOMDM_URL: z.url(),
  NANOMDM_API_KEY: z.string().min(32),
  NANOMDM_WEBHOOK_HMAC_KEY: z.string().min(32),
  /** Shared with the website backend for /service/v1. Unset leaves that door closed. */
  CORE_SERVICE_KEY: z.string().min(32).optional(),
  /**
   * The switch shortcut's iCloud share link (Shortcuts app, Share, Copy iCloud Link). When set,
   * the app is sent here instead of to the file this server hosts: an iCloud link is the one
   * way of handing out a shortcut that the Shortcuts app reliably accepts on the phone.
   */
  SWITCH_SHORTCUT_ICLOUD_URL: z
    .string()
    .regex(/^https:\/\/www\.icloud\.com\/shortcuts\/[0-9a-f]{32}$/, "must be an https://www.icloud.com/shortcuts/<id> link")
    .optional(),
  /**
   * The version of the switch shortcut this server hands out: the iCloud link's when that is
   * set, otherwise the committed file's. The app is told, and won't offer a shortcut older
   * than it needs. Change it together with the link or the file.
   */
  SWITCH_SHORTCUT_VERSION: z.coerce.number().int().positive().default(2),
  /**
   * The public half of the key CI signs block lists with (base64 of the raw Ed25519 key).
   * Unset: no lists can be published, and phones keep the lists their app shipped with.
   */
  LISTS_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/, "must be 32 bytes, base64")
    .optional(),
  MDM_PUSH_TOPIC: z.string().startsWith("com.apple.mgmt."),
  MDM_PUSH_CERT_PEM: pem,
  MDM_PUSH_KEY_PEM: pem,
  MDM_DEVICE_CA_CERT_PEM: pem,
  MDM_DEVICE_CA_KEY_PEM: pem,
  /** Each replica runs the timer worker unless switched off. */
  RUN_WORKER: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Name the variables only; never echo values.
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))].join(", ");
    throw new Error(`missing or invalid configuration: ${names}`);
  }
  return parsed.data;
}
