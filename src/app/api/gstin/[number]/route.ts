// GSTIN → business-details proxy. Calls the gstinapi.in GST verification API
// server-side, so the API key (GSTINAPI_KEY) never reaches the browser. Returns
// a small normalised shape: legal/trade name, a one-line address, status, and
// the state code (derived from the GSTIN itself — always reliable).
//
// Set up: create a free gstinapi.in account (gstinapi.in/register — 75 free
// credits, no card), copy the key from /api-keys, and put it in the environment
// as GSTINAPI_KEY. Until then this route returns { code: "not_configured" } and
// the UI shows a gentle hint — the form keeps working entirely by hand.
//
// Auth-gated like every other route, so the free lookup quota can't be burned
// by anonymous callers.

import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { isValidGstin, normalizeGstin, gstinStateCode } from "@/lib/customer";

// The subset of gstinapi.in's structured address we read. Every part is
// optional and may be null — the provider always returns the keys but fills
// them from source-system data.
interface GstinApiAddr {
  building_number?: string | null;
  building_name?: string | null;
  floor?: string | null;
  street?: string | null;
  locality?: string | null;
  landmark?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pincode?: string | null;
}
interface GstinApiResponse {
  success?: boolean;
  error?: string;
  data?: {
    legal_name?: string | null;
    trade_name?: string | null;
    status?: string | null;
    address?: string | null;
    address_details?: GstinApiAddr | null;
  } | null;
}

// Build a single readable address line from the structured fields, in postal
// order, dropping the blanks. Only used as a fallback when the flat `address`
// string is empty.
function composeAddress(addr?: GstinApiAddr | null): string {
  if (!addr) return "";
  return [
    addr.building_number,
    addr.floor,
    addr.building_name,
    addr.street,
    addr.locality,
    addr.landmark,
    addr.city,
    addr.district,
    addr.state,
    addr.pincode,
  ]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ number: string }> },
) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { number } = await params;
  const gstin = normalizeGstin(number);
  if (!isValidGstin(gstin)) {
    return NextResponse.json(
      { code: "invalid", error: "That is not a valid GSTIN (check digit failed)." },
      { status: 400 },
    );
  }

  const key = process.env.GSTINAPI_KEY;
  if (!key) {
    return NextResponse.json(
      {
        code: "not_configured",
        error: "GST lookup isn't set up yet. Add a gstinapi.in key (GSTINAPI_KEY) to enable it.",
      },
      { status: 503 },
    );
  }

  try {
    const url = `https://www.gstinapi.in/v1/gstin/${encodeURIComponent(gstin)}`;
    const res = await fetch(url, {
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(12000),
    });
    const data = (await res.json().catch(() => ({}))) as GstinApiResponse;

    // gstinapi.in reports every failure as { success: false, error } with a
    // matching HTTP status: 400 malformed, 404 not registered, 502 provider
    // down, plus 401/402/403/429 for key/credit/rate problems.
    if (!res.ok || data.success === false || !data.data) {
      const message = data.error || "No details found for that GSTIN.";
      const notFound = res.status === 404 || /not\s*found|no\s*record|not\s*registered/i.test(message);
      return NextResponse.json(
        { code: notFound ? "not_found" : "error", error: message },
        { status: notFound ? 404 : 502 },
      );
    }

    const info = data.data;
    return NextResponse.json({
      gstin,
      legalName: info.legal_name ?? "",
      tradeName: info.trade_name ?? "",
      address: info.address?.trim() || composeAddress(info.address_details),
      stateCode: gstinStateCode(gstin),
      status: info.status ?? "",
    });
  } catch (err) {
    const msg = (err as Error).name === "TimeoutError" ? "GST lookup timed out" : "GST lookup failed";
    return NextResponse.json({ code: "error", error: msg }, { status: 502 });
  }
}
