// Core data shapes for a GST bill.

// The document layouts. Each is a genuinely different page architecture
// (see src/lib/templates.ts), not a recolour of one body. "classic" is the
// original VM Enterprises layout, kept intact; the other four are new. The same
// ids are offered for both the invoice and the quotation, but each document is
// picked independently (profile.template vs profile.quoteTemplate).
export type TemplateId = "classic" | "banner" | "minimal" | "sidebar" | "premium";

// Per-document typography override for the company-name heading on the printed
// letterhead. Each field's "unset" value (0 / 0 / false) means "leave the chosen
// template's built-in styling alone", so the default profile changes nothing.
export interface NameStyle {
  fontSize: number; // px on the printed document; 0 = template default
  fontWeight: number; // 400–800; 0 = template default
  italic: boolean; // false = template default (upright)
}

// What to show / hide on a printed INVOICE. Edited from the "Invoice" tab in
// Settings; the brand assets they reference (signature image, bank details) live
// on the common CompanyProfile and are shared with the quotation.
export interface InvoiceDisplay {
  showUnit: boolean; // the Unit column
  showDiscount: boolean; // the Disc column
  showSignature: boolean; // the uploaded signature / stamp image
  showBankDetails: boolean; // the Bank Details block
  showDeclaration: boolean; // the Declaration text
  name: NameStyle; // company-name heading styling on the invoice
}

// What to show / hide on a printed QUOTATION ("Quotation" tab in Settings).
export interface QuoteDisplay {
  showUnit: boolean; // the Unit column
  showDiscount: boolean; // the Disc column (per-line discount, ₹ off before the amount)
  showTotal: boolean; // the grand Total row at the foot of the items table
  showSignature: boolean; // the uploaded signature / stamp image
  showBankDetails: boolean; // print the Bank Details block (off by default)
  // Which office address lines appear in the quotation letterhead. A company may
  // want to print only its Work (branch) office, only its Registered office, or
  // both. Default: both. An office that is blank in the profile never prints,
  // regardless of the toggle.
  showWorkOffice: boolean; // the "Work Office" (branchOffice) line
  showRegOffice: boolean; // the "Reg. Office" (regOffice) line
  name: NameStyle; // company-name heading styling on the quotation
}

export interface CompanyProfile {
  // ---- Common company identity & assets (shared by both documents) ----
  name: string;
  tagline: string;
  proprietor: string;
  gstin: string;
  stateCode: string;
  stateName: string;
  regOffice: string;
  branchOffice: string;
  phone: string;
  email: string;
  bank: { name: string; branch: string; accountNo: string; ifsc: string };
  declaration: string;
  invoicePrefix: string;
  logo: string; // data URL ("data:image/...") or "" if none
  signature: string; // signature/stamp image, data URL or "" if none
  accentColor: string; // brand color, hex (e.g. "#c0392b") — used on both docs
  units: string[]; // selectable units in the item form
  // ---- Per-document template settings ----
  template: TemplateId; // INVOICE layout (grid / banner / minimal / sidebar / premium)
  quoteTemplate: TemplateId; // QUOTATION layout — chosen independently of the invoice
  invoice: InvoiceDisplay; // what the invoice shows / hides
  quote: QuoteDisplay; // what the quotation shows / hides
}

export interface Party {
  name: string;
  address: string;
  addressLine2?: string; // optional second address line, for long addresses
  gstin: string;
  stateCode: string; // GST state code, e.g. "08"
}

// A saved customer in the user's party directory — a superset of Party (the
// billing identity reused on every document) plus an id, an optional contact
// phone, and timestamps. Scoped to the owner in the `customers` collection. The
// Bill To / Ship To name fields autocomplete against it, and saving an invoice
// captures its buyer back into it so the directory builds itself.
export interface Customer {
  id: string;
  name: string;
  address: string;
  gstin: string;
  stateCode: string; // GST state code, e.g. "08"
  phone: string; // optional contact number, "" if none
  createdAt: string;
  updatedAt: string;
}

// A saved product/service in the user's catalog — the reusable fields of a line
// item (name, HSN/SAC, default unit, price, GST rate). The invoice "Description"
// and quotation "Product Name" fields autocomplete against it, and picking one
// fills those fields. Edits made on a document are LOCAL to that document — the
// catalog is only ever changed on the Products page, and (unlike customers)
// invoices never capture products back into it. Owner-scoped in `products`.
export interface Product {
  id: string;
  name: string;
  hsnSac: string; // HSN/SAC code — used on invoices; quotations ignore it
  unit: string; // default unit, e.g. "Nos"
  rate: number; // default price (₹), pre-tax
  gstRate: number; // default GST % — used on invoices; quotations ignore it
  createdAt: string;
  updatedAt: string;
}

export interface LineItem {
  id: string;
  description: string;
  hsnSac: string;
  qty: number;
  unit: string;
  rate: number;
  discount: number; // flat ₹ off this line, applied before GST
  gstRate: number; // percentage, e.g. 18
}

// An editable extra line in the totals box — e.g. "Transport Charges",
// "Packing", "Loading", or a flat deduction (use a negative amount). The label
// is fully renameable so each company can word these however it wants. These
// are added to the Grand Total AFTER tax and NEVER touch the item/GST math:
// Subtotal and the CGST/SGST/IGST split are computed from the line items alone,
// so adding, renaming or removing a charge can't corrupt the tax calculation.
export interface ExtraCharge {
  id: string;
  label: string; // shown in the totals box; blank-label rows are ignored
  amount: number; // ₹; may be negative for a deduction
}

export interface Bill {
  id: string;
  invoiceNo: string;
  invoiceDate: string; // yyyy-mm-dd
  deliveryNote: string;
  placeOfSupplyCode: string; // GST state code; drives intra/inter-state tax
  paymentTerms: string;
  dueDate: string; // yyyy-mm-dd or ""
  billTo: Party;
  shipTo: Party;
  shipSameAsBill: boolean;
  items: LineItem[];
  // Editable extra charge / adjustment rows shown in the totals box (e.g.
  // Transport Charges). Optional so older saved bills stay valid. Added to the
  // Grand Total after tax; they never affect the subtotal or the GST split.
  extraCharges?: ExtraCharge[];
  manualRoundOff: boolean;
  roundOff: number;
  // Snapshot of the template/accent used when this bill was created, so a past
  // bill keeps its look even if the default is later changed. Falls back to the
  // profile default when absent.
  template?: TemplateId;
  accentColor?: string;
  // ---- Private follow-up reminder (NEVER printed on the invoice or PDF) ----
  // A date to chase the customer for the next order — surfaced only to the owner,
  // on the dashboard. All optional so older bills stay valid.
  followUpDate?: string; // yyyy-mm-dd, or "" / absent for none
  followUpNote?: string; // optional private reason ("AMC renewal", "next refill")
  followUpDone?: boolean; // true once actioned/dismissed from the dashboard
  createdAt: string;
  updatedAt: string;
}

export interface ItemTotals {
  taxable: number;
  gstAmount: number;
  total: number;
}

export interface BillTotals {
  rows: ItemTotals[];
  subtotal: number;
  totalGst: number;
  cgst: number;
  sgst: number;
  igst: number;
  intraState: boolean;
  // Resolved extra-charge rows for display: only those with a non-blank label,
  // in order, with their amounts rounded. `extraTotal` is their sum (added to
  // the grand total). Empty array / 0 when the bill has no extra charges.
  extraCharges: { label: string; amount: number }[];
  extraTotal: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
}

export function emptyParty(): Party {
  return { name: "", address: "", addressLine2: "", gstin: "", stateCode: "" };
}

// The buyer/consignee address as rendered on a document: the two optional lines
// joined by a newline. Templates print it in a pre-line / <Text> context, so the
// break shows; empty lines are dropped so a one-line address stays one line.
export function partyAddress(p: Party): string {
  return [p.address, p.addressLine2].filter(Boolean).join("\n");
}

// Which office address lines a quotation letterhead should print. Combines the
// per-document toggles (quote.showWorkOffice / showRegOffice) with the profile
// content, so an office that is blank never prints even when its toggle is on.
// Shared by the on-screen preview and the PDF so both stay in step.
export function quoteOffices(p: CompanyProfile): { work: boolean; reg: boolean } {
  return {
    work: p.quote.showWorkOffice && !!p.branchOffice.trim(),
    reg: p.quote.showRegOffice && !!p.regOffice.trim(),
  };
}

// ---------------------------------------------------------------------------
// Quotation (pre-sale "Quotation cum Proposal").
//
// Unlike a tax invoice, a quotation shows NO GST in the line math — the total
// is the pre-tax amount and GST is only a note in the terms ("GST 18% extra").
// Qty and Rate are free text so rows like qty "As per requirement" / rate
// "750/mtr" are possible; Amount is the ₹ figure for the line (auto = qty×rate
// when both are plain numbers, otherwise entered by hand).
// ---------------------------------------------------------------------------

export interface QuoteItem {
  id: string;
  productName: string;
  qty: string; // free text: "20" or "As per requirement"
  unit: string;
  rate: string; // free text: "7600" or "750/mtr"
  discount?: number; // flat ₹ off this line, subtracted from `amount` (optional; absent/0 = none)
  amount: number; // ₹ gross for this line (pre-GST, before the discount above)
  // Optional sub-points: a main item (e.g. "JOCKEY PUMP") can act as a group
  // heading with its own priced sub-lines ("Mechanical changes", "Bush change",
  // …), each carrying its own qty/rate/amount — like the nested rows on a
  // service quotation. ONE LEVEL ONLY: a sub-item never has its own subItems.
  // When present and non-empty, the parent's own qty/rate/amount are ignored:
  // the parent is just a heading and its line total is the sum of its subItems.
  // Absent/empty = an ordinary single-line item (older quotes stay valid).
  subItems?: QuoteItem[];
}

export interface Quote {
  id: string;
  quoteNo: string; // separate series, e.g. VM/Q/2026-27/001
  quoteDate: string; // yyyy-mm-dd
  validUntil: string; // yyyy-mm-dd or ""
  subject: string; // "Fire Safety Quotation cum Proposal"
  heading: string; // "Financial Costing for …"
  buyerName: string; // M/s …
  buyerAddress: string; // multi-line
  items: QuoteItem[];
  freight: number; // legacy single freight row — kept so older quotes stay valid; new quotes use extraCharges
  // Editable extra charge / adjustment rows shown before the total (e.g.
  // Transport Charges, Packing). Optional so older saved quotes stay valid.
  // Added to the quotation total; a minus amount acts as a deduction. Mirrors
  // the invoice's ExtraCharge rows.
  extraCharges?: ExtraCharge[];
  gstPercent: number; // used for the "GST % extra" note + invoice conversion (not added to the shown total)
  terms: string; // multi-line, one term per line
  // Snapshot of the template/accent used when this quote was created, so a past
  // quote keeps its look even if the default is later changed. Falls back to the
  // profile default (quoteTemplate / accentColor) when absent. Mirrors Bill.
  template?: TemplateId;
  accentColor?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QuoteTotals {
  itemsTotal: number; // sum of net line amounts (each item's amount − its discount)
  discountTotal: number; // sum of the per-line discounts (0 when none)
  freight: number;
  // Resolved extra-charge rows for display: only those with a non-blank label,
  // in order, amounts rounded. `extraTotal` is their sum. Empty / 0 when none.
  extraCharges: { label: string; amount: number }[];
  extraTotal: number;
  total: number; // itemsTotal + freight + extraTotal — the pre-GST figure shown on the quote
  gstPercent: number;
  gstAmount: number; // form-only hint, never printed on the quote
  withGst: number; // form-only hint
  amountInWords: string; // words for `total`
}
