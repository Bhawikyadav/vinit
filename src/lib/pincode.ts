// Client helper for PIN-code → location lookup. Talks to our own /api/pincode
// proxy (which calls India Post's public directory server-side), so the browser
// never hits a third-party domain directly and the response is already
// normalised. Entirely best-effort: any failure resolves to null and the form
// stays fully usable by hand.

export interface PincodeResult {
  pincode: string;
  stateCode: string; // GST state code, e.g. "08" ("" if not resolvable)
  state: string; // state name, e.g. "Rajasthan"
  district: string; // e.g. "Jaipur"
  areas: string[]; // nearby post-office / locality names, for a hint
}

// Looks up a 6-digit Indian PIN code. Returns null for a malformed PIN, a
// not-found PIN, or any network/parse error — callers treat null as "no match".
export async function lookupPincode(pin: string): Promise<PincodeResult | null> {
  const code = pin.replace(/\D/g, "");
  if (code.length !== 6) return null;
  try {
    const res = await fetch(`/api/pincode/${code}`);
    if (!res.ok) return null;
    const data = (await res.json()) as PincodeResult & { error?: string };
    if (data.error || !data.state) return null;
    return data;
  } catch {
    return null;
  }
}
