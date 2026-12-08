import { type CompiledProfile, wrapPayload } from "./envelope.js";

/**
 * Encrypted DNS for Pro members who bring their own NextDNS or Control D setup.
 * Sent as its own profile so it can be added and removed without touching the
 * privacy settings. The phone always lets the user switch it off.
 */
export const DNS_IDENTIFIER = "app.phoneshade.dns";

export type DnsProvider = "nextdns" | "controld";

export interface DnsIntegration {
  provider: DnsProvider;
  id: string;
}

const PROVIDERS: Record<DnsProvider, { id: RegExp; host: string; label: string }> = {
  nextdns: { id: /^[a-f0-9]{6}$/, host: "dns.nextdns.io", label: "NextDNS" },
  controld: { id: /^[a-z0-9]{6,32}$/, host: "dns.controld.com", label: "Control D" },
};

export class IntegrationInputError extends Error {
  override name = "IntegrationInputError";
}

/**
 * Accepts what people paste: a bare ID or the provider's own DNS-over-HTTPS link.
 * Anything else is refused, so no arbitrary server address can end up on a phone.
 */
export function parseIntegrationInput(provider: DnsProvider, input: string): DnsIntegration {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new IntegrationInputError("Unknown encrypted lookup service.");
  const spec = PROVIDERS[provider];
  const trimmed = input.trim();
  let id = trimmed;
  if (trimmed.includes("/")) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new IntegrationInputError(`That doesn't look like a ${spec.label} link.`);
    }
    const segments = url.pathname.split("/").filter(Boolean);
    if (url.protocol !== "https:" || url.hostname !== spec.host || segments.length !== 1 || url.search || url.hash || url.port || url.username) {
      throw new IntegrationInputError(`Use the link from your ${spec.label} setup page, starting with https://${spec.host}/.`);
    }
    id = segments[0]!;
  }
  id = id.toLowerCase();
  if (!spec.id.test(id)) throw new IntegrationInputError(`That isn't a valid ${spec.label} ID.`);
  return { provider, id };
}

export function compileDnsProfile(integration: DnsIntegration, opts: { enrollmentId: string }): CompiledProfile {
  // Re-validate: callers may hand us stored data rather than freshly parsed input.
  const { id } = parseIntegrationInput(integration.provider, integration.id);
  const spec = PROVIDERS[integration.provider];
  return wrapPayload({
    enrollmentId: opts.enrollmentId,
    identifier: DNS_IDENTIFIER,
    displayName: `Phone Shade with ${spec.label}`,
    description: `Sends your browsing lookups to your own ${spec.label} account over an encrypted connection.`,
    payload: {
      type: "com.apple.dnsSettings.managed",
      displayName: `${spec.label} encrypted lookups`,
      settings: { DNSSettings: { DNSProtocol: "HTTPS", ServerURL: `https://${spec.host}/${id}` } },
    },
  });
}
