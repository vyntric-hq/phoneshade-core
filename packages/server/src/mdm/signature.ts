import forge from "node-forge";

/**
 * Reads the enrollment ID from the certificate in a request's Mdm-Signature header.
 *
 * This doesn't verify the signature; NanoMDM does that, using this same certificate and
 * Phone Shade's device CA. The proxy only uses it to refuse a request whose ?ps= enrollment
 * doesn't match the certificate it was signed with, so one phone can't speak for another.
 */
export function enrollmentIdFromSignature(header: string | undefined): string | null {
  if (!header || header.length > 16_384) return null;
  try {
    const der = forge.util.decode64(header.replace(/\s+/g, ""));
    const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der)) as forge.pkcs7.PkcsSignedData;
    const certs = msg.certificates ?? [];
    if (certs.length !== 1) return null;
    const cn = certs[0]!.subject.getField("CN") as { value?: unknown } | null;
    return typeof cn?.value === "string" ? cn.value : null;
  } catch {
    return null;
  }
}
