// Remembered e-way bill defaults — the parts that are about YOUR business and
// barely change (dispatch place/PIN, usual transporter, default transport mode),
// so they're pre-filled next time instead of re-typed on every bill. Per-device
// via localStorage (these are convenience defaults, not invoice data); the
// recipient's place/PIN are per-bill and never stored here. SSR-safe: no-ops
// without a window.

import type { EwayAddress, EwayTransport } from "./ewayBill";

const KEY = "eway_defaults_v1";

export interface EwayDefaults {
  from: EwayAddress; // the supplier's usual dispatch place + PIN
  transport: Pick<EwayTransport, "transporterId" | "transporterName" | "transMode" | "vehicleType">;
}

export function loadEwayDefaults(): Partial<EwayDefaults> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Partial<EwayDefaults>) : {};
  } catch {
    return {};
  }
}

export function saveEwayDefaults(d: EwayDefaults): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage full / blocked — defaults are a nicety, never fatal */
  }
}
