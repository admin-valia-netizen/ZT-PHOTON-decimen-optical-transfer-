import assert from "node:assert/strict";
import test from "node:test";
import { clockTolerance, fingerprint, issueLease, makeDeviceKey, readPublicKey, sign, verify, verifyLease, type Lease } from "../commercial/crypto";

test("offline leases enforce the signature, origin, device, expiration and clock", async () => {
  const issuer = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const signer = await crypto.subtle.exportKey("jwk", issuer.privateKey);
  const publicKey = readPublicKey(await crypto.subtle.exportKey("jwk", issuer.publicKey));
  const device = await makeDeviceKey();
  const other = await makeDeviceKey();
  const now = 1_800_000_000_000;
  const lease: Lease = {
    v: 1, aud: "https://photon.example", sub: crypto.randomUUID(), key: await fingerprint(device.publicKey),
    license: crypto.randomUUID(), device: crypto.randomUUID(), iat: now, exp: now + 3_600_000,
  };
  const token = await issueLease(signer, lease);
  assert.deepEqual(await verifyLease(token, publicKey, lease.aud, lease.key, now, now), lease);
  assert.equal(device.privateKey.extractable, false);
  const signature = await sign(device.privateKey, "test-challenge");
  assert.equal(await verify(device.publicKey, "test-challenge", signature), true);
  assert.equal(await verify(device.publicKey, "another-challenge", signature), false);
  assert.equal(await verify(other.publicKey, "test-challenge", signature), false);
  await assert.rejects(verifyLease(token, publicKey, "https://other.example", lease.key, now, now), /incompatible/);
  await assert.rejects(verifyLease(token, publicKey, lease.aud, await fingerprint(other.publicKey), now, now), /incompatible/);
  await assert.rejects(verifyLease(token, publicKey, lease.aud, lease.key, lease.exp, now), /venció/);
  await assert.rejects(verifyLease(token, publicKey, lease.aud, lease.key, now, now + clockTolerance + 1), /retrocedió/);
  const modified = (token.startsWith("A") ? "B" : "A") + token.slice(1);
  await assert.rejects(verifyLease(modified, publicKey, lease.aud, lease.key, now, now), /Firma/);
});
