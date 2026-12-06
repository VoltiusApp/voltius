import { base64ToBytes } from "@/utils/base64";

const PEM_HEADER = "-----BEGIN CERTIFICATE-----";
const COMMON_NAME_OID = "85,4,3";

export function isPemCertificate(text: string): boolean {
  return text.trimStart().startsWith(PEM_HEADER);
}

// rustls reads PKCS#8, PKCS#1 and SEC1 keys, none of them encrypted.
export function isPemPrivateKey(text: string): boolean {
  return /^-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(text.trimStart()) && !/^Proc-Type:\s*4,ENCRYPTED/m.test(text);
}

interface Tlv { tag: number; start: number; end: number }

function readTlv(der: Uint8Array, at: number): Tlv {
  let length = der[at + 1];
  let start = at + 2;
  if (length & 0x80) {
    const bytes = length & 0x7f;
    length = 0;
    for (let i = 0; i < bytes; i++) length = length * 256 + der[start + i];
    start += bytes;
  }
  if (!(start + length <= der.length)) throw new RangeError("truncated DER");
  return { tag: der[at], start, end: start + length };
}

function children(der: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  for (let at = parent.start; at < parent.end; at = out[out.length - 1].end) out.push(readTlv(der, at));
  return out;
}

export function certificateCommonName(pem: string): string | null {
  const body = pem.split(PEM_HEADER)[1]?.split("-----END")[0];
  if (!body) return null;
  try {
    const der = base64ToBytes(body.replace(/\s+/g, ""));
    const [tbs] = children(der, readTlv(der, 0));
    const fields = children(der, tbs);
    const subject = fields[fields[0].tag === 0xa0 ? 5 : 4];
    for (const rdn of children(der, subject)) {
      for (const attribute of children(der, rdn)) {
        const [oid, value] = children(der, attribute);
        if (value && der.subarray(oid.start, oid.end).join() === COMMON_NAME_OID) {
          return new TextDecoder().decode(der.subarray(value.start, value.end));
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}
