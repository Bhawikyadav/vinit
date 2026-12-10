// E-way bill JSON export — pure logic (no I/O, no React).
//
// WHAT THIS IS
// The GST e-way bill (electronic way bill) is required when goods above a value
// threshold are moved. The official NIC portal (ewaybillgst.gov.in) lets you
// GENERATE e-way bills for FREE by uploading a JSON file — no paid GSP/API
// account needed. Accounting apps (Tally, Zoho, etc.) target this same format.
// This module turns one of our invoices into that upload JSON.
//
// Flow for the user:
//   invoice  ──(this module)──►  <invoiceNo>-eway.json
//   then on the portal:  Login → e-Waybill → Generate Bulk → upload the file.
//   The portal validates each row for free and returns the 12-digit EWB number.
//
// ───────────────────────────────────────────────────────────────────────────
// SCHEMA CAVEAT (read before trusting the output blindly)
// NIC does not publish the bulk-upload JSON schema on an openly fetchable page;
// it ships as a template behind the portal's Tools menu and bumps a `version`
// string over time. The field names below are the best-attested NIC bulk format
// (the `{version, billLists:[…]}` wrapper, dd/mm/yyyy dates, numeric pincodes /
// HSN / state codes). TWO things to confirm with ONE free test upload:
//   1. EWAY_JSON_VERSION still matches the portal's current template version.
//   2. The one field with a documented variant: we emit `transactionType`; some
//      NIC samples call it `transType`. If the portal rejects it, change it in
//      ONE place (see `buildEwayBill`) — everything else is standard.
// The portal's bulk validator lists any bad field per row, so a test upload of a
// single bill tells us immediately. See docs/EWAY-BILL-RESEARCH.md.
// ───────────────────────────────────────────────────────────────────────────

import { round2 } from "../gst";
import { normalizeGstin } from "../customer";
import type { Bill, BillTotals, CompanyProfile } from "../types";

// The format version the portal uses to interpret the file. Confirm against the
// current portal template (Tools → Bulk Generation) — NIC bumps this over time.
export const EWAY_JSON_VERSION = "1.0.1118";

// Transport details — these do NOT live on the invoice (they're movement-time
// facts), so the e-way bill modal collects them. All optional for a "Part-A
// only" e-way bill: you can generate without a vehicle and add Part-B later on
// the portal. transMode: 1 Road · 2 Rail · 3 Air · 4 Ship. vehicleType: R
// Regular · O Over-Dimensional Cargo.
export interface EwayTransport {
  transporterId: string; // transporter's GSTIN/TRANSIN, or ""
  transporterName: string;
  transDocNo: string; // LR / RR / airway-bill no., or ""
  transDocDate: string; // dd/mm/yyyy, or ""
  transMode: "" | "1" | "2" | "3" | "4";
  transDistance: string; // approx km; "0" lets the portal auto-calc from PINs
  vehicleNo: string; // e.g. RJ14AB1234, or ""
  vehicleType: "R" | "O";
}

// Address facts the invoice doesn't store structurally (we keep addresses as
// free text). Pre-filled by extraction where possible, then the user confirms
// them in the modal. Kept as strings in the form; coerced to numbers on build.
export interface EwayAddress {
  place: string; // city / town — required by the portal
  pincode: string; // 6 digits — required by the portal
}

export function defaultTransport(): EwayTransport {
  return {
    transporterId: "",
    transporterName: "",
    transDocNo: "",
    transDocDate: "",
    transMode: "1", // Road is by far the common case
    transDistance: "0", // 0 ⇒ portal auto-calculates distance from the PIN codes
    vehicleNo: "",
    vehicleType: "R",
  };
}

// ---- small field helpers ----

// First 6-digit run in a free-text address (our PIN auto-fill writes
// "<district>, <state> - <pincode>", and GST-registered addresses end in a PIN),
// so this recovers the PIN from most addresses. "" when none is present.
export function extractPincode(text: string): string {
  const m = (text || "").match(/\b(\d{6})\b/);
  return m ? m[1] : "";
}

// yyyy-mm-dd (how we store dates) → dd/mm/yyyy (what the portal wants).
export function toNicDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return "";
  return `${d}/${m}/${y}`;
}

// Our free-text unit → the portal's fixed Unit Quantity Code (UQC). Anything we
// can't map (Hour, Service, …) becomes OTH (Others), which the portal accepts.
const UQC: Record<string, string> = {
  nos: "NOS",
  pcs: "PCS",
  pc: "PCS",
  set: "SET",
  kg: "KGS",
  kgs: "KGS",
  mtr: "MTR",
  mtrs: "MTR",
  m: "MTR",
  ltr: "LTR",
  l: "LTR",
  box: "BOX",
  bag: "BAG",
  bdl: "BDL",
  roll: "ROL",
  sqm: "SQM",
  sqf: "SQF",
  ton: "TON",
  doz: "DOZ",
};
export function unitToUqc(unit: string): string {
  return UQC[(unit || "").trim().toLowerCase()] ?? "OTH";
}

// HSN/SAC as the numeric the portal expects. Strips non-digits; 0 when absent.
export function hsnToNumber(hsn: string): number {
  const digits = (hsn || "").replace(/\D/g, "");
  return digits ? Number(digits) : 0;
}

// Inputs the builder needs beyond the invoice itself.
export interface EwayInputs {
  bill: Bill;
  totals: BillTotals;
  profile: CompanyProfile;
  transport: EwayTransport;
  from: EwayAddress; // supplier place/PIN (confirmed in the modal)
  to: EwayAddress; // recipient/delivery place/PIN (confirmed in the modal)
}

// One entry in `billLists` — one invoice → one e-way bill. `unknown` return
// because the portal's field set is deliberately loose JSON (see caveat above).
export function buildEwayBill({
  bill,
  totals,
  profile,
  transport,
  from,
  to,
}: EwayInputs): Record<string, unknown> {
  const intra = totals.intraState;

  // Billed party vs the actual delivery address. When Ship-to differs from
  // Bill-to this is a "Bill To – Ship To" movement (transactionType 2): the
  // toGstin/toTrdName stay the billed party, but the delivery address + actual
  // state come from Ship-to. Same party ⇒ Regular (1).
  const delivery = bill.shipSameAsBill ? bill.billTo : bill.shipTo;
  const transactionType = bill.shipSameAsBill ? 1 : 2;

  const toGstin = bill.billTo.gstin ? normalizeGstin(bill.billTo.gstin) : "URP";
  const posStateCode = bill.placeOfSupplyCode || bill.billTo.stateCode;

  // Extra charges + round-off sit outside the taxable base (see gst.ts). The
  // e-way bill carries them as `otherValue` so totInvValue reconciles:
  //   totInvValue = totalValue(taxable) + CGST + SGST + IGST + cess + otherValue
  const otherValue = round2(totals.extraTotal + totals.roundOff);

  const itemList = bill.items.map((it, i) => {
    const taxable = round2(totals.rows[i]?.taxable ?? 0);
    const rate = Number(it.gstRate) || 0;
    const half = round2(rate / 2);
    const name = (it.description || "").trim() || `Item ${i + 1}`;
    return {
      itemNo: i + 1,
      productName: name.slice(0, 100),
      productDesc: name.slice(0, 100),
      hsnCode: hsnToNumber(it.hsnSac),
      quantity: Number(it.qty) || 0,
      qtyUnit: unitToUqc(it.unit),
      taxableAmount: taxable,
      cgstRate: intra ? half : 0,
      sgstRate: intra ? half : 0,
      igstRate: intra ? 0 : rate,
      cessRate: 0,
      cessNonadvol: 0,
    };
  });

  return {
    userGstin: normalizeGstin(profile.gstin),
    supplyType: "O", // Outward (we are the supplier shipping out)
    subSupplyType: 1, // 1 = Supply
    docType: "INV", // tax invoice
    docNo: bill.invoiceNo,
    docDate: toNicDate(bill.invoiceDate),

    // ---- From (supplier = us) ----
    fromGstin: normalizeGstin(profile.gstin),
    fromTrdName: profile.name,
    fromAddr1: (profile.regOffice || "").slice(0, 120),
    fromAddr2: (profile.branchOffice || "").slice(0, 120),
    fromPlace: from.place,
    fromPincode: Number(from.pincode) || 0,
    fromStateCode: Number(profile.stateCode) || 0,
    actFromStateCode: Number(profile.stateCode) || 0,

    // ---- To (billed party; delivery address when Ship-to differs) ----
    toGstin,
    toTrdName: bill.billTo.name,
    toAddr1: (delivery.address || "").slice(0, 120),
    toAddr2: (delivery.addressLine2 || "").slice(0, 120),
    toPlace: to.place,
    toPincode: Number(to.pincode) || 0,
    toStateCode: Number(posStateCode) || 0,
    actToStateCode: Number(delivery.stateCode || posStateCode) || 0,

    // If the portal rejects `transactionType`, rename this ONE key to `transType`
    // (see the SCHEMA CAVEAT at the top). Value and meaning are identical.
    transactionType,

    otherValue,
    totalValue: totals.subtotal, // total taxable value
    cgstValue: totals.cgst,
    sgstValue: totals.sgst,
    igstValue: totals.igst,
    cessValue: 0,
    cessNonAdvolValue: 0,
    totInvValue: totals.grandTotal,

    transporterId: transport.transporterId.trim().toUpperCase(),
    transporterName: transport.transporterName.trim(),
    transDocNo: transport.transDocNo.trim(),
    transDocDate: transport.transDocDate.trim(),
    transMode: transport.transMode,
    transDistance: String(transport.transDistance || "0"),
    vehicleNo: transport.vehicleNo.replace(/\s+/g, "").toUpperCase(),
    vehicleType: transport.vehicleType,

    itemList,
  };
}

// The complete upload payload: the versioned wrapper around one or more bills.
export function buildEwayJson(inputs: EwayInputs): {
  version: string;
  billLists: Record<string, unknown>[];
} {
  return { version: EWAY_JSON_VERSION, billLists: [buildEwayBill(inputs)] };
}

// A warning is a problem the portal will likely reject or that needs the user's
// attention; `tone` lets the UI show blockers (error) apart from FYIs (info).
export interface EwayWarning {
  tone: "error" | "info";
  message: string;
}

// Everything that would make a portal upload fail or surprise the user, checked
// up front so they fix it before downloading rather than after a rejected upload.
export function ewayWarnings({ bill, profile, transport, from, to }: EwayInputs): EwayWarning[] {
  const w: EwayWarning[] = [];
  const pin = (p: string) => /^\d{6}$/.test(p);

  if (!normalizeGstin(profile.gstin))
    w.push({ tone: "error", message: "Your company GSTIN is not set (Settings) — it's the e-way bill user." });
  if (!profile.stateCode)
    w.push({ tone: "error", message: "Your company State is not set (Settings)." });

  if (!from.place.trim()) w.push({ tone: "error", message: "Dispatch-from place (city) is required." });
  if (!pin(from.pincode)) w.push({ tone: "error", message: "Dispatch-from PIN code must be 6 digits." });
  if (!to.place.trim()) w.push({ tone: "error", message: "Ship-to place (city) is required." });
  if (!pin(to.pincode)) w.push({ tone: "error", message: "Ship-to PIN code must be 6 digits." });

  bill.items.forEach((it, i) => {
    if (!hsnToNumber(it.hsnSac))
      w.push({ tone: "error", message: `Item ${i + 1} ("${it.description || "untitled"}") has no HSN/SAC code.` });
  });

  if (!bill.billTo.gstin)
    w.push({ tone: "info", message: "Buyer has no GSTIN — exported as “URP” (unregistered). Fine for B2C." });
  if ((transport.transDistance || "0") === "0")
    w.push({ tone: "info", message: "Distance is 0 — the portal will auto-calculate it from the PIN codes." });
  if (!transport.vehicleNo && !transport.transporterId)
    w.push({ tone: "info", message: "No vehicle or transporter — Part-B can be added on the portal before dispatch." });

  return w;
}

// A soft read on whether this invoice likely needs an e-way bill at all. The
// interstate trigger is a uniform ₹50,000; intrastate limits are set per state
// and are higher in many (Rajasthan: ~₹1,00,000 between cities), so for an
// intra-state bill we only hint. Convenience guidance, NOT tax advice — the
// final word is the e-way bill portal / CBIC. See docs/EWAY-BILL-RESEARCH.md.
export function ewayThresholdNote(totals: BillTotals): { likely: boolean; note: string } {
  const v = totals.grandTotal;
  if (!totals.intraState) {
    return v >= 50000
      ? { likely: true, note: `Inter-state ₹${fmt(v)} — above ₹50,000, an e-way bill is normally required.` }
      : { likely: false, note: `Inter-state ₹${fmt(v)} — below the ₹50,000 inter-state limit.` };
  }
  return v >= 50000
    ? { likely: true, note: `Intra-state ₹${fmt(v)} — check your state's limit (Rajasthan is ~₹1,00,000 between cities); confirm on the portal.` }
    : { likely: false, note: `Intra-state ₹${fmt(v)} — likely below your state's limit, but confirm on the portal.` };
}

function fmt(n: number): string {
  return n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}
