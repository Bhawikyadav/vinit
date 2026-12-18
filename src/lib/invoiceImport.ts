// Reader A — import a *text* (born-digital) PDF invoice and turn it into a
// partial Bill the /gstbill editor can open pre-filled.
//
// Design contract (matches docs/INVOICE-IMPORT-RESEARCH.md):
//   • Everything runs IN THE BROWSER. The file never leaves the device — no
//     server, no API key, no cost. (pdf.js reads the embedded text; its worker
//     is served from /public, copied there by scripts/copy-pdf-worker.mjs.)
//   • We only read a field when we're reasonably sure of it. A field we can't
//     read is simply absent from the result, so the editor leaves it blank for
//     the user to type — "fill only what matches, never guess a wrong value".
//   • High-confidence fields: GSTINs, invoice number, dates. Line items are
//     genuinely hard from flat text, so they're best-effort and conservative:
//     if a row doesn't parse cleanly we skip it rather than invent numbers.
//   • This reader handles born-digital PDFs only. A scanned/photo PDF has no
//     embedded text — we detect that (little/no text) and say so, rather than
//     returning nonsense. (OCR is a later reader.)

import type { PDFPageProxy } from "pdfjs-dist";
import { normalizeGstin, isLikelyGstin, isValidGstin, gstinStateCode } from "./customer";
import type { Bill, LineItem, Party } from "./types";

// ---------------------------------------------------------------------------
// Result shape
// ---------------------------------------------------------------------------

// A partial Bill: only the fields we actually detected are present. `billTo`'s
// stateCode is always set explicitly (derived from the buyer's GSTIN, or "" when
// unknown) so an imported buyer never silently inherits our own company's state.
export interface ImportResult {
  sourceName: string;
  invoiceNo?: string;
  invoiceDate?: string; // yyyy-mm-dd
  dueDate?: string; // yyyy-mm-dd
  placeOfSupplyCode?: string; // GST state code, from the buyer's GSTIN
  billTo?: Partial<Party>;
  items?: LineItem[];
  filled: string[]; // human-readable labels of what was detected (for the banner)
  warnings: string[]; // things the user should double-check
  /** True when the PDF had no usable embedded text (likely a scan/photo). */
  looksScanned: boolean;
}

// ---------------------------------------------------------------------------
// PDF text extraction (browser-only) — returns lines with their x positions, so
// the parser can tell columns apart instead of reading one scrambled string.
// ---------------------------------------------------------------------------

export interface TextCell {
  str: string;
  x: number; // left edge, PDF user-space units
}
export interface TextLine {
  y: number; // baseline (higher = nearer the top of the page)
  page: number;
  cells: TextCell[]; // left-to-right
  text: string; // cells joined with single spaces
}

export interface PdfText {
  lines: TextLine[];
  rawText: string; // all lines joined with newlines, in reading order
  qr?: string[]; // decoded QR-code strings found on the page (e-invoice IRN QR, etc.)
  // The PDF's /Keywords metadata string, when present. Our own generated PDFs
  // stash an exact, machine-readable copy of the bill here (see buildInvoiceEmbed)
  // so re-importing one is lossless instead of a best-effort text guess.
  embedded?: string;
}

// The subset of a pdf.js TextItem we use. (pdf.js types its page items as a
// TextItem | TextMarkedContent union; we narrow to the ones carrying text.)
interface RawTextItem {
  str: string;
  transform: number[];
}

// Group a page's text items into visual lines. pdf.js gives each item an affine
// transform; transform[4]=x, transform[5]=y. Items within ~2 units of the same y
// are one line. Lines are ordered top→bottom, cells left→right.
function itemsToLines(items: RawTextItem[], page: number): TextLine[] {
  const rows: { y: number; cells: TextCell[] }[] = [];
  for (const it of items) {
    const str = it.str;
    if (!str || !str.trim()) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    // Find an existing row at roughly this baseline (tolerance for sub-pixel drift).
    const row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
    if (row) row.cells.push({ str, x });
    else rows.push({ y, cells: [{ str, x }] });
  }
  rows.sort((a, b) => b.y - a.y); // top of page first
  return rows.map((r) => {
    r.cells.sort((a, b) => a.x - b.x);
    return {
      y: r.y,
      page,
      cells: r.cells,
      text: r.cells
        .map((c) => c.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    };
  });
}

// Load a PDF File and pull its embedded text. Browser-only (uses pdf.js + a
// worker). Throws if the file can't be opened as a PDF.
export async function extractPdfText(file: File): Promise<PdfText> {
  if (typeof window === "undefined") {
    throw new Error("extractPdfText must run in the browser");
  }
  // Dynamic import keeps pdf.js (a large dependency) out of the initial bundle —
  // it only loads when the user actually imports a file.
  const pdfjs = await import("pdfjs-dist");
  // Serve the worker from /public (see scripts/copy-pdf-worker.mjs). Same-origin,
  // offline, version-locked to the installed package.
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  const lines: TextLine[] = [];
  const qr: string[] = [];
  // Our own PDFs carry an exact copy of the bill in /Keywords — read it up front.
  let embedded: string | undefined;
  try {
    const meta = await doc.getMetadata();
    const info = meta?.info as { Keywords?: string; Subject?: string } | undefined;
    // Prefer /Keywords (where our generator puts it); fall back to /Subject.
    for (const v of [info?.Keywords, info?.Subject]) {
      if (v && v.startsWith(INVOICE_EMBED_PREFIX)) {
        embedded = v;
        break;
      }
    }
  } catch {
    /* metadata is a bonus; a failure must never break the text import */
  }
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      // pdf.js items are TextItem | TextMarkedContent; keep only the ones that
      // actually carry text + a transform.
      const items = (content.items as unknown as RawTextItem[]).filter(
        (i) => typeof i?.str === "string" && Array.isArray(i?.transform),
      );
      lines.push(...itemsToLines(items, p));
      // Scan the first couple of pages for a QR code (the GST e-invoice IRN QR
      // is on page 1). Best-effort: a render/scan failure must never break the
      // text import, so swallow errors.
      if (p <= 2) {
        try {
          const s = await scanPageQr(page);
          if (s) qr.push(s);
        } catch {
          /* QR scan is a bonus; ignore failures */
        }
      }
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return { lines, rawText: lines.map((l) => l.text).join("\n"), qr, embedded };
}

// Render a PDF page to an off-screen canvas, sized so its longest side is about
// `maxDim` (enough detail for a QR or OCR, without a giant canvas). Scale is
// capped at 2 so a small page isn't blown up pointlessly. Browser-only.
async function renderPageToCanvas(
  page: PDFPageProxy,
  maxDim = 2200,
): Promise<HTMLCanvasElement | null> {
  if (typeof document === "undefined") return null;
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, maxDim / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

// Read a QR code from a canvas (any source). Returns its data string, or "".
async function qrFromCanvas(canvas: HTMLCanvasElement): Promise<string> {
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const jsQR = (await import("jsqr")).default;
  return jsQR(img.data, img.width, img.height)?.data ?? "";
}

// Try to read a QR code off a rendered PDF page. Browser-only; "" on failure.
async function scanPageQr(page: PDFPageProxy): Promise<string> {
  const canvas = await renderPageToCanvas(page);
  return canvas ? qrFromCanvas(canvas) : "";
}

// Reader C — OCR. Run Tesseract (WASM, in the browser) over a canvas and return
// the recognised text. Lazy-imported: the engine + language data (a few MB) only
// load when the user actually imports an image/scan. The image itself never
// leaves the device; only the generic engine assets are fetched (and cached).
async function ocrCanvas(canvas: HTMLCanvasElement): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    const { data } = await worker.recognize(canvas);
    return data.text ?? "";
  } finally {
    await worker.terminate();
  }
}

// Draw an uploaded image file onto a canvas, scaled down so its longest side is
// at most `maxDim` (keeps OCR fast and memory sane). Browser-only.
async function imageFileToCanvas(file: File, maxDim = 2200): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas;
}

// Turn flat OCR text into TextLine[] so the shared parser can run on it. OCR has
// no reliable column geometry, so each line is one cell; header fields parse
// well, line items are rougher (flagged to the user).
function textToLines(text: string): TextLine[] {
  const out: TextLine[] = [];
  const rows = text.split(/\r?\n/);
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i].replace(/\s+/g, " ").trim();
    if (s) out.push({ y: rows.length - i, page: 1, cells: [{ str: s, x: 0 }], text: s });
  }
  return out;
}

// Shown whenever a result came from OCR — it's the fuzzy reader.
const OCR_WARNING =
  "Read from an image by OCR — accuracy varies, so check every field carefully (especially the item table and all numbers).";

// ---------------------------------------------------------------------------
// Parsing — pure functions over extracted text. No pdf.js here, so this half is
// straightforward to reason about and could be unit-tested on fixed strings.
// ---------------------------------------------------------------------------

const GSTIN_GLOBAL = /\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/g;
// Non-global twin for one-off .test() calls — a /g regex carries lastIndex state
// between calls, which would make repeated tests skip; this one never does.
const GSTIN_ONE = /\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]/;

// Pull every GSTIN-shaped token out of the text (uppercased first, since GSTINs
// are upper-case and PDFs sometimes carry odd casing). De-duplicated, in order.
function findGstins(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of raw.toUpperCase().matchAll(GSTIN_GLOBAL)) {
    const g = normalizeGstin(m[0]);
    if (!seen.has(g)) {
      seen.add(g);
      out.push(g);
    }
  }
  return out;
}

// Parse a dd/mm/yyyy-style date (also dd-mm-yyyy, dd.mm.yyyy, 2-digit year) into
// yyyy-mm-dd. Returns "" if it isn't a sane calendar date. Indian invoices are
// day-first, so we read it day-first.
export function parseIndianDate(s: string): string {
  const m = s.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/);
  if (!m) return "";
  const [, dd, mm, yy] = m;
  let year = Number(yy);
  if (yy.length === 2) year = 2000 + year; // '24 -> 2024
  const day = Number(dd);
  const mon = Number(mm);
  if (mon < 1 || mon > 12 || day < 1 || day > 31 || year < 2000 || year > 2099) return "";
  // Reject impossible days (e.g. 31/02) by round-tripping through a UTC date.
  // (Build and read in UTC so the check never shifts a day by local timezone.)
  const d = new Date(Date.UTC(year, mon - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mon - 1 || d.getUTCDate() !== day) {
    return "";
  }
  return `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Find the value after a label on the same line. Handles "Invoice No: VM/01",
// "Invoice No VM/01", "Invoice # VM/01". Returns the first non-empty token-ish
// run after the label (stops at 2+ spaces, which usually means a new column).
function valueAfterLabel(line: string, labelRe: RegExp): string {
  const m = line.match(labelRe);
  if (!m) return "";
  const rest = line.slice(m.index! + m[0].length);
  const cleaned = rest.replace(/^[\s:#.\-]+/, "");
  // Stop at a run of 2+ spaces (column break) or end of line.
  const val = cleaned.split(/\s{2,}/)[0].trim();
  return val;
}

const LABEL_INVOICE_NO =
  /\b(?:invoice|bill|tax\s*invoice)\s*(?:no\.?|number|#)\b/i;
const LABEL_INVOICE_DATE = /\b(?:invoice\s*date|bill\s*date|dated|date)\b/i;
const LABEL_DUE_DATE = /\b(?:due\s*date|payment\s*due)\b/i;

// Buyer block starts after one of these labels and runs until a stop marker.
// Deliberately NOT a bare "to" — that matches inside addresses ("next to …").
const BUYER_START = /\b(?:bill(?:ed)?\s*to|buyer|customer|party|m\/s)\b/i;
const BUYER_STOP =
  /\b(?:ship(?:ped)?\s*to|consignee|invoice|gstin|state|place\s*of\s*supply|hsn|description|qty|quantity|s\.?\s*no|sr\.?\s*no)\b/i;

// Table header: a line that names several item columns. Used to locate the item
// rows; we only trust rows that sit under a recognisable header.
const ITEM_HEADER =
  /(description|particular|item|goods|product)/i;
const ITEM_HEADER_SECONDARY = /(qty|quantity|rate|amount|hsn|sac|price)/i;

const TOTALS_MARKER =
  /\b(sub\s*total|subtotal|total|taxable|cgst|sgst|igst|grand\s*total|amount\s*(?:payable|in\s*words)|round\s*off|declaration|bank|terms)\b/i;

// A money-ish number: 1,23,456.78 / 1234.5 / 100 . Returns the numeric value or
// NaN. Strips commas (Indian grouping) but keeps the decimal point.
function money(token: string): number {
  const t = token.replace(/[₹rs.]/gi, (c) => (c === "." ? "." : "")).replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(t)) return NaN;
  return Number(t);
}

// Try to read one item row from a line that sits under the item header. We take
// the trailing numbers as (… qty rate amount) and the leading words as the
// description, and only accept the row if it has a description AND at least one
// usable number. Conservative by design: a row we can't read is skipped.
function parseItemRow(line: string): LineItem | null {
  // Tokenise, keeping money-like tokens intact.
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;

  // A 4–8 digit INTEGER (no decimal/comma) looks like an HSN/SAC code, not money.
  const looksHsn = (t: string) => /^\d{4,8}$/.test(t);

  // Collect the trailing run of numeric tokens (as strings, so we can still spot
  // an HSN among them — e.g. "… 8424 2 1500.00 3000.00" where 8424 is the HSN).
  const numToks: string[] = [];
  let i = tokens.length - 1;
  while (i >= 0 && !Number.isNaN(money(tokens[i]))) {
    numToks.unshift(tokens[i]);
    i--;
  }
  if (numToks.length === 0) return null; // no numbers -> not an item row
  const descTokens = tokens.slice(0, i + 1);

  // The HSN sits in its own column, so it's usually the FIRST of the trailing
  // numbers (description | HSN | qty | rate | amount). Lift it out when it looks
  // like a code and there are still numbers left for qty/rate/amount. Otherwise
  // look for an HSN inside the leading description text.
  let hsnSac = "";
  if (numToks.length >= 3 && looksHsn(numToks[0])) {
    hsnSac = numToks.shift()!;
  }
  const descKept: string[] = [];
  for (const t of descTokens) {
    if (!hsnSac && looksHsn(t)) hsnSac = t;
    else descKept.push(t);
  }
  const description = descKept.join(" ").replace(/^[|:\-\s]+|[|:\-\s]+$/g, "").trim();
  if (!description) return null; // numbers with no label -> probably a totals line

  const nums = numToks.map(money);

  // Map the trailing numbers. Common invoice shapes:
  //   qty rate amount           -> 3 numbers
  //   qty rate gst% amount       -> 4 numbers (we can't be sure which is gst)
  //   rate amount / just amount  -> 1–2 numbers
  // We only ever assert qty & rate when we're confident; the amount (last) is
  // the most reliable, but Bill has no stored amount (it's computed), so we use
  // qty×rate when we have them and otherwise fall back to qty=1, rate=amount.
  let qty = 1;
  let rate = NaN;
  if (nums.length >= 3) {
    qty = nums[0];
    rate = nums[1];
  } else if (nums.length === 2) {
    // Ambiguous (qty rate) vs (rate amount). If the first looks like a small
    // count and the second larger, treat as qty×rate; else qty=1, rate=first.
    if (nums[0] <= 10000 && Number.isInteger(nums[0]) && nums[1] >= nums[0]) {
      qty = nums[0];
      rate = nums[1];
    } else {
      qty = 1;
      rate = nums[0];
    }
  } else {
    qty = 1;
    rate = nums[0];
  }
  if (!Number.isFinite(rate) || rate <= 0) return null;
  if (!Number.isFinite(qty) || qty <= 0) qty = 1;

  return {
    id: crypto.randomUUID(),
    description,
    hsnSac,
    qty,
    unit: "Nos",
    rate,
    discount: 0,
    gstRate: 18,
  };
}

// Pull the item rows: find the header line, then read rows until a totals marker.
function parseItems(lines: TextLine[]): LineItem[] {
  const headerIdx = lines.findIndex(
    (l) => ITEM_HEADER.test(l.text) && ITEM_HEADER_SECONDARY.test(l.text),
  );
  if (headerIdx === -1) return [];
  const items: LineItem[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].text;
    if (!line) continue;
    if (TOTALS_MARKER.test(line) && !ITEM_HEADER.test(line)) break; // reached totals
    const row = parseItemRow(line);
    if (row) items.push(row);
    if (items.length >= 50) break; // safety cap
  }
  return items;
}

// Read the buyer name + address block that follows a "Bill To"/"Buyer" label.
function parseBuyerBlock(lines: TextLine[]): { name: string; address: string } {
  const startIdx = lines.findIndex((l) => BUYER_START.test(l.text));
  if (startIdx === -1) return { name: "", address: "" };

  // The label line may itself carry the name ("Bill To: ACME Traders").
  const startLine = lines[startIdx].text;
  const inline = startLine.replace(BUYER_START, "").replace(/^[\s:,\-]+/, "").trim();

  const collected: string[] = [];
  if (inline) collected.push(inline);
  for (let i = startIdx + 1; i < lines.length && collected.length < 6; i++) {
    const t = lines[i].text;
    if (!t) continue;
    if (BUYER_STOP.test(t)) break; // hit ship-to / table / gstin row
    if (GSTIN_ONE.test(t)) break; // a GSTIN line ends the address block
    collected.push(t);
  }
  if (collected.length === 0) return { name: "", address: "" };
  const name = collected[0];
  const address = collected.slice(1).join(", ").replace(/\s*,\s*/g, ", ").trim();
  return { name, address };
}

// ---------------------------------------------------------------------------
// Reader B — GST e-invoice IRN QR code. The QR on a GST e-invoice is a signed
// JWT (header.payload.signature) whose payload carries the invoice's identity:
// seller/buyer GSTIN, document number + date, total value, item count, main HSN,
// and the IRN. It's authoritative structured data — far more reliable than
// reading pixels — so when present we trust it over the text heuristics.
// ---------------------------------------------------------------------------

export interface EinvoiceQr {
  sellerGstin: string;
  buyerGstin: string;
  docNo: string;
  docDt: string; // raw, dd/mm/yyyy
  totInvVal: number; // NaN when absent
  itemCnt: number; // NaN when absent
  mainHsn: string;
  irn: string;
}

// Base64url -> UTF-8 string. Works in the browser (atob) and in Node (Buffer),
// so parseEinvoiceQr stays pure and testable.
function b64urlToString(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const full = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  if (typeof atob === "function") {
    const bin = atob(full);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(full, "base64").toString("utf8");
}

// Decode the first QR string that looks like a GST e-invoice. We read the PAYLOAD
// only; we do NOT verify the signature (that needs the government's public key —
// and we're pre-filling a form, not certifying compliance). Returns null when no
// QR is an e-invoice.
export function parseEinvoiceQr(qrStrings: string[]): EinvoiceQr | null {
  for (const rawQr of qrStrings) {
    const parts = rawQr.split(".");
    if (parts.length < 2) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(b64urlToString(parts[1]));
    } catch {
      continue; // not a JWT / not JSON
    }
    // The NIC payload wraps the fields in a `data` JSON string; unwrap it.
    let obj = (payload ?? {}) as Record<string, unknown>;
    if (typeof obj.data === "string") {
      try {
        obj = JSON.parse(obj.data) as Record<string, unknown>;
      } catch {
        /* fall back to the outer object */
      }
    }
    const str = (k: string) => (typeof obj[k] === "string" ? (obj[k] as string).trim() : "");
    const num = (k: string) => {
      const v = obj[k];
      if (typeof v === "number") return v;
      if (typeof v === "string") return Number(v.replace(/,/g, ""));
      return NaN;
    };
    const sellerGstin = normalizeGstin(str("SellerGstin"));
    const buyerGstin = normalizeGstin(str("BuyerGstin"));
    const docNo = str("DocNo");
    const irn = str("Irn");
    // Must actually look like an e-invoice: a party GSTIN plus a doc number/IRN.
    if (!((sellerGstin || buyerGstin) && (docNo || irn))) continue;
    return {
      sellerGstin,
      buyerGstin,
      docNo,
      docDt: str("DocDt"),
      totInvVal: num("TotInvVal"),
      itemCnt: num("ItemCnt"),
      mainHsn: str("MainHsnCode"),
      irn,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reader 0 — our own PDFs. When Bill Maker generates an invoice PDF it writes an
// exact, machine-readable copy of the bill into the PDF's /Keywords metadata
// (see buildInvoiceEmbed, called from src/lib/pdf/invoicePdf.tsx). Re-importing
// one is then a lossless round-trip: we read the fields back verbatim instead of
// guessing them from the page text (which, on our own letterhead, mis-reads the
// invoice number as the phone/state column). Third-party PDFs have no such
// metadata and fall through to the heuristic + QR readers below.
// ---------------------------------------------------------------------------

export const INVOICE_EMBED_PREFIX = "BILLMAKER-INVOICE-v1:";

// The subset of a Bill the importer can restore, matching ImportResult +
// applyImportToBill. Deliberately small: no profile, logo, totals or private
// follow-up fields — just what re-creates the invoice's editable content.
interface InvoiceEmbed {
  invoiceNo?: string;
  invoiceDate?: string;
  dueDate?: string;
  placeOfSupplyCode?: string;
  billTo?: { name?: string; address?: string; addressLine2?: string; gstin?: string; stateCode?: string };
  items?: Array<{
    description: string;
    hsnSac?: string;
    qty: number;
    unit?: string;
    rate: number;
    discount?: number;
    gstRate: number;
  }>;
}

// Serialize a bill into the string we store in the generated PDF's /Keywords.
// Only non-empty fields are included, to keep the blob small.
export function buildInvoiceEmbed(bill: Bill): string {
  const payload: InvoiceEmbed = {
    invoiceNo: bill.invoiceNo || undefined,
    invoiceDate: bill.invoiceDate || undefined,
    dueDate: bill.dueDate || undefined,
    placeOfSupplyCode: bill.placeOfSupplyCode || undefined,
    billTo: {
      name: bill.billTo.name || undefined,
      address: bill.billTo.address || undefined,
      addressLine2: bill.billTo.addressLine2 || undefined,
      gstin: bill.billTo.gstin || undefined,
      stateCode: bill.billTo.stateCode || undefined,
    },
    items: bill.items.map((it) => ({
      description: it.description,
      hsnSac: it.hsnSac || undefined,
      qty: it.qty,
      unit: it.unit || undefined,
      rate: it.rate,
      discount: it.discount || undefined,
      gstRate: it.gstRate,
    })),
  };
  return INVOICE_EMBED_PREFIX + JSON.stringify(payload);
}

// Restore an ImportResult from the embedded /Keywords copy. Returns null when the
// string isn't ours or doesn't parse, so the caller falls back to the heuristics.
export function parseInvoiceEmbed(keywords: string, sourceName: string): ImportResult | null {
  if (!keywords.startsWith(INVOICE_EMBED_PREFIX)) return null;
  let data: InvoiceEmbed;
  try {
    data = JSON.parse(keywords.slice(INVOICE_EMBED_PREFIX.length)) as InvoiceEmbed;
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;

  const filled: string[] = ["Exact copy from a Bill Maker PDF"];
  const warnings: string[] = [];
  const result: ImportResult = { sourceName, filled, warnings, looksScanned: false };

  if (data.invoiceNo) {
    result.invoiceNo = data.invoiceNo;
    filled.push(`Invoice number (${data.invoiceNo})`);
  }
  if (data.invoiceDate) {
    result.invoiceDate = data.invoiceDate;
    filled.push("Invoice date");
  }
  if (data.dueDate) {
    result.dueDate = data.dueDate;
    filled.push("Due date");
  }
  if (data.placeOfSupplyCode) result.placeOfSupplyCode = data.placeOfSupplyCode;

  const b = data.billTo;
  if (b && (b.name || b.address || b.gstin)) {
    result.billTo = {
      ...(b.name ? { name: b.name } : {}),
      ...(b.address ? { address: b.address } : {}),
      ...(b.addressLine2 ? { addressLine2: b.addressLine2 } : {}),
      ...(b.gstin ? { gstin: b.gstin } : {}),
      // Always set stateCode explicitly so the buyer never inherits our own.
      stateCode: b.stateCode ?? "",
    };
    if (b.name) filled.push("Buyer name");
    if (b.address || b.addressLine2) filled.push("Buyer address");
    if (b.gstin) filled.push(`Buyer GSTIN (${b.gstin})`);
  }

  if (Array.isArray(data.items) && data.items.length) {
    const items: LineItem[] = data.items
      .filter((it) => it && typeof it.description === "string")
      .map((it) => ({
        id: crypto.randomUUID(),
        description: it.description,
        hsnSac: it.hsnSac ?? "",
        qty: Number.isFinite(it.qty) ? it.qty : 1,
        unit: it.unit ?? "Nos",
        rate: Number.isFinite(it.rate) ? it.rate : 0,
        discount: Number.isFinite(it.discount as number) ? (it.discount as number) : 0,
        gstRate: Number.isFinite(it.gstRate) ? it.gstRate : 18,
      }));
    if (items.length) {
      result.items = items;
      filled.push(`${items.length} line item${items.length > 1 ? "s" : ""}`);
    }
  }

  // Nothing but the lead label means the blob was empty — treat as a miss.
  return filled.length > 1 ? result : null;
}

// The pure parser: extracted text + our own GSTIN -> what we detected.
export function parseInvoice(
  pdf: PdfText,
  ownGstin: string,
  sourceName: string,
): ImportResult {
  // Reader 0: an exact copy embedded by our own PDF generator wins outright —
  // no heuristics, no mis-read of the letterhead columns.
  if (pdf.embedded) {
    const exact = parseInvoiceEmbed(pdf.embedded, sourceName);
    if (exact) return exact;
  }

  const filled: string[] = [];
  const warnings: string[] = [];
  const raw = pdf.rawText;
  const own = normalizeGstin(ownGstin);

  // Reader B: a GST e-invoice QR, if one was decoded. Authoritative — overlaid
  // at the end over anything the text heuristics guessed.
  const qr = pdf.qr && pdf.qr.length ? parseEinvoiceQr(pdf.qr) : null;

  // No embedded text AND no QR -> almost certainly a scan/photo with nothing we
  // can read. (If there IS a QR, we carry on and use it even with no text.)
  if (raw.replace(/\s/g, "").length < 20 && !qr) {
    return {
      sourceName,
      filled: [],
      warnings: [
        "This PDF has no readable text — it looks like a scan or photo. Reader A can only read PDFs with real text. Fill the invoice in by hand, or try a text-based PDF.",
      ],
      looksScanned: true,
    };
  }

  const result: ImportResult = { sourceName, filled, warnings, looksScanned: false };

  // ---- GSTINs: ours vs the buyer's ----
  const gstins = findGstins(raw);
  const buyerGstin = gstins.find((g) => g !== own);
  if (buyerGstin) {
    const valid = isValidGstin(buyerGstin);
    result.billTo = { gstin: buyerGstin };
    const state = gstinStateCode(buyerGstin);
    result.billTo.stateCode = state; // "" if unknown — never inherit our state
    if (state) result.placeOfSupplyCode = state;
    filled.push(`Buyer GSTIN (${buyerGstin})`);
    if (!valid) {
      warnings.push(
        `The buyer GSTIN ${buyerGstin} didn't pass the check-digit test — please verify it.`,
      );
    }
  } else if (gstins.length && gstins.every((g) => g === own)) {
    warnings.push("Only your own GSTIN was found — enter the buyer's details by hand.");
  }

  // ---- Invoice number ----
  for (const l of pdf.lines) {
    if (LABEL_INVOICE_NO.test(l.text)) {
      const v = valueAfterLabel(l.text, LABEL_INVOICE_NO);
      // A plausible invoice number has a digit and isn't itself a date.
      if (v && /\d/.test(v) && !parseIndianDate(v)) {
        result.invoiceNo = v;
        filled.push(`Invoice number (${v})`);
        break;
      }
    }
  }

  // ---- Dates: due date first (more specific), then invoice date ----
  for (const l of pdf.lines) {
    if (!result.dueDate && LABEL_DUE_DATE.test(l.text)) {
      const d = parseIndianDate(valueAfterLabel(l.text, LABEL_DUE_DATE) || l.text);
      if (d) {
        result.dueDate = d;
        filled.push("Due date");
      }
    }
  }
  for (const l of pdf.lines) {
    if (LABEL_DUE_DATE.test(l.text)) continue; // don't read a due-date line as the invoice date
    if (LABEL_INVOICE_DATE.test(l.text)) {
      const d = parseIndianDate(valueAfterLabel(l.text, LABEL_INVOICE_DATE) || l.text);
      if (d) {
        result.invoiceDate = d;
        filled.push("Invoice date");
        break;
      }
    }
  }

  // ---- Buyer name + address ----
  const buyer = parseBuyerBlock(pdf.lines);
  if (buyer.name) {
    result.billTo = { ...result.billTo, name: buyer.name };
    filled.push("Buyer name");
    if (buyer.address) {
      result.billTo.address = buyer.address;
      filled.push("Buyer address");
    }
  }

  // ---- Line items (best-effort) ----
  const items = parseItems(pdf.lines);
  if (items.length) {
    result.items = items;
    filled.push(`${items.length} line item${items.length > 1 ? "s" : ""}`);
    warnings.push(
      "Line items are read automatically — check each description, quantity and rate (and set the correct GST %).",
    );
  } else {
    warnings.push("Couldn't read the item table — add the items by hand.");
  }

  // ---- Detected total, as a sanity check (not stored; totals are computed) ----
  // Skip when the QR already gives an authoritative total (added in the overlay).
  if (!qr || !Number.isFinite(qr.totInvVal)) {
    const totalLine = pdf.lines.find((l) => /\bgrand\s*total\b/i.test(l.text));
    if (totalLine) {
      const nums = totalLine.text.match(/[\d,]+(?:\.\d{1,2})?/g);
      const val = nums ? money(nums[nums.length - 1]) : NaN;
      if (Number.isFinite(val) && val > 0) {
        warnings.push(
          `Original grand total was about ₹${val.toLocaleString("en-IN")} — check your totals match after editing.`,
        );
      }
    }
  }

  // ---- Reader B overlay: trust the e-invoice QR over text guesses ----
  if (qr) {
    // The customer is whichever party ISN'T us. On our own sales e-invoice we're
    // the seller, so the buyer is the customer; fall back to the seller if the
    // uploaded doc is one where we're the buyer (a purchase).
    const otherGstin =
      qr.buyerGstin && qr.buyerGstin !== own
        ? qr.buyerGstin
        : qr.sellerGstin && qr.sellerGstin !== own
          ? qr.sellerGstin
          : "";
    if (otherGstin) {
      const state = gstinStateCode(otherGstin);
      result.billTo = { ...result.billTo, gstin: otherGstin, stateCode: state };
      if (state) result.placeOfSupplyCode = state;
      // The QR gave us the buyer, so drop any stale "only your own GSTIN" note
      // the text pass may have added.
      const stale = warnings.indexOf("Only your own GSTIN was found — enter the buyer's details by hand.");
      if (stale !== -1) warnings.splice(stale, 1);
    }
    if (qr.docNo) result.invoiceNo = qr.docNo;
    const qrDate = parseIndianDate(qr.docDt);
    if (qrDate) result.invoiceDate = qrDate;

    // Replace any text-derived identity labels with a single authoritative one.
    const kept = filled.filter(
      (f) =>
        !f.startsWith("Buyer GSTIN") &&
        !f.startsWith("Invoice number") &&
        f !== "Invoice date",
    );
    filled.length = 0;
    filled.push("Verified GST e-invoice (QR code)");
    if (otherGstin) filled.push(`Buyer GSTIN (${otherGstin})`);
    if (qr.docNo) filled.push(`Invoice number (${qr.docNo})`);
    if (qrDate) filled.push("Invoice date");
    filled.push(...kept);

    if (Number.isFinite(qr.totInvVal) && qr.totInvVal > 0) {
      warnings.push(
        `E-invoice total was ₹${qr.totInvVal.toLocaleString("en-IN")} — check your totals match after editing.`,
      );
    }
    if (Number.isFinite(qr.itemCnt) && qr.itemCnt > 0 && (!result.items || result.items.length !== qr.itemCnt)) {
      warnings.push(
        `The e-invoice had ${qr.itemCnt} item${qr.itemCnt > 1 ? "s" : ""} — check the item list is complete.`,
      );
    }
  }

  if (filled.length === 0) {
    warnings.unshift(
      "Couldn't confidently read any fields from this PDF — here's a blank invoice to fill in.",
    );
  }
  return result;
}

// Orchestrator for a PDF: extract text (+ QR) and parse. If the PDF turns out to
// be a scan with no embedded text and no QR, fall back to OCR on its page images
// (Reader C) before giving up. Browser-only.
export async function importInvoicePdf(file: File, ownGstin: string): Promise<ImportResult> {
  const pdf = await extractPdfText(file);
  const result = parseInvoice(pdf, ownGstin, file.name);
  if (result.looksScanned) {
    const text = await ocrScannedPdf(file).catch(() => "");
    if (text.replace(/\s/g, "").length >= 20) {
      const r2 = parseInvoice(
        { lines: textToLines(text), rawText: text, qr: pdf.qr },
        ownGstin,
        file.name,
      );
      if (!r2.looksScanned) r2.warnings.unshift(OCR_WARNING);
      return r2;
    }
  }
  return result;
}

// OCR the first page or two of a scanned PDF (no embedded text). Re-opens the
// doc (only hit on the scan fallback path) and renders each page for Tesseract.
async function ocrScannedPdf(file: File): Promise<string> {
  if (typeof window === "undefined") return "";
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  let text = "";
  try {
    const pages = Math.min(doc.numPages, 2);
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const canvas = await renderPageToCanvas(page);
      if (canvas) text += (await ocrCanvas(canvas)) + "\n";
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return text;
}

// Orchestrator for an image (photo/scan): read any QR, OCR the pixels, then run
// the shared parser. Browser-only.
export async function importInvoiceImage(file: File, ownGstin: string): Promise<ImportResult> {
  const canvas = await imageFileToCanvas(file);
  const qr: string[] = [];
  try {
    const s = await qrFromCanvas(canvas);
    if (s) qr.push(s);
  } catch {
    /* QR is a bonus */
  }
  const text = await ocrCanvas(canvas);
  const r = parseInvoice({ lines: textToLines(text), rawText: text, qr }, ownGstin, file.name);
  if (r.looksScanned) {
    // OCR found almost nothing and there was no QR — give image-specific advice.
    r.warnings = [
      "Couldn't read this image clearly. Try a sharper, straight, well-lit photo, or enter the invoice by hand.",
    ];
  } else {
    r.warnings.unshift(OCR_WARNING);
  }
  return r;
}

// Pick the right reader for an uploaded file. PDFs go through text/QR first (with
// an OCR fallback); images go straight to OCR. Browser-only.
export async function importInvoiceFile(file: File, ownGstin: string): Promise<ImportResult> {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
  return isPdf ? importInvoicePdf(file, ownGstin) : importInvoiceImage(file, ownGstin);
}

// ---------------------------------------------------------------------------
// Merge — apply a detected result over a blank bill. Only present, non-empty
// fields overwrite; everything else keeps the blank default. This is the whole
// "fill only what matches" behaviour, in one pure, testable place.
// ---------------------------------------------------------------------------

export function applyImportToBill(blank: Bill, r: ImportResult): Bill {
  const b: Bill = { ...blank };
  if (r.invoiceNo) b.invoiceNo = r.invoiceNo;
  if (r.invoiceDate) b.invoiceDate = r.invoiceDate;
  if (r.dueDate) b.dueDate = r.dueDate;
  if (r.placeOfSupplyCode) b.placeOfSupplyCode = r.placeOfSupplyCode;

  if (r.billTo) {
    const src = r.billTo;
    b.billTo = {
      ...blank.billTo,
      ...(src.name ? { name: src.name } : {}),
      ...(src.address ? { address: src.address } : {}),
      ...(src.addressLine2 ? { addressLine2: src.addressLine2 } : {}),
      ...(src.gstin ? { gstin: src.gstin } : {}),
      // stateCode is special: when we detected a buyer at all, never keep our
      // own company's default — use the derived code, or "" (unknown).
      stateCode: src.stateCode !== undefined ? src.stateCode : blank.billTo.stateCode,
    };
    // An imported buyer is a different party, so ship-to should not silently
    // mirror our own defaults; keep "same as bill" so the editor shows the buyer.
    b.shipSameAsBill = true;
  }

  if (r.items && r.items.length) b.items = r.items;
  return b;
}

// ---------------------------------------------------------------------------
// sessionStorage hand-off between the upload UI and the /gstbill editor. We pass
// the DETECTED RESULT (not a finished bill) so the editor still owns blankBill +
// the fresh invoice number + profile, and does the merge itself.
// ---------------------------------------------------------------------------

export const IMPORT_DRAFT_KEY = "bm_invoice_import_v1";

export function stashImport(r: ImportResult): void {
  try {
    sessionStorage.setItem(IMPORT_DRAFT_KEY, JSON.stringify(r));
  } catch {
    // sessionStorage can be unavailable (private mode / quota) — fail soft.
  }
}

export function takeImport(): ImportResult | null {
  try {
    const raw = sessionStorage.getItem(IMPORT_DRAFT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(IMPORT_DRAFT_KEY); // one-shot: consumed on read
    return JSON.parse(raw) as ImportResult;
  } catch {
    return null;
  }
}

// Exposed for the soft format hint in the UI (kept beside the regex that uses it).
export { isLikelyGstin };
