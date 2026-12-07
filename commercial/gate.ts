import "./gate.css";
import { localLease } from "./device";

export async function startTool(start: () => Promise<unknown>) {
  const cover = document.createElement("dialog");
  const title = document.createElement("h1");
  title.textContent = "ZT PHOTON";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Comprobando la licencia del dispositivo…";
  const account = document.createElement("a");
  account.className = "action";
  account.href = "../account/";
  account.textContent = "Abrir mi cuenta";
  account.hidden = true;
  cover.append(title, status, account);
  cover.className = "photon-license-gate";
  cover.addEventListener("cancel", (event) => event.preventDefault());
  document.body.append(cover);
  cover.showModal();

  let expiry: number;
  let timer: number;
  try {
    const lease = await localLease();
    expiry = lease.exp;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Abre tu cuenta para activar el dispositivo.";
    account.hidden = false;
    return;
  }

  function check() {
    window.clearTimeout(timer);
    if (!document.hidden) {
      void localLease().then((lease) => {
        expiry = lease.exp;
        timer = window.setTimeout(check, Math.max(0, Math.min(expiry - Date.now(), 60_000)));
      }).catch(() => location.replace(account.href));
    }
  }
  window.addEventListener("online", () => {
    void localLease().then(async (lease) => {
      const { renewExistingLease } = await import("./renew");
      await renewExistingLease(lease);
    }).catch(() => {}).finally(check);
  });
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  timer = window.setTimeout(check, Math.min(expiry - Date.now(), 60_000));
  cover.close();
  cover.remove();
  await start();
}
