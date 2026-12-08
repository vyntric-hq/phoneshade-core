import { PlistInteger, type SafeCommand } from "@phoneshade/profile-engine";

export type { SafeCommand };

/** A loose plist writer for building fake phone replies in tests. */
export function toPlistXmlForTests(dict: Record<string, unknown>): string {
  const w = (v: unknown): string => {
    if (typeof v === "string") return `<string>${v.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</string>`;
    if (typeof v === "boolean") return v ? "<true/>" : "<false/>";
    if (v instanceof PlistInteger) return `<integer>${v.value}</integer>`;
    if (typeof v === "number") return `<integer>${v}</integer>`;
    if (Array.isArray(v)) return `<array>${v.map(w).join("")}</array>`;
    return `<dict>${Object.entries(v as Record<string, unknown>).map(([k, x]) => `<key>${k}</key>${w(x)}`).join("")}</dict>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${w(dict)}</plist>\n`;
}
