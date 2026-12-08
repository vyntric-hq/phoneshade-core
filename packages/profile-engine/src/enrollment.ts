import { assertEnrollmentId } from "./envelope.js";
import { PlistData, PlistInteger, toPlistXml } from "./plist.js";
import { isDict, parsePlistXml } from "./plist-parse.js";
import { uuidV5 } from "./uuid.js";

/**
 * The enrollment profile: the one file the user installs by hand, which lets Phone Shade's
 * management server send the profiles in this package. It is always removable, and removing
 * it removes everything Phone Shade installed.
 *
 * AccessRights is where the phone itself enforces what the server may do. Phone Shade asks
 * only for: inspect profiles (1), install and remove profiles (2), basic device information
 * (16), security information such as "a passcode is set" (1024), and settings (2048, used
 * only to switch Bluetooth on supervised phones). It never asks for lock and passcode
 * removal (4), erase (8), network information (32), provisioning profiles (64, 128),
 * installed apps (256), restriction queries (512), or app management (4096), so the phone
 * refuses those commands even if a server tried to send them.
 */
export const ENROLLMENT_PROFILE_IDENTIFIER = "app.phoneshade.enrollment";
export const ACCESS_RIGHTS = 1 | 2 | 16 | 1024 | 2048;
const FORBIDDEN_ACCESS_RIGHTS = 4 | 8 | 32 | 64 | 128 | 256 | 512 | 4096;

export class UnsafeEnrollmentError extends Error {
  override name = "UnsafeEnrollmentError";
}

export interface EnrollmentProfileInput {
  enrollmentId: string;
  /** https URL of the management endpoint, without query. */
  serverUrl: string;
  /** APNs topic from the push certificate. */
  topic: string;
  /** The device identity, a PKCS#12 bundle issued for this enrollment only. */
  identity: { pkcs12: Uint8Array; password: string };
}

export function compileEnrollmentProfile(input: EnrollmentProfileInput): string {
  assertEnrollmentId(input.enrollmentId);
  const url = new URL(input.serverUrl);
  if (url.protocol !== "https:" || url.search || url.hash) throw new UnsafeEnrollmentError("server URL must be plain https");
  url.searchParams.set("ps", input.enrollmentId);
  const seed = `${input.enrollmentId}:${ENROLLMENT_PROFILE_IDENTIFIER}`;
  const identityUuid = uuidV5(`${seed}:identity`);
  const one = new PlistInteger(1);
  const xml = toPlistXml({
    PayloadContent: [
      {
        PayloadType: "com.apple.security.pkcs12",
        PayloadVersion: one,
        PayloadIdentifier: `${ENROLLMENT_PROFILE_IDENTIFIER}.identity`,
        PayloadUUID: identityUuid,
        PayloadDisplayName: "Phone Shade connection",
        PayloadCertificateFileName: "phoneshade.p12",
        PayloadContent: new PlistData(input.identity.pkcs12),
        Password: input.identity.password,
      },
      {
        PayloadType: "com.apple.mdm",
        PayloadVersion: one,
        PayloadIdentifier: `${ENROLLMENT_PROFILE_IDENTIFIER}.mdm`,
        PayloadUUID: uuidV5(`${seed}:mdm`),
        PayloadDisplayName: "Phone Shade",
        IdentityCertificateUUID: identityUuid,
        Topic: input.topic,
        ServerURL: url.toString(),
        CheckInURL: url.toString(),
        SignMessage: true,
        CheckOutWhenRemoved: true,
        AccessRights: new PlistInteger(ACCESS_RIGHTS),
      },
    ],
    PayloadDisplayName: "Phone Shade",
    PayloadDescription:
      "Lets Phone Shade apply your privacy settings. Remove it any time to undo everything Phone Shade changed.",
    PayloadIdentifier: ENROLLMENT_PROFILE_IDENTIFIER,
    PayloadOrganization: "Phone Shade",
    PayloadRemovalDisallowed: false,
    PayloadType: "Configuration",
    PayloadUUID: uuidV5(`${seed}:profile`),
    PayloadVersion: one,
  });
  assertEnrollmentProfileSafe(xml);
  return xml;
}

/** Re-reads the enrollment profile and checks it is removable and withholds the dangerous rights. */
export function assertEnrollmentProfileSafe(xml: string): void {
  const p = parsePlistXml(xml);
  if (p["PayloadRemovalDisallowed"] !== false) throw new UnsafeEnrollmentError("enrollment must stay removable");
  const content = p["PayloadContent"];
  if (!Array.isArray(content)) throw new UnsafeEnrollmentError("no payloads");
  const types = content.map((c) => (isDict(c) ? c["PayloadType"] : null)).sort();
  if (types.join(",") !== "com.apple.mdm,com.apple.security.pkcs12") {
    throw new UnsafeEnrollmentError("enrollment must hold exactly an identity and the management payload");
  }
  for (const c of content) {
    if (!isDict(c) || c["PayloadType"] !== "com.apple.mdm") continue;
    const rights = c["AccessRights"];
    if (!(rights instanceof PlistInteger) || rights.value !== ACCESS_RIGHTS || (rights.value & FORBIDDEN_ACCESS_RIGHTS) !== 0) {
      throw new UnsafeEnrollmentError("enrollment asks for rights Phone Shade never uses");
    }
    if (c["CheckOutWhenRemoved"] !== true || c["SignMessage"] !== true) {
      throw new UnsafeEnrollmentError("enrollment must report removal and sign its messages");
    }
  }
}
