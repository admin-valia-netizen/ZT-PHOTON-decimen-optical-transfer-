import { auth, call, CommercialError } from "./client";
import { deviceKey, forgetLease, saveLease } from "./device";
import { sign, type Lease } from "./crypto";

export async function issueForThisDevice(label?: string) {
  const key = await deviceKey();
  const { challenge } = await call<{ challenge: string }>("challenge", { publicKey: key.publicKey });
  const signature = await sign(key.privateKey, "ZT-PHOTON-DEVICE/1:" + challenge);
  const { lease } = await call<{ lease: string }>("lease", { publicKey: key.publicKey, challenge, signature, label });
  return saveLease(lease);
}

export async function renewExistingLease(lease: Lease) {
  const session = await auth?.getSession();
  if (session?.data.session?.user.id !== lease.sub) return;
  try {
    await issueForThisDevice();
  } catch (error) {
    if (error instanceof CommercialError && ["license", "device"].includes(error.code)) {
      await forgetLease();
    }
  }
}
