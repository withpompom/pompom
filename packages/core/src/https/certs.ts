// The certificates for HTTPS per user (docs/https-plan.md): a local authority that can vouch only for
// `pompom.localhost` and only for web servers, and the server certificate it signs. Keys are ECDSA
// P-256. Nothing here touches a store or a file: making, reading and checking only.
import { randomBytes, webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

/** The one name Pompom serves under, and the only one its authority may vouch for. */
export const HOST = "pompom.localhost";
/** The authority's life, and the server certificate's (the most Apple accepts from a user's root). */
export const AUTHORITY_DAYS = 3650;
/** Apple counts the whole span from notBefore to notAfter, and refuses one over 825 days. */
export const SERVER_DAYS = 824;
/** Renewed this long before it ends. */
export const RENEW_DAYS = 30;

const DAY = 86_400_000;
const ALG = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

/** DER: a tag, its length, and its contents. */
function der(tag: number, body: Uint8Array): Uint8Array {
  const len = body.length;
  const head =
    len < 0x80 ? [tag, len] : len < 0x100 ? [tag, 0x81, len] : [tag, 0x82, len >> 8, len & 0xff];
  const out = new Uint8Array(head.length + len);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/**
 * Name constraints (RFC 5280, 4.2.1.10): permitted only the DNS name `pompom.localhost` (and, by
 * how the rule works, names under it), every IPv4 and IPv6 address excluded.
 */
export function nameConstraints(host = HOST): Uint8Array {
  const dns = der(0x82, new TextEncoder().encode(host)); // [2] dNSName
  const ipv4 = der(0x87, new Uint8Array(8)); // [7] iPAddress: 0.0.0.0/0
  const ipv6 = der(0x87, new Uint8Array(32)); // [7] iPAddress: ::/0
  const subtree = (name: Uint8Array) => der(0x30, name);
  return der(0x30, cat(der(0xa0, subtree(dns)), der(0xa1, cat(subtree(ipv4), subtree(ipv6)))));
}

const NAME_CONSTRAINTS_OID = "2.5.29.30";

export interface Made {
  /** PEM. */
  cert: string;
  /** PKCS #8 PEM: a secret, for the secrets store only. */
  key: string;
  /** SHA-256 of the certificate, hex, lower case. */
  fingerprint: string;
  notAfter: number;
}

const serial = () => {
  const b = webcrypto.getRandomValues(new Uint8Array(16));
  b[0] = (b[0] as number) & 0x7f; // positive
  return Buffer.from(b).toString("hex");
};

async function pemKey(key: CryptoKey): Promise<string> {
  const b = Buffer.from(await webcrypto.subtle.exportKey("pkcs8", key)).toString("base64");
  return `-----BEGIN PRIVATE KEY-----\n${b.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

async function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return webcrypto.subtle.importKey(
    "pkcs8",
    new Uint8Array(Buffer.from(body, "base64")),
    ALG,
    true,
    ["sign"],
  ) as unknown as Promise<CryptoKey>;
}

async function fingerprintOf(cert: x509.X509Certificate): Promise<string> {
  return Buffer.from(await cert.getThumbprint("SHA-256")).toString("hex");
}

/** A new authority for this user: it may sign only server certificates for `pompom.localhost`. */
export async function makeAuthority(o: { now?: number; host?: string } = {}): Promise<Made> {
  const now = o.now ?? Date.now();
  const keys = (await webcrypto.subtle.generateKey(ALG, true, [
    "sign",
    "verify",
  ])) as unknown as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    // A name of its own for each authority: NSS keeps every certificate with one subject under
    // one name, so two of Pompom's authorities sharing one would be taken for each other there.
    name: `CN=Pompom on this computer ${randomBytes(4).toString("hex")}, O=Pompom`,
    notBefore: new Date(now - DAY),
    notAfter: new Date(now + AUTHORITY_DAYS * DAY),
    signingAlgorithm: ALG,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      // Only web servers: on Windows the user's Root store trusts an authority for every purpose.
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.Extension(
        NAME_CONSTRAINTS_OID,
        true,
        nameConstraints(o.host ?? HOST).buffer as ArrayBuffer,
      ),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return {
    cert: cert.toString("pem"),
    key: await pemKey(keys.privateKey),
    fingerprint: await fingerprintOf(cert),
    notAfter: cert.notAfter.getTime(),
  };
}

/** A server certificate for `pompom.localhost`, signed by the authority. */
export async function makeServer(
  authority: { cert: string; key: string },
  o: { now?: number; host?: string } = {},
): Promise<Made> {
  const now = o.now ?? Date.now();
  const host = o.host ?? HOST;
  const ca = new x509.X509Certificate(authority.cert);
  const caKey = await importKey(authority.key);
  const keys = (await webcrypto.subtle.generateKey(ALG, true, [
    "sign",
    "verify",
  ])) as unknown as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: `CN=${host}`,
    issuer: ca.subject,
    // A little before now, for a clock a moment behind; the whole span within Apple's limit.
    notBefore: new Date(now - 3_600_000),
    notAfter: new Date(now - 3_600_000 + SERVER_DAYS * DAY),
    signingAlgorithm: ALG,
    publicKey: keys.publicKey,
    signingKey: caKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.SubjectAlternativeNameExtension([{ type: "dns", value: host }], false),
      await x509.AuthorityKeyIdentifierExtension.create(ca, false),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return {
    cert: cert.toString("pem"),
    key: await pemKey(keys.privateKey),
    fingerprint: await fingerprintOf(cert),
    notAfter: cert.notAfter.getTime(),
  };
}

/** What a certificate says, for `doctor` and for renewing in time. */
export async function describe(pem: string): Promise<{
  subject: string;
  notAfter: number;
  fingerprint: string;
  names: string[];
}> {
  const cert = new x509.X509Certificate(pem);
  const san = cert.getExtension(x509.SubjectAlternativeNameExtension);
  return {
    subject: cert.subject,
    notAfter: cert.notAfter.getTime(),
    fingerprint: await fingerprintOf(cert),
    names: san ? san.names.items.map((n) => n.value) : [],
  };
}

/** Whether a certificate should be renewed now. */
export const dueForRenewal = (notAfter: number, now = Date.now()) =>
  notAfter - now < RENEW_DAYS * DAY;
