import { generateKeyPair, generateKeyPairSync, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import forge from "node-forge";

/**
 * Device identities. Each enrollment gets its own key and certificate, issued by Phone
 * Shade's private device CA with the enrollment ID as the common name. NanoMDM checks every
 * request is signed by a certificate from this CA; the MDM proxy checks the common name
 * matches the enrollment the request claims to be. The CA's key never leaves the server's
 * environment, and the CA is never installed on a phone as a trusted root: the phone only
 * receives its own identity.
 */
export interface DeviceCa {
  cert: forge.pki.Certificate;
  key: forge.pki.rsa.PrivateKey;
}

export function loadDeviceCa(certPem: string, keyPem: string): DeviceCa {
  return { cert: forge.pki.certificateFromPem(certPem), key: forge.pki.privateKeyFromPem(keyPem) as forge.pki.rsa.PrivateKey };
}

const IDENTITY_YEARS = 10;
/** forge's types call this field a tag class, but it takes the ASN.1 string type. */
const UTF8_STRING = forge.asn1.Type.UTF8 as unknown as forge.asn1.Class;

const generateRsa = promisify(generateKeyPair);

export async function issueIdentity(ca: DeviceCa, enrollmentId: string, now: Date): Promise<{ pkcs12: Uint8Array; password: string; certPem: string }> {
  // Off the event loop: key generation takes tens of milliseconds.
  const { privateKey, publicKey } = await generateRsa("rsa", { modulusLength: 2048 });
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  // Positive serial: first byte below 0x80.
  cert.serialNumber = `0${randomBytes(15).toString("hex")}`;
  cert.validity.notBefore = new Date(now.getTime() - 60_000);
  cert.validity.notAfter = new Date(now);
  cert.validity.notAfter.setFullYear(now.getFullYear() + IDENTITY_YEARS);
  cert.setSubject([
    // UTF8String: forge defaults to PrintableString, which can't hold the "_" an enrollment ID
    // may contain, and NanoMDM (Go's x509) refuses such a certificate outright.
    { name: "commonName", value: enrollmentId, valueTagClass: UTF8_STRING },
    { name: "organizationName", value: "Phone Shade" },
  ]);
  cert.setIssuer(ca.cert.subject.attributes);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
    { name: "extKeyUsage", clientAuth: true },
  ]);
  cert.sign(ca.key, forge.md.sha256.create());
  const password = randomBytes(18).toString("base64url");
  const p12 = forge.pkcs12.toPkcs12Asn1(key, [cert], password, {
    algorithm: "3des",
    friendlyName: "Phone Shade",
    generateLocalKeyId: true,
  });
  const der = forge.asn1.toDer(p12).getBytes();
  return { pkcs12: new Uint8Array(Buffer.from(der, "binary")), password, certPem: forge.pki.certificateToPem(cert) };
}

/** Creates a new device CA. Run once per environment by scripts/create-device-ca. */
export function createDeviceCa(now: Date): { certPem: string; keyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  cert.serialNumber = `0${randomBytes(15).toString("hex")}`;
  cert.validity.notBefore = now;
  cert.validity.notAfter = new Date(now);
  cert.validity.notAfter.setFullYear(now.getFullYear() + 25);
  const subject = [
    { name: "commonName", value: "Phone Shade device identity CA" },
    { name: "organizationName", value: "Phone Shade" },
  ];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([
    { name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true },
    { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
    { name: "subjectKeyIdentifier" },
  ]);
  cert.sign(key, forge.md.sha256.create());
  return { certPem: forge.pki.certificateToPem(cert), keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}
