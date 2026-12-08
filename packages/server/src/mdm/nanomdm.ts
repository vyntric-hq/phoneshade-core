import { assertCommandSafe, type SafeCommand } from "@phoneshade/profile-engine";

/**
 * The only way the server talks to NanoMDM's API. NanoMDM is reachable only on the
 * private network; its API is never exposed publicly.
 *
 * enqueue takes a SafeCommand and checks its XML once more right before it leaves, so a
 * command can't reach a phone without passing the gate in @phoneshade/profile-engine.
 */
export interface MdmQueue {
  enqueue(udid: string, command: SafeCommand): Promise<void>;
}

export class NanoMdmError extends Error {
  override name = "NanoMdmError";
}

const TIMEOUT_MS = 8_000;

export class NanoMdmClient implements MdmQueue {
  private readonly auth: string;
  constructor(
    private readonly baseUrl: string,
    apiKey: string,
  ) {
    this.auth = `Basic ${Buffer.from(`nanomdm:${apiKey}`).toString("base64")}`;
  }

  async enqueue(udid: string, command: SafeCommand): Promise<void> {
    assertCommandSafe(command.xml);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(udid)) throw new NanoMdmError("not a device ID");
    const res = await this.request(`/v1/enqueue/${encodeURIComponent(udid)}`, { method: "PUT", body: command.xml });
    if (!res.ok) throw new NanoMdmError(`enqueue failed: HTTP ${res.status}`);
  }

  /** Stores the APNs push certificate; NanoMDM replaces any earlier one for the same topic. */
  async putPushCert(certPem: string, keyPem: string): Promise<string> {
    const res = await this.request("/v1/pushcert", { method: "PUT", body: `${certPem.trim()}\n${keyPem.trim()}\n` });
    if (!res.ok) throw new NanoMdmError(`push certificate upload failed: HTTP ${res.status}`);
    const body = (await res.json()) as { topic?: string };
    return body.topic ?? "";
  }

  async healthy(): Promise<boolean> {
    try {
      const res = await this.request("/version", { method: "GET" });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async request(path: string, init: { method: string; body?: string }): Promise<Response> {
    return fetch(new URL(path, this.baseUrl), {
      method: init.method,
      headers: { authorization: this.auth, ...(init.body ? { "content-type": "application/xml" } : {}) },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }
}
