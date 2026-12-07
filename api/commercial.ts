import { createClient } from "@supabase/supabase-js";
import { fingerprint, issueLease, readPublicKey, verify } from "../commercial/crypto.js";

const allowed = new Set([
  "overview", "request", "report", "challenge", "lease", "revoke_device",
  "admin_list", "admin_proof", "admin_confirm", "admin_reject", "admin_activate",
  "admin_suspend", "admin_resume", "admin_revoke", "admin_revoke_device", "admin_restore_device",
  "admin_plan", "admin_qik", "admin_issue",
]);
const identifier = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const noCache = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
type Params = Record<string, unknown>;
const maxProof = 2 * 1024 * 1024;

function respond(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: noCache });
}

function failure(error: string): Response {
  const status = {
    session: 401, forbidden: 403, license: 403, device: 403, device_limit: 409,
    challenge: 409, busy: 429, duplicate: 409, open_payment: 409, license_conflict: 409,
    temporary: 503, proof: 404, too_large: 413, method: 405, qik: 409,
  }[error] ?? 400;
  return respond({ error }, status);
}

async function body(request: Request): Promise<Params> {
  if (Number(request.headers.get("content-length")) > 2_800_000) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let result = "";
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 2_800_000) { await reader.cancel(); throw new RangeError(); }
    result += decoder.decode(value, { stream: true });
  }
  const parsed: unknown = JSON.parse(result + decoder.decode());
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError();
  return parsed as Params;
}

function validIban(value: string): boolean {
  if (!/^DO[0-9]{2}[A-Z]{4}[0-9]{20}$/.test(value)) return false;
  const digits = (value.slice(4) + value.slice(0, 4)).replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  return BigInt(digits) % 97n === 1n;
}

function validProof(mime: unknown, proof: unknown): boolean {
  if (typeof proof !== "string" || proof.length > Math.ceil(maxProof / 3) * 4) return false;
  const bytes = Buffer.from(proof, "base64");
  if (!bytes.length || bytes.length > maxProof || bytes.toString("base64") !== proof) return false;
  if (mime === "application/pdf") return bytes.subarray(0, 5).toString() === "%PDF-";
  if (mime === "image/png") return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (mime === "image/jpeg") return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  if (mime === "image/webp") return bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  return false;
}

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") return failure("method");
    const { PHOTON_ORIGIN: origin, SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publicKey,
      SUPABASE_SERVER_KEY: serverKey, PHOTON_LICENSE_PRIVATE_JWK: signingJwk } = process.env;
    if (!origin || !url || !publicKey || !serverKey || !signingJwk) return failure("temporary");
    if (request.headers.get("origin") !== origin) return failure("forbidden");
    const token = request.headers.get("authorization")?.match(/^Bearer ([\w.-]+)$/i)?.[1];
    if (!token || token.length > 8192) return failure("session");
    const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };
    try {
      const { data, error } = await createClient(url, publicKey, { auth }).auth.getUser(token);
      if (error || !data.user) return failure(error?.status === 0 || (error?.status ?? 0) >= 500 ? "temporary" : "session");
      const session = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()).session_id;
      if (typeof session !== "string" || !identifier.test(session)) return failure("session");
      const input = await body(request);
      const { action, ...args } = input;
      if (typeof action !== "string" || !allowed.has(action)) return failure("invalid");
      if ("id" in args && (typeof args.id !== "string" || !identifier.test(args.id))) return failure("invalid");

      const db = createClient(url, serverKey, { auth });
      const call = async (operation: string, values: Params) => {
        const { data: result, error: dbError } = await db.rpc("photon_dispatch", {
          actor: data.user.id, session, action: operation, args: values,
        });
        if (dbError || !result || typeof result !== "object") throw new Error("Database operation failed");
        return result;
      };
      if (action === "admin_issue" && (typeof args.plan_id !== "string" || !identifier.test(args.plan_id))) return failure("invalid");
      if (action === "admin_qik" && (typeof args.iban !== "string" || !validIban(args.iban))) return failure("invalid");
      if (action === "report") {
        if (typeof args.reference !== "string" || !args.reference.trim() || args.reference.trim().length > 100
          || !validProof(args.mime, args.proof)) return failure("invalid");
        args.reference = args.reference.trim();
      }
      if (action === "challenge" || action === "lease") {
        let key;
        try { key = readPublicKey(args.publicKey); } catch { return failure("invalid"); }
        args.key = await fingerprint(key);
        if (action === "lease") {
          const { challenge, signature, label } = args;
          if (typeof challenge !== "string" || !identifier.test(challenge) || typeof signature !== "string"
            || (label !== undefined && (typeof label !== "string" || !label.trim() || label.trim().length > 100))) return failure("invalid");
          const challengeState = await call("challenge_read", args);
          if (challengeState.error) return failure(challengeState.error);
          try {
            if (!await verify(key, "ZT-PHOTON-DEVICE/1:" + challenge, signature)) return failure("challenge");
          } catch { return failure("challenge"); }
          if (typeof label === "string") args.label = label.trim();
        }
      }
      const result = await call(action, args);
      if (result.error) return failure(result.error);
      if (action === "lease") {
        const { license, device, iat, exp } = result;
        const lease = await issueLease(JSON.parse(signingJwk), {
          v: 1, aud: origin, sub: data.user.id, key: String(args.key), license, device, iat, exp,
        });
        return respond({ lease });
      }
      return respond(result);
    } catch (error) {
      if (error instanceof RangeError) return failure("too_large");
      if (error instanceof SyntaxError || error instanceof TypeError && !token.includes(".")) return failure("invalid");
      console.error("ZT PHOTON: error interno en la API comercial");
      return failure("temporary");
    }
  },
};
