// A small, curated set of HSN (goods) and SAC (service) codes commonly used by a
// fire-safety business, offered as type-ahead suggestions on the HSN/SAC field.
// Fully offline and free — no API, no key — and it never changes the GST rate on
// its own: the user always sets/confirms the % themselves.
//
// IMPORTANT: these codes are a convenience starting point, NOT tax advice. A
// single HSN can carry different GST rates by condition, and rates change (e.g.
// the Sept-2025 "GST 2.0" revision). Confirm the exact code AND rate for each of
// your items against the CBIC rate finder (cbic-gst.gov.in) before relying on it.
// To add/adjust entries for this business, just edit the list below.

export interface HsnSuggestion {
  code: string;
  description: string;
  kind: "goods" | "service";
}

export const HSN_SUGGESTIONS: HsnSuggestion[] = [
  // ---- Goods (HSN) ----
  { code: "8424", description: "Fire extinguishers; mechanical appliances for projecting/spraying", kind: "goods" },
  { code: "84241000", description: "Fire extinguishers, charged or not", kind: "goods" },
  { code: "3813", description: "Preparations & charges for fire-extinguishers; extinguishing grenades", kind: "goods" },
  { code: "8531", description: "Electric sound/visual signalling apparatus (alarms, sirens, bells)", kind: "goods" },
  { code: "85311010", description: "Fire alarm / burglar alarm", kind: "goods" },
  { code: "8413", description: "Pumps for liquids (fire pump, jockey pump, booster pump)", kind: "goods" },
  { code: "8414", description: "Air/vacuum pumps, compressors, fans & blowers (smoke extraction)", kind: "goods" },
  { code: "5909", description: "Textile hosepiping (fire hose) & similar textile tubing", kind: "goods" },
  { code: "3917", description: "Tubes, pipes & hoses of plastics (and fittings)", kind: "goods" },
  { code: "7306", description: "Other tubes & pipes of iron or steel (hydrant piping)", kind: "goods" },
  { code: "7307", description: "Tube/pipe fittings of iron or steel", kind: "goods" },
  { code: "8481", description: "Taps, cocks, valves (landing valve, hydrant valve, control valve)", kind: "goods" },
  { code: "9405", description: "Luminaires & lighting fittings (emergency / exit lights)", kind: "goods" },
  { code: "3926", description: "Other articles of plastics (signage, housings)", kind: "goods" },
  { code: "8536", description: "Electrical switches, panels & apparatus (≤1000 V) for control", kind: "goods" },
  { code: "9026", description: "Instruments for measuring/checking flow, level, pressure", kind: "goods" },
  // ---- Services (SAC) ----
  { code: "995468", description: "Other installation services (fire-fighting system install)", kind: "service" },
  { code: "995461", description: "Electrical installation services (wiring, alarm cabling)", kind: "service" },
  { code: "998719", description: "Maintenance & repair of other machinery/equipment (AMC)", kind: "service" },
  { code: "998346", description: "Technical testing & analysis services (inspection, hydro-testing)", kind: "service" },
  { code: "995439", description: "Installation/erection of other construction works", kind: "service" },
];

// Rank suggestions for a query against either the code or the description. An
// empty query returns the whole list (so the native datalist shows everything
// before the user types). Code matches rank above description matches.
export function searchHsnSuggestions(query: string, limit = 12): HsnSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return HSN_SUGGESTIONS.slice(0, limit);
  const scored: { h: HsnSuggestion; score: number }[] = [];
  for (const h of HSN_SUGGESTIONS) {
    const code = h.code.toLowerCase();
    const desc = h.description.toLowerCase();
    let score = -1;
    if (code.startsWith(q)) score = 0;
    else if (code.includes(q)) score = 1;
    else if (desc.includes(q)) score = 2;
    if (score >= 0) scored.push({ h, score });
  }
  scored.sort((a, b) => a.score - b.score || a.h.code.localeCompare(b.h.code));
  return scored.slice(0, limit).map((s) => s.h);
}
