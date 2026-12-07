const encoder = new TextEncoder();
const decoder = new TextDecoder();
const algorithm = { name: "ECDSA", hash: "SHA-256" } as const;
const curve = { name: "ECDSA", namedCurve: "P-256" } as const;
export const clockTolerance = 120_000;
export const maxLeaseHours = 2160;

export interface PublicKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

export interface Lease {
  v: 1;
  aud: string;
  sub: string;
  license: string;
  device: string;
  key: string;
  iat: number;
  exp: number;
}

export function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function unbase64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Formato inválido");
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  if (base64(bytes) !== value) throw new Error("Formato inválido");
  return bytes;
}

export function readPublicKey(value: unknown): PublicKey {
  const key = value as Partial<PublicKey> | null;
  if (key?.kty !== "EC" || key.crv !== "P-256" || typeof key.x !== "string" || typeof key.y !== "string"
    || key.x.length !== 43 || key.y.length !== 43 || "d" in key) throw new Error("Clave pública inválida");
  return { kty: key.kty, crv: key.crv, x: key.x, y: key.y };
}

export async function fingerprint(publicKey: PublicKey): Promise<string> {
  const { crv, kty, x, y } = publicKey;
  return base64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify({ crv, kty, x, y })))));
}

export async function sign(key: CryptoKey, text: string): Promise<string> {
  return base64(new Uint8Array(await crypto.subtle.sign(algorithm, key, encoder.encode(text))));
}

export async function verify(key: PublicKey, text: string, signature: string): Promise<boolean> {
  if (signature.length !== 86) return false;
  const imported = await crypto.subtle.importKey("jwk", key, curve, false, ["verify"]);
  return crypto.subtle.verify(algorithm, imported, unbase64(signature), encoder.encode(text));
}

export async function makeDeviceKey() {
  const pair = await crypto.subtle.generateKey(curve, false, ["sign", "verify"]);
  return { privateKey: pair.privateKey, publicKey: readPublicKey(await crypto.subtle.exportKey("jwk", pair.publicKey)) };
}

export async function issueLease(privateJwk: JsonWebKey, lease: Lease): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", privateJwk, curve, false, ["sign"]);
  const payload = base64(encoder.encode(JSON.stringify(lease)));
  return `${payload}.${await sign(key, "ZT-PHOTON-LEASE/1:" + payload)}`;
}

export async function verifyLease(token: string, publicKey: PublicKey, origin: string, deviceKey: string, now: number, lastSeen: number): Promise<Lease> {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined || token.length > 4096
    || !await verify(publicKey, "ZT-PHOTON-LEASE/1:" + payload, signature)) throw new Error("Firma de licencia inválida");
  const lease = JSON.parse(decoder.decode(unbase64(payload))) as Lease;
  if (lease?.v !== 1 || lease.aud !== origin || lease.key !== deviceKey
    || !lease.sub || !lease.device || !lease.license
    || !Number.isSafeInteger(lease.iat) || !Number.isSafeInteger(lease.exp)
    || lease.exp <= lease.iat || lease.exp - lease.iat > maxLeaseHours * 3_600_000) throw new Error("Licencia incompatible con este dispositivo");
  if (now + clockTolerance < Math.max(lastSeen, lease.iat)) throw new Error("La fecha del dispositivo retrocedió. Corrige el reloj y conecta el dispositivo.");
  if (Math.max(now, lastSeen) >= lease.exp) throw new Error("La autorización sin conexión venció. Conéctate para renovarla.");
  return lease;
}
