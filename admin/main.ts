import { auth, call, date, element, find, money, run, states, unconfigured, type Overview, type Payment, type Plan } from "../commercial/client";

const status = find("#status");
const workspace = find("#workspace");
const records = find("#records");
const view = find<HTMLSelectElement>("#view");
const previous = find<HTMLButtonElement>("#previous");
const next = find<HTMLButtonElement>("#next");
const planForm = find<HTMLFormElement>("#plan");
const qikForm = find<HTMLFormElement>("#qik");
const pageSize = 50;
let offset = 0;
let revision = 0;

type Row = Partial<Plan & Omit<Payment, "state">> & {
  id: string; state?: string; email?: string; has_proof?: boolean; label?: string;
  email_confirmed_at?: string | null; ends_at?: string | null; revoked_at?: string | null;
  seen_at?: string; happened_at?: string; operation?: string; total_minor?: number; payments?: number;
};

function addButton(parent: HTMLElement, label: string, work: () => Promise<void>) {
  const node = element("button", label);
  node.type = "button";
  node.className = "secondary";
  node.addEventListener("click", run(node, status, work));
  parent.append(node);
}

function operation(parent: HTMLElement, row: Row, action: string, label: string, prompt: string) {
  addButton(parent, label, async () => {
    if (!window.confirm(prompt)) return;
    await call(action, { id: row.id });
    await list();
    status.textContent = "Operación registrada.";
  });
}

async function proof(id: string) {
  const { mime, contents } = await call<{ mime: string; contents: string }>("admin_proof", { id });
  const extensions: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const extension = extensions[mime];
  if (!extension) throw new Error("Formato de comprobante inválido.");
  const bytes = Uint8Array.from(atob(contents), (byte) => byte.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const anchor = element("a");
  anchor.href = url;
  anchor.download = `comprobante-${id}.${extension}`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function input(form: HTMLFormElement, name: string): HTMLInputElement {
  return form.elements.namedItem(name) as HTMLInputElement;
}

function editPlan(plan: Plan) {
  for (const name of ["id", "name", "kind", "currency", "duration_days", "device_limit", "offline_hours"] as const) {
    input(planForm, name).value = String(plan[name] ?? "");
  }
  input(planForm, "price").value = (plan.price_minor / 100).toFixed(2);
  input(planForm, "enabled").checked = plan.enabled;
  updateDuration();
  find("#plan-heading").textContent = "Editar plan";
  input(planForm, "name").focus();
}

function renderRow(row: Row, selected: string) {
  const card = element("article");
  card.className = "card";
  const actions = element("div");
  actions.className = "actions";
  const title = (label: string) => card.append(element("h3", label));
  const detail = (value: string) => card.append(element("p", value));
  const state = states[row.state ?? ""] ?? "";
  switch (selected) {
    case "payments":
      if (!row.terms) break;
      title(row.email ?? row.id);
      detail(`${row.terms.name} · ${money(row.terms.price_minor, row.terms.currency)} · ${state}`);
      detail(`Referencia: ${row.reference ?? "Sin registrar"} · ${date(row.created_at ?? null)}`);
      if (row.has_proof) addButton(actions, "Descargar comprobante", () => proof(row.id));
      if (row.state === "pending" && row.has_proof) {
        operation(actions, row, "admin_confirm", "Confirmar pago", "¿Verificaste el abono en la cuenta Qik y coincide con este pago?");
        operation(actions, row, "admin_reject", "Rechazar", "¿Rechazar este comprobante?");
      }
      if (row.state === "confirmed") operation(actions, row, "admin_activate", "Activar o renovar", "¿Aplicar este pago a la licencia?");
      break;
    case "licenses":
      title(row.email ?? row.id);
      detail(`${state} · ${date(row.ends_at ?? null)} · ${row.device_limit} dispositivos · ${row.offline_hours} horas sin conexión`);
      if (row.state === "active") operation(actions, row, "admin_suspend", "Suspender", "¿Suspender esta licencia?");
      if (row.state === "suspended") operation(actions, row, "admin_resume", "Reanudar", "¿Reanudar esta licencia?");
      if (row.state !== "revoked") operation(actions, row, "admin_revoke", "Revocar", "¿Revocar esta licencia?");
      break;
    case "devices":
      title(row.label ?? row.id);
      detail(`${row.email} · ${row.revoked_at ? "Revocado" : "Autorizado"} · Último acceso: ${date(row.seen_at ?? null)}`);
      if (row.revoked_at) operation(actions, row, "admin_restore_device", "Restaurar", "¿Restaurar este dispositivo?");
      else operation(actions, row, "admin_revoke_device", "Revocar", "¿Revocar este dispositivo?");
      break;
    case "plans":
      title(row.name ?? row.id);
      detail(`${money(row.price_minor!, row.currency!)} · ${states[row.kind!]} · ${row.enabled ? "Habilitado" : "Deshabilitado"}`);
      addButton(actions, "Editar plan", async () => editPlan(row as Plan));
      break;
    case "users":
      title(row.email ?? row.id);
      detail(`${row.email_confirmed_at ? "Correo confirmado" : "Por confirmar"} · Registro: ${date(row.created_at ?? null)}`);
      if (row.email_confirmed_at) addButton(actions, "Emitir licencia", () => issueLicense(row));
      break;
    case "income":
      title(money(row.total_minor!, row.currency!));
      detail(`${row.payments} pagos confirmados`);
      break;
    case "audit":
      title(row.email ?? row.id);
      detail(`${row.operation} · ${date(row.happened_at ?? null)}`);
      break;
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

async function issueLicense(user: Row) {
  const { rows } = await call<{ rows: Plan[] }>("admin_list", { view: "plans", offset: 0 });
  if (!rows.length) throw new Error("Crea un plan antes de emitir una licencia.");
  const dialog = element("dialog");
  const form = element("form");
  const label = element("label", `Plan para ${user.email ?? user.id}`);
  const select = element("select");
  for (const plan of rows) {
    const option = element("option", plan.name);
    option.value = plan.id;
    select.append(option);
  }
  label.append(select);
  const confirm = element("button", "Emitir");
  const cancel = element("button", "Cancelar");
  cancel.type = "button";
  cancel.addEventListener("click", () => dialog.close());
  const feedback = element("p");
  feedback.setAttribute("role", "status");
  const submit = run(confirm, feedback, async () => {
    await call("admin_issue", { id: user.id, plan_id: select.value });
    dialog.close();
    status.textContent = "Licencia emitida.";
  });
  form.addEventListener("submit", (event) => { event.preventDefault(); void submit(); });
  form.append(label, feedback, confirm, cancel);
  dialog.append(form);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

async function list() {
  const selected = view.value;
  const requestedOffset = offset;
  const version = ++revision;
  const { rows } = await call<{ rows: Row[] }>("admin_list", { view: selected, offset: requestedOffset });
  if (version !== revision) return;
  records.replaceChildren(...rows.slice(0, pageSize).map((row) => renderRow(row, selected)));
  if (!rows.length) records.append(element("p", "No hay registros."));
  previous.hidden = requestedOffset === 0;
  next.hidden = rows.length <= pageSize;
}

function bind(form: HTMLFormElement, work: (values: Record<string, FormDataEntryValue>) => Promise<void>) {
  const submit = form.querySelector("button")!;
  const save = run(submit, status, () => work(Object.fromEntries(new FormData(form))));
  form.addEventListener("submit", (event) => { event.preventDefault(); void save(); });
}

function updateDuration() {
  const duration = input(planForm, "duration_days");
  const kind = input(planForm, "kind").value;
  duration.disabled = kind === "permanent";
  duration.required = kind === "subscription";
  if (duration.disabled) duration.value = "";
}
function resetPlan() {
  planForm.reset();
  input(planForm, "id").value = "";
  find("#plan-heading").textContent = "Crear plan";
  updateDuration();
}

input(planForm, "kind").addEventListener("change", updateDuration);
find("#reset-plan").addEventListener("click", resetPlan);
resetPlan();
view.addEventListener("change", () => {
  offset = 0;
  void list().catch((error) => { status.textContent = error.message; });
});
previous.addEventListener("click", run(previous, status, async () => { offset = Math.max(0, offset - pageSize); await list(); }));
next.addEventListener("click", run(next, status, async () => { offset += pageSize; await list(); }));
bind(qikForm, async (values) => {
  const entries = Object.entries(values).map(([key, value]) => [key, String(value).trim()]);
  await call("admin_qik", Object.fromEntries(entries));
  status.textContent = "Cuenta Qik guardada.";
});
bind(planForm, async (values) => {
  const { id, price, kind, name, currency, duration_days, device_limit, offline_hours, enabled } = values;
  await call("admin_plan", {
    ...(id ? { id } : {}), name: String(name).trim(), kind, currency,
    price_minor: Math.round(Number(price) * 100),
    duration_days: duration_days ? Number(duration_days) : null,
    device_limit: Number(device_limit), offline_hours: Number(offline_hours), enabled: enabled === "on",
  });
  resetPlan();
  await list();
  status.textContent = "Plan guardado.";
});

async function boot() {
  if (!auth) throw new Error(unconfigured);
  const overview = await call<Overview>("overview");
  if (!overview.admin) throw new Error("Tu cuenta no tiene acceso a la administración.");
  if (overview.qik) {
    for (const [name, value] of Object.entries(overview.qik)) {
      const field = qikForm.elements.namedItem(name) as HTMLInputElement | null;
      if (field) field.value = String(value ?? "");
    }
  }
  auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") { workspace.hidden = true; location.replace("../account/"); }
  });
  await list();
  workspace.hidden = false;
  status.textContent = "";
}
void boot().catch((error) => { status.textContent = error.message; });
