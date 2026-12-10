// GSTIN → business-details proxy. Calls the Appyflow GST verification API
// server-side, so the API key (APPYFLOW_KEY) never reaches the browser. Returns
// a small normalised shape: legal/trade name, a one-line address, status, and
// the state code (derived from the GSTIN itself — always reliable).
//
// Set up: create a free Appyflow account (appyflow.in/verify-gst), copy the
// key_secret, and put it in the environment as APPYFLOW_KEY. Until then this
// route returns { code: "not_configured" } and the UI shows a gentle hint — the
// form keeps working entirely by hand.
//
// Auth-gated like every other route, so the free lookup quota can't be burned
// by anonymous callers.

import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { isValidGstin, normalizeGstin, gstinStateCode } from "@/lib/customer";

// The subset of Appyflow's taxpayerInfo we read. Everything is optional because
// the provider notes available fields vary with source-system data.
interface AppyflowAddr {
  bno?: string; // building / door no.
  flno?: string; // floor no.
  bnm?: string; // building name
  st?: string; // street
  loc?: string; // locality / sub-locality
  city?: string;
  dst?: string; // district
  stcd?: string; // state name
  pncd?: string; // pincode
  landMark?: string;
}
interface AppyflowResponse {
  error?: boolean;
  message?: string;
  gstin?: string;
  taxpayerInfo?: {
    lgnm?: string;
    tradeNam?: string;
    sts?: string;
    pradr?: { adr?: string; addr?: AppyflowAddr };
  } | null;
}

// Build a single readable address line from the structured fields, in postal
// order, dropping the blanks.
function composeAddress(addr?: AppyflowAddr): string {
  if (!addr) return "";
  return [
    addr.bno,
    addr.flno,
    addr.bnm,
    addr.st,
    addr.loc,
    addr.landMark,
    addr.city,
    addr.dst,
    addr.stcd,
    addr.pncd,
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

  const key = process.env.APPYFLOW_KEY;
  if (!key) {
    return NextResponse.json(
      {
        code: "not_configured",
        error: "GST lookup isn't set up yet. Add an Appyflow key (APPYFLOW_KEY) to enable it.",
      },
      { status: 503 },
    );
  }

  try {
    const url = `https://appyflow.in/api/verifyGST?gstNo=${gstin}&key_secret=${encodeURIComponent(key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    const data = (await res.json().catch(() => ({}))) as AppyflowResponse;

    // Appyflow reports a bad GSTIN / provider error as { error: true, message }.
    if (data.error || !data.taxpayerInfo) {
      const message = data.message || "No details found for that GSTIN.";
      // "no records"-style messages are a not-found, not a server fault.
      const notFound = /not\s*found|no\s*record|invalid/i.test(message);
      return NextResponse.json(
        { code: notFound ? "not_found" : "error", error: message },
        { status: notFound ? 404 : 502 },
      );
    }

    const info = data.taxpayerInfo;
    return NextResponse.json({
      gstin,
      legalName: info.lgnm ?? "",
      tradeName: info.tradeNam ?? "",
      address: info.pradr?.adr?.trim() || composeAddress(info.pradr?.addr),
      stateCode: gstinStateCode(gstin),
      status: info.sts ?? "",
    });
  } catch (err) {
    const msg = (err as Error).name === "TimeoutError" ? "GST lookup timed out" : "GST lookup failed";
    return NextResponse.json({ code: "error", error: msg }, { status: 502 });
  }
}
