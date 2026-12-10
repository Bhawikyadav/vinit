// Client helper for GSTIN → business-details lookup. Talks to our own
// /api/gstin proxy, which holds the provider API key server-side (it never
// ships to the browser) and normalises the provider's response. Fully
// fail-soft: the form always works by hand even when the lookup is unset or down.

export interface GstinDetails {
  gstin: string;
  legalName: string; // lgnm — the registered legal name
  tradeName: string; // tradeNam — trading name, if any
  address: string; // principal place of business, one line
  stateCode: string; // GST state code derived from the GSTIN ("08" …)
  status: string; // "Active" / "Cancelled" / …
}

// A discriminated result so callers can tell "not set up yet" (show a hint to
// add the key) apart from "that GSTIN wasn't found" (show a soft warning).
export type GstinLookupResult =
  | { ok: true; data: GstinDetails }
  | { ok: false; code: "not_configured" | "not_found" | "invalid" | "error"; message: string };

export async function fetchGstinDetails(gstin: string): Promise<GstinLookupResult> {
  const g = gstin.replace(/\s+/g, "").toUpperCase();
  try {
    const res = await fetch(`/api/gstin/${encodeURIComponent(g)}`);
    const body = (await res.json().catch(() => ({}))) as Partial<GstinDetails> & {
      error?: string;
      code?: string;
    };
    if (res.ok && body.legalName !== undefined) {
      return { ok: true, data: body as GstinDetails };
    }
    const code =
      body.code === "not_configured" ||
      body.code === "not_found" ||
      body.code === "invalid"
        ? body.code
        : "error";
    return { ok: false, code, message: body.error || "Lookup failed" };
  } catch (e) {
    return { ok: false, code: "error", message: (e as Error).message };
  }
}
