import { createClient } from "@supabase/supabase-js";

export type Plan = {
  id: string; name: string; kind: "permanent" | "subscription" | "enterprise";
  price_minor: number; currency: string; duration_days: number | null;
  device_limit: number; offline_hours: number; enabled: boolean;
};
export type Qik = {
  holder: string; account_type: string; account_number: string;
  national_id: string; iban: string; note: string | null;
};
export type Payment = {
  id: string; reference: string | null; state: "pending" | "confirmed" | "rejected" | "applied";
  terms: Plan; created_at: string;
};
export type Overview = {
  admin: boolean; qik_ready: boolean; qik: Qik | null; plans: Plan[]; payments: Payment[];
  license: { state: string; ends_at: string | null; device_limit: number; offline_hours: number } | null;
  devices: { id: string; label: string; revoked_at: string | null; seen_at: string }[];
};

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const auth = url && key ? createClient(url, key, {
  auth: { flowType: "pkce", experimental: { passkey: true } },
}).auth : undefined;

const errors: Record<string, string> = {
  session: "Vuelve a iniciar sesión con un correo verificado.",
  forbidden: "Tu cuenta no tiene autorización para esta operación.",
  license: "No hay una licencia activa para esta operación.",
  device: "El dispositivo no está autorizado.",
  device_limit: "La operación supera el límite de dispositivos.",
  challenge: "La solicitud del dispositivo venció. Inténtalo de nuevo.",
  temporary: "El servicio no está disponible. Inténtalo de nuevo al conectarte.",
  duplicate: "La referencia bancaria ya se confirmó para otro pago.",
  open_payment: "Ya tienes un pago en proceso.",
  license_conflict: "El estado de la licencia impide esta operación.",
  user: "Selecciona una cuenta verificada.",
  plan: "Este plan ya no está disponible.",
  qik: "No están disponibles las instrucciones de pago.",
  pending: "El pago debe estar pendiente y tener un comprobante para su revisión.",
  confirmed: "El pago debe estar confirmado para activar la licencia.",
  proof: "No hay comprobante disponible.",
  too_large: "El comprobante supera 2 MB.",
  busy: "Hay demasiadas solicitudes de dispositivo. Espera unos minutos.",
  invalid: "Revisa los datos e inténtalo de nuevo.",
};
export const unconfigured = "El servicio de cuentas aún no está configurado para este entorno.";

export class CommercialError extends Error {
  constructor(readonly code: string) { super(errors[code] ?? errors.temporary); }
}

export async function call<T>(action: string, values: object = {}): Promise<T> {
  if (!auth) throw new Error(unconfigured);
  const { data: { session } } = await auth.getSession();
  if (!session) throw new CommercialError("session");
  const response = await fetch("/api/commercial", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ ...values, action }),
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new CommercialError(payload.error ?? "temporary");
  return payload as T;
}

export function money(cents: number, currency: string): string {
  return new Intl.NumberFormat("es-DO", { style: "currency", currency,
    minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}
export function date(value: string | number | null): string {
  return value === null ? "Sin vencimiento" : new Date(value).toLocaleString("es-DO");
}
export const states: Record<string, string> = {
  pending: "Pendiente", confirmed: "Confirmado", rejected: "Rechazado", applied: "Aplicado",
  active: "Activa", suspended: "Suspendida", revoked: "Revocada", expired: "Vencida",
  permanent: "Permanente", subscription: "Suscripción", enterprise: "Empresarial",
};

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  return node;
}
export function find<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Falta el elemento ${selector}`);
  return node;
}

export function run(control: HTMLButtonElement, status: HTMLElement, work: () => Promise<void>) {
  return async () => {
    if (control.disabled) return;
    control.disabled = true;
    status.textContent = "";
    try { await work(); }
    catch (error) { status.textContent = error instanceof Error ? error.message : errors.temporary!; }
    finally { control.disabled = false; }
  };
}
