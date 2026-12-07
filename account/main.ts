import type { Session } from "@supabase/supabase-js";
import { auth, call, date, element, find, money, run, states, unconfigured, type Overview, type Payment, type Qik } from "../commercial/client";
import { forgetLease, localLease } from "../commercial/device";
import { issueForThisDevice, renewExistingLease } from "../commercial/renew";

const status = find("#account-status");
const access = find("#access");
const signedIn = find("#signed-in");
const content = find("#account-content");
const admin = find<HTMLAnchorElement>("#admin-link");
const logout = find<HTMLButtonElement>("#logout");
const recovery = find("#recovery");
let recovering = false;
let revision = 0;
let currentSession: Session | null = null;

function panel(title: string) {
  const section = element("section");
  section.className = "panel";
  section.append(element("h2", title));
  content.append(section);
  return section;
}

function button(parent: HTMLElement, label: string, work: () => Promise<void>) {
  const node = element("button", label);
  node.type = "button";
  node.addEventListener("click", run(node, status, work));
  parent.append(node);
  return node;
}

function form(selector: string, work: (values: FormData) => Promise<void>) {
  const node = find<HTMLFormElement>(selector);
  const submit = node.querySelector("button")!;
  const send = run(submit, status, () => work(new FormData(node)));
  node.addEventListener("submit", (event) => { event.preventDefault(); void send(); });
}

function field(values: FormData, name: string) { return String(values.get(name) ?? ""); }

async function showLocal() {
  const local = find("#local");
  const details = find("#local-status");
  const tools = find("#tools");
  local.hidden = false;
  try {
    const lease = await localLease();
    details.textContent = `Disponible sin conexión hasta ${date(lease.exp)}.`;
    tools.hidden = false;
  } catch {
    details.textContent = "Este dispositivo requiere una autorización vigente.";
    tools.hidden = true;
  }
}

function showQik(parent: HTMLElement, qik: Qik, payment: Payment) {
  parent.append(element("h3", "Transferencia bancaria a Qik"),
    element("p", `Transfiere ${money(payment.terms.price_minor, payment.terms.currency)} y registra la referencia y el comprobante.`));
  const fields = element("dl");
  for (const [label, value] of [
    ["Banco", "Qik Banco Digital Dominicano"], ["Titular", qik.holder],
    ["Número de cuenta (desde Qik y otros bancos)", qik.account_number],
    ["Tipo de cuenta", qik.account_type], ["Cédula", qik.national_id], ["IBAN", qik.iban],
  ] as const) {
    fields.append(element("dt", label), element("dd", value));
  }
  parent.append(fields);
  if (qik.note) parent.append(element("p", qik.note));
}

function paymentReport(parent: HTMLElement, payment: Payment) {
  const form = element("form");
  const referenceLabel = element("label", "Referencia bancaria");
  const reference = element("input");
  reference.required = true;
  reference.maxLength = 100;
  reference.value = payment.reference ?? "";
  referenceLabel.append(reference);
  const proofLabel = element("label", "Comprobante en PDF, PNG, JPEG o WebP (hasta 2 MB)");
  const proof = element("input");
  proof.type = "file";
  proof.required = true;
  proof.accept = "application/pdf,image/png,image/jpeg,image/webp";
  proofLabel.append(proof);
  const submit = element("button", payment.reference ? "Actualizar comprobante" : "Enviar comprobante");
  form.append(referenceLabel, proofLabel, submit);
  const send = run(submit, status, async () => {
    const file = proof.files?.[0];
    if (!file || file.size > 2 * 1024 * 1024) throw new Error("Selecciona un comprobante de hasta 2 MB.");
    const proofData = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(new Error("No se pudo leer el comprobante."));
      reader.readAsDataURL(file);
    });
    await call("report", { id: payment.id, reference: reference.value.trim(), mime: file.type, proof: proofData });
    await refresh();
    status.textContent = "Comprobante recibido. La confirmación del pago es manual.";
  });
  form.addEventListener("submit", (event) => { event.preventDefault(); void send(); });
  parent.append(form);
}

async function activate(label?: string) {
  await issueForThisDevice(label);
  await showLocal();
  await refresh();
  status.textContent = "Dispositivo autorizado.";
}

function render(data: Overview) {
  content.replaceChildren();
  admin.hidden = !data.admin;
  const license = panel("Mi licencia");
  license.append(element("p", data.license
    ? `${states[data.license.state]} · ${data.license.ends_at ? `Vence el ${date(data.license.ends_at)}` : "Sin vencimiento"} · Hasta ${data.license.device_limit} dispositivos`
    : "Todavía no tienes una licencia activa."));
  if (data.license?.state === "active") {
    const form = element("form");
    const label = element("label", "Nombre de este dispositivo");
    const name = element("input");
    name.maxLength = 100;
    name.required = true;
    label.append(name);
    const submit = element("button", "Autorizar o renovar este dispositivo");
    form.append(label, submit);
    const submitDevice = run(submit, status, () => activate(name.value.trim()));
    form.addEventListener("submit", (event) => { event.preventDefault(); void submitDevice(); });
    license.append(form);
  }
  for (const device of data.devices) {
    const row = element("div");
    row.className = "card";
    row.append(element("h3", device.label), element("p", device.revoked_at ? "Revocado" : `Último acceso: ${date(device.seen_at)}`));
    if (!device.revoked_at) button(row, "Revocar dispositivo", async () => {
      if (!confirm(`¿Revocar «${device.label}»?`)) return;
      const current = await localLease().catch(() => null);
      await call("revoke_device", { id: device.id });
      if (current?.device === device.id) { await forgetLease(); await showLocal(); }
      await refresh();
    });
    license.append(row);
  }

  const open = data.payments.find((payment) => payment.state === "pending" || payment.state === "confirmed");
  if (!open && !["suspended", "revoked"].includes(data.license?.state ?? "") &&
    !(data.license?.state === "active" && data.license.ends_at === null)) {
    const plans = panel("Licencias disponibles");
    if (!data.plans.length || !data.qik_ready) plans.append(element("p", "Actualmente no hay planes disponibles para pago."));
    else for (const item of data.plans) {
      const row = element("article");
      row.className = "card";
      row.append(element("h3", item.name), element("p", `${money(item.price_minor, item.currency)} · ${states[item.kind]}`),
        element("p", `${item.duration_days === null ? "Sin vencimiento" : `${item.duration_days} días`} · ${item.device_limit} dispositivos · ${item.offline_hours} horas por autorización sin conexión`));
      button(row, "Solicitar y ver datos de pago", async () => { await call("request", { id: item.id }); await refresh(); });
      plans.append(row);
    }
  }
  if (data.payments.length) {
    const payments = panel("Pagos");
    for (const payment of data.payments) {
      const row = element("article");
      row.className = "card";
      row.append(element("h3", payment.terms.name),
        element("p", `${states[payment.state]} · ${money(payment.terms.price_minor, payment.terms.currency)} · ${date(payment.created_at)}`));
      if (payment.state === "pending") {
        if (data.qik) showQik(row, data.qik, payment);
        paymentReport(row, payment);
      }
      payments.append(row);
    }
  }
}

async function refresh() {
  const requestRevision = ++revision;
  const data = await call<Overview>("overview");
  if (requestRevision === revision && currentSession) render(data);
}

async function loadPasskeys() {
  const client = auth;
  if (!client) return;
  const { data, error } = await client.passkey.list();
  if (error) return;
  const list = find("#passkeys");
  list.replaceChildren();
  for (const item of data ?? []) {
    const row = element("p", `${item.friendly_name ?? "Clave de acceso"} · ${date(item.created_at)} `);
    button(row, "Eliminar", async () => {
      if (!confirm("¿Eliminar esta clave de acceso?")) return;
      const { error } = await client.passkey.delete({ passkeyId: item.id });
      if (error) throw new Error("No se pudo eliminar la clave de acceso.");
      await loadPasskeys();
    });
    list.append(row);
  }
}

function sessionChanged(session: Session | null) {
  if (currentSession?.user.id === session?.user.id && revision && !recovering) return;
  currentSession = session;
  revision++;
  content.replaceChildren();
  access.hidden = !!session;
  signedIn.hidden = !session || recovering;
  admin.hidden = true;
  logout.hidden = !session;
  recovery.hidden = !recovering;
  if (session && !recovering) {
    find("#email").textContent = session.user.email ?? "";
    void refresh().catch((error) => { status.textContent = error.message; });
    if (navigator.onLine) {
      void localLease().then(renewExistingLease).then(showLocal).catch(() => {});
    }
    if (window.PublicKeyCredential) {
      find("#security").hidden = false;
      void loadPasskeys();
    }
  }
}

void showLocal();
const client = auth;
if (!client) status.textContent = unconfigured;
else {
  client.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") recovering = true;
    window.setTimeout(() => sessionChanged(session), 0);
  });
  const redirect = new URL("./", location.href).href;
  const credentials = (values: FormData) => ({ email: field(values, "email").trim(), password: field(values, "password") });
  form("#signin", async (values) => {
    const { error } = await client.signInWithPassword(credentials(values));
    if (error) throw new Error("No se pudo iniciar sesión. Revisa tus credenciales y confirma tu correo.");
  });
  form("#signup", async (values) => {
    const { error } = await client.signUp({ ...credentials(values), options: { emailRedirectTo: redirect } });
    if (error) throw new Error("No se pudo registrar la cuenta. Revisa los datos o inténtalo más tarde.");
    status.textContent = "Si se puede registrar el correo, recibirás un enlace de confirmación.";
  });
  form("#recover", async (values) => {
    const { error } = await client.resetPasswordForEmail(field(values, "email").trim(), { redirectTo: redirect });
    if (error) throw new Error("No se pudo solicitar el enlace. Inténtalo más tarde.");
    status.textContent = "Si el correo corresponde a una cuenta, recibirás un enlace. Ábrelo en este navegador.";
  });
  form("#password", async (values) => {
    const { error } = await client.updateUser({ password: field(values, "password") });
    if (error) throw new Error("No se pudo actualizar la contraseña.");
    recovering = false;
    currentSession = null;
    sessionChanged((await client.getSession()).data.session);
    status.textContent = "Contraseña actualizada.";
  });
  logout.addEventListener("click", run(logout, status, async () => {
    await forgetLease();
    await showLocal();
    const { error } = await client.signOut({ scope: "local" });
    if (error) throw new Error("Se retiró la autorización local. Conéctate para cerrar la sesión de la cuenta.");
    recovering = false;
    sessionChanged(null);
  }));
  const signInPasskey = find<HTMLButtonElement>("#passkey-login");
  const addPasskey = find<HTMLButtonElement>("#passkey-add");
  signInPasskey.hidden = !window.PublicKeyCredential;
  signInPasskey.addEventListener("click", run(signInPasskey, status, async () => {
    const { error } = await client.signInWithPasskey();
    if (error) throw new Error("No se pudo iniciar sesión con la clave de acceso.");
  }));
  addPasskey.addEventListener("click", run(addPasskey, status, async () => {
    const { error } = await client.registerPasskey();
    if (error) throw new Error("No se pudo registrar la clave de acceso.");
    await loadPasskeys();
    status.textContent = "Clave de acceso registrada.";
  }));
}
