import { createHash } from "node:crypto";
import { type PlistDict, PlistInteger, PlistReal, toPlistXml } from "./plist.js";
import { assertProfileSafe, UnsafeProfileError } from "./safety.js";
import { uuidV5 } from "./uuid.js";

/** A finished profile, ready for the management server to send. */
export interface CompiledProfile {
  /** Stable PayloadIdentifier; sending a new version replaces the old one on the phone. */
  identifier: string;
  /** sha256 of the settings alone. Equal hashes mean equal settings; used for drift checks. */
  contentHash: string;
  xml: string;
}

const one = new PlistInteger(1);
const ENROLLMENT_ID = /^[A-Za-z0-9_-]{8,128}$/;

export function assertEnrollmentId(enrollmentId: string): void {
  if (!ENROLLMENT_ID.test(enrollmentId)) throw new RangeError("enrollment ID must be 8-128 letters, digits, - or _");
}

/** Serializes with sorted keys, so the hash depends on the settings and not on code order. */
function canonicalJson(value: unknown): string {
  // Tag numbers with their plist type, so <integer>1 and <real>1 hash differently.
  if (value instanceof PlistInteger) return `{"$integer":${value.value}}`;
  if (value instanceof PlistReal) return `{"$real":${value.value}}`;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Wraps one payload in a removable Configuration profile with UUIDs derived from the
 * enrollment, the identifier, and the content. The same inputs give the same bytes on
 * every replica, so resending is idempotent.
 */
export function wrapPayload(args: {
  enrollmentId: string;
  identifier: string;
  displayName: string;
  description: string;
  payload: { type: string; displayName: string; settings: PlistDict };
}): CompiledProfile {
  assertEnrollmentId(args.enrollmentId);
  for (const key of Object.keys(args.payload.settings)) {
    if (key.startsWith("Payload")) throw new UnsafeProfileError(`setting ${key} would overwrite the envelope`);
  }
  const payloadIdentifier = `${args.identifier}.${args.payload.type.split(".").at(-1)}`;
  const contentHash = createHash("sha256")
    .update(canonicalJson({ type: args.payload.type, identifier: payloadIdentifier, settings: args.payload.settings }))
    .digest("hex");
  const seed = `${args.enrollmentId}:${args.identifier}:${contentHash}`;

  const profile: PlistDict = {
    PayloadContent: [
      {
        // Settings first, so the envelope keys below always win.
        ...args.payload.settings,
        PayloadType: args.payload.type,
        PayloadVersion: one,
        PayloadIdentifier: payloadIdentifier,
        PayloadUUID: uuidV5(`${seed}:payload`),
        PayloadDisplayName: args.payload.displayName,
      },
    ],
    PayloadDisplayName: args.displayName,
    PayloadDescription: args.description,
    PayloadIdentifier: args.identifier,
    PayloadOrganization: "Phone Shade",
    PayloadRemovalDisallowed: false,
    PayloadType: "Configuration",
    PayloadUUID: uuidV5(`${seed}:profile`),
    PayloadVersion: one,
  };
  assertProfileSafe(profile as Record<string, unknown>);
  return { identifier: args.identifier, contentHash, xml: toPlistXml(profile) };
}
