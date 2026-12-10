// PIN-code → location proxy. Calls India Post's free, keyless public directory
// (api.postalpincode.in) on the server so the browser never cross-origins to it,
// and returns a small normalised shape. Auth-gated like every other route so it
// can't be used as an open proxy. No API key, no cost.

import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { STATES } from "@/lib/states";

interface PostOffice {
  Name: string;
  District: string;
  State: string;
}
interface PincodeApiEntry {
  Status: string;
  PostOffice: PostOffice[] | null;
}

// India Post gives the state as a name; our data model keys off the GST state
// code, so map the name back to its code (case-insensitive, "" if unknown).
function stateCodeFromName(name: string): string {
  const n = name.trim().toLowerCase();
  return STATES.find((s) => s.name.toLowerCase() === n)?.code ?? "";
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { code } = await params;
  const pin = code.replace(/\D/g, "");
  if (pin.length !== 6) {
    return NextResponse.json({ error: "Invalid PIN code" }, { status: 400 });
  }

  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, {
      // Keep the lookup snappy; a slow directory shouldn't hang the form.
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: "Lookup service error" }, { status: 502 });
    }
    const json = (await res.json()) as PincodeApiEntry[];
    const entry = Array.isArray(json) ? json[0] : undefined;
    const offices = entry?.PostOffice ?? [];
    if (entry?.Status !== "Success" || offices.length === 0) {
      return NextResponse.json({ error: "PIN code not found" }, { status: 404 });
    }
    const first = offices[0];
    return NextResponse.json({
      pincode: pin,
      state: first.State,
      stateCode: stateCodeFromName(first.State),
      district: first.District,
      // A few locality names for a "which area?" hint, de-duplicated.
      areas: Array.from(new Set(offices.map((o) => o.Name))).slice(0, 8),
    });
  } catch (err) {
    const msg = (err as Error).name === "TimeoutError" ? "Lookup timed out" : "Lookup failed";
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
