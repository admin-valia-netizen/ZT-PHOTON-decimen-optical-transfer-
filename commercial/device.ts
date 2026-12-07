import { fingerprint, makeDeviceKey, readPublicKey, sign, verify, verifyLease, type PublicKey } from "./crypto";

interface DeviceKey { privateKey: CryptoKey; publicKey: PublicKey }
interface SavedLease { token: string; lastSeen: number }

function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, set: (result: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("zt-photon-license", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("device");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("device", mode);
      let result: T;
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error ?? new Error("No se pudo guardar la licencia")); };
      run(tx.objectStore("device"), (value) => { result = value; });
    };
  });
}

function read<T>(name: string): Promise<T | undefined> {
  return transaction("readonly", (store, set) => {
    const request = store.get(name);
    request.onsuccess = () => set(request.result as T | undefined);
  });
}

export async function deviceKey(): Promise<DeviceKey> {
  const existing = await read<DeviceKey>("key");
  if (existing) return existing;
  const generated = await makeDeviceKey();
  return transaction("readwrite", (store, set) => {
    const request = store.get("key");
    request.onsuccess = () => {
      const selected = (request.result as DeviceKey | undefined) ?? generated;
      if (!request.result) store.add(selected, "key");
      set(selected);
    };
  });
}

export async function saveLease(token: string) {
  const device = await deviceKey();
  const lease = await verifyLease(token, pinnedKey(), location.origin, await fingerprint(device.publicKey), Date.now(), 0);
  await transaction<void>("readwrite", (store) => {
    const current = store.get("license");
    current.onsuccess = () => {
      const lastSeen = (current.result as SavedLease | undefined)?.lastSeen ?? 0;
      store.put({ token, lastSeen: Math.max(Date.now(), lease.iat, lastSeen) }, "license");
    };
  });
  return lease;
}

export function forgetLease() {
  return transaction<void>("readwrite", (store) => { store.delete("license"); });
}

function pinnedKey(): PublicKey {
  const encoded = import.meta.env.VITE_PHOTON_LICENSE_PUBLIC_JWK;
  if (!encoded) throw new Error("Falta configurar la clave pública de licencias.");
  return readPublicKey(JSON.parse(encoded));
}

export async function localLease(now = Date.now()) {
  const [device, saved] = await Promise.all([read<DeviceKey>("key"), read<SavedLease>("license")]);
  if (!saved || !device) throw new Error("Activa este dispositivo desde tu cuenta.");
  const lease = await verifyLease(saved.token, pinnedKey(), location.origin, await fingerprint(device.publicKey), now, saved.lastSeen);
  const nonce = "ZT-PHOTON-LOCAL/1:" + crypto.randomUUID();
  if (device.privateKey.extractable || !await verify(device.publicKey, nonce, await sign(device.privateKey, nonce))) {
    throw new Error("No se encontró la clave de este dispositivo.");
  }
  const retained = await transaction<boolean>("readwrite", (store, set) => {
    const current = store.get("license");
    current.onsuccess = () => {
      const record = current.result as SavedLease | undefined;
      if (record?.token !== saved.token) { set(false); return; }
      store.put({ token: saved.token, lastSeen: Math.max(record.lastSeen, now, lease.iat) }, "license");
      set(true);
    };
  });
  if (!retained) throw new Error("La autorización cambió. Abre de nuevo tu cuenta.");
  return lease;
}
