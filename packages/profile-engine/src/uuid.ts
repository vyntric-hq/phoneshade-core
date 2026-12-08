import { createHash } from "node:crypto";

/** Phone Shade's UUIDv5 namespace (itself a v5 UUID of "phoneshade.app" in the DNS namespace). */
export const PHONESHADE_NAMESPACE = "726E98E6-72C7-5C80-95E5-37A63AD9CC5E";

/** RFC 9562 name-based UUID (version 5, SHA-1). Same inputs, same UUID, on every server. */
export function uuidV5(name: string, namespace: string = PHONESHADE_NAMESPACE): string {
  const ns = Buffer.from(namespace.replaceAll("-", ""), "hex");
  if (ns.length !== 16) throw new RangeError("namespace must be a UUID");
  const hash = createHash("sha1").update(ns).update(name, "utf8").digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toUpperCase();
}
