# Invoice import research — "upload a bill → prefill the editor"

**Date:** 2026-12-10
**Goal:** Let the user **upload an existing invoice** (PDF, photo/scan, or a GST
e-invoice), have the app **read whatever fields it can**, open the normal `/gstbill`
editor **pre-filled** with those fields, and let the user fix/complete the rest and save
as a new invoice. Must degrade gracefully: **if a field can't be read, it's just left
blank — the form still works by hand.**

> TL;DR recommendation at the bottom. Everything in the recommended path is **free and
> runs on-device** (private — invoices never leave the browser). An optional "smart read"
> upgrade using an AI model is described separately, clearly marked because it sends the
> document to an external service.

---

## What the user asked for, in app terms

The `/gstbill` editor already loads a `Bill` object and renders the form + live preview
(`src/app/gstbill/page.tsx`). It opens either a saved bill (`?id=`) or a fresh
`blankBill()`. So the whole feature reduces to **one new job**:

> Turn an uploaded file into a **partial `Bill`**, merge it over a `blankBill()` so only
> the fields we actually read get filled, then open the editor on that draft.

The "even if all fields don't match, fill only the ones that match" requirement is not a
special case — it's the **natural shape** of the solution. The parser returns a
`Partial<Bill>` (some fields present, some absent); merging a partial over a blank bill
leaves everything we couldn't read at its empty default. **The codebase already works
exactly this way:** `fillPartyFromGstin()` in `src/app/gstbill/page.tsx` fills a buyer's
blanks from a GST lookup while keeping anything already typed. We reuse that philosophy.

```
upload → parse → Partial<Bill> → merge over blankBill() → open editor (new, unsaved) → user edits → Save
                     │
                     └── fields we couldn't read are simply absent ⇒ stay blank
```

---

## The hard part is the input, not the editor

There are three very different kinds of "invoice" a user might upload, and they need
different readers. Getting this right is the whole game:

| Input | How common | How to read it | Quality |
|---|---|---|---|
| **A. Digital/text PDF** (made by Tally, Zoho, Vyapar, Word, or this app) | Very common B2B | Extract the embedded **text** directly (no OCR) | **Exact** — it's real text, not pixels |
| **B. GST e-invoice** (has the IRN **QR code**) | Common for larger suppliers | Decode the **QR / signed JSON** → structured fields | **Near-perfect** — it's a standard schema |
| **C. Photo / scanned paper / handwritten** | Common for small/old bills | **OCR** (image → text), then parse | Fuzzy — depends on photo quality |

The optimisation insight: **don't treat every upload as an image to OCR.** Detect the
type and take the easiest accurate route. A text PDF and a QR code both give you clean,
structured data for free with no AI and no accuracy loss — OCR is only the fallback for
actual photos.

---

## Reader A — Text PDF extraction (free, offline, exact)

Most invoices that arrive as a `.pdf` are **born-digital**: the text is embedded, not a
scan. `pdf.js` (Mozilla, the engine inside Firefox's PDF viewer; npm `pdfjs-dist`) reads
that text **entirely in the browser**, no server, no key, no cost.

- Each page yields text items **with x/y coordinates**. That matters: invoice data is a
  table, and the coordinates let us group text into rows/columns far more reliably than a
  flat string. (A naive `.join(" ")` scrambles columns together; using y to cluster rows
  and x to order cells recovers the line-item table.)
- **How to tell a text PDF from a scanned one:** if a page returns little or no text, it's
  a scan → fall through to Reader C (OCR).

**What we can pull out reliably with plain regex/heuristics on the extracted text** (these
are stable, structured tokens):

- **GSTINs** — regex `\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b`, then confirm with the
  **`isValidGstin()`** check-digit we already added in `src/lib/customer.ts`. Two GSTINs on
  the page = seller + buyer; the one matching our own `profile.gstin` is us, the other is
  the buyer.
- **Invoice number** — near labels "Invoice No", "Bill No", "Tax Invoice".
- **Dates** — `dd/mm/yyyy`, `dd-mm-yyyy` etc. near "Invoice Date" / "Dated".
- **HSN/SAC codes** — 4/6/8-digit numbers in the item table; cross-check against our
  existing `hsnSuggestions` list.
- **Amounts / totals** — currency-shaped numbers; the largest near "Grand Total".
- **Line items** — the genuinely hard bit; row/column clustering (above) gets description
  + qty + rate + amount for clean layouts, but this is where we set expectations: **items
  are best-effort, totals/parties are high-confidence.**

**Verdict:** This is the single highest-value reader — free, private, exact, and it covers
the most common case (a supplier PDF or re-importing one of our own PDFs). Build it first.

---

## Reader B — GST e-invoice QR / JSON (free, offline, near-perfect)

Under GST e-invoicing, the supplier's system uploads the invoice to the Invoice
Registration Portal (IRP), which returns an **IRN** and a **signed QR code**; the printed
invoice carries that QR. Per developer and tax guides, the QR payload is a **signed
(JWT/JWS) JSON** containing the core invoice identity: **supplier GSTIN, buyer GSTIN,
invoice number and date, total value, number of line items, the main HSN code, and the
IRN** ([dev.to developer guide](https://dev.to/buildbyravirai/gst-e-invoicing-in-india-2026-how-irn-the-irp-api-and-qr-codes-actually-work-a-developers-5gcg),
[Tally: e-invoice format](https://tallysolutions.com/gst/e-invoice-format-in-gst),
[lookuptax IRP overview](https://www.lookuptax.com/docs/einvoicing/IRP-India)).

Two ways this helps us, both **free and on-device**:

1. **Decode the QR** from the uploaded image/PDF page with a tiny keyless JS library
   (`jsQR` or `zxing-js`), then base64-decode the JWT **payload** (we only read the body,
   we don't verify the government signature). That instantly gives seller/buyer GSTIN +
   invoice no + date + total with **zero OCR guesswork** — the most reliable prefill
   possible for a photo, because it's structured data, not pixels.
2. **If the user has the e-invoice JSON file** itself (some suppliers send it), it's the
   full NIC schema — every field maps cleanly to our `Bill`/`Party`/`LineItem`.

Caveats to respect in the UI:
- The QR carries **identity + totals**, not every line item's full detail — enough to
  prefill the header and buyer perfectly, items still need the text/OCR pass or manual
  entry.
- Field **counts/names in the schema have changed over time** (a govt pamphlet says 29
  mandatory fields, a Tally guide says 30), so map defensively and tolerate missing keys.
  Final authority is the official portal `einvoice.gst.gov.in` + NIC API spec, which the
  secondary sources above don't fully reproduce.

**Verdict:** High value where it applies, and cheap to add once we're already opening the
image (Reader C) — scan for a QR first; if found, it beats OCR outright.

---

## Reader C — OCR for photos / scans (free, offline, fuzzy)

For an actual photo of a paper or handwritten bill, there's no embedded text to extract —
we need OCR (image → text), then run the **same regex/heuristics as Reader A**.

**Free, private, in-browser option: `Tesseract.js`.** It's a pure-JS/WebAssembly port of
Tesseract that runs **entirely client-side** — no server round-trip, nothing leaves the
device ([dev.to OCR comparison](https://dev.to/acetoolz/ocr-integration-in-web-apps-google-document-ai-vs-tesseract-44od)).
Honest trade-offs from current (2026) write-ups:

- **Accuracy is decent, not great**, and depends heavily on **image preprocessing**
  (deskew, grayscale, threshold). One vendor benchmark puts Tesseract.js around ~6–7%
  character error vs ~3% for paid cloud vision ([toolkoala 2026 comparison](https://toolkoala.pages.dev/blog/ocr-comparison-2026/),
  [dev.to: Tesseract still beats most](https://dev.to/michael_lip_52d5151c3e364/ocr-in-2026-why-tesseract-still-beats-most-commercial-apis-1nd3)).
- It outputs **raw text, not labelled fields** — "if your end goal is named columns, free
  OCR is only the first half; you still need the parsing layer" ([parsli LLM-vs-OCR benchmark](https://parsli.co/blog/llm-ocr-vs-traditional-ocr)).
- **Handwriting** is the weak spot — printed bills read far better than handwritten ones.
- It's a **sizeable WASM + language-data download** (a few MB) — load it **lazily**, only
  when the user actually uploads an image, so it never slows the normal app.

**Verdict:** Good enough as the free fallback for printed photos; set expectations that
it prefills *some* fields for the user to verify, rather than promising a perfect read.
Always pair it with Reader B (check for a QR first — if present, skip OCR guessing).

---

## Optional upgrade — "Smart read" via an AI vision model (accurate, but not private/free-forever)

The most accurate way to turn a **messy** invoice (bad photo, odd layout, handwriting)
into clean structured fields in 2026 is a **vision LLM** — you hand it the image/PDF and a
schema, it returns JSON. Guides consistently say LLMs (Gemini Flash / GPT-4o / Claude)
give the best "read this receipt into named fields" results, often cheaper than dedicated
OCR at low volume, and Gemini accepts PDFs natively with a **generous free tier**
([dev.to: Gemini vs Claude for invoice OCR](https://dev.to/thompson-kari/gemini-vs-claude-for-pdf-ocr-why-we-switched-our-invoice-extraction-engine-in-2026-497c),
[dev.to: 7 best AI OCR tools 2026](https://dev.to/kevin_menesesgonzlez/7-best-ocr-tools-with-ai-in-2026-compared-1189)).

**But two things must be flagged, given this project's values (free + private + simple):**

1. **It is NOT private.** The invoice is uploaded to Google/OpenAI/Anthropic's servers.
   These are **other companies' invoices with their GSTINs and amounts** — sending them to
   a third party should be a **deliberate, opt-in** choice, never the default, and never on
   by default for a multi-tenant app. Keep it behind an explicit "Use smart read (sends the
   file to an AI service)" toggle, called only from a **server route** so any API key stays
   off the client (same pattern as our `/api/gstin/[number]` Appyflow route).
2. **"Free tier" is a quota, not free-forever** — exact Gemini limits must be confirmed on
   Google's pricing page (the comparison articles don't pin current numbers).

**Verdict:** A clean optional layer *later*, same fail-soft shape as our GSTIN lookup. Not
needed for v1, and philosophically it should stay opt-in because of the privacy cost.

---

## How the pieces snap into what we already have

The import gets smarter and more accurate **for free** by leaning on data the app already
stores per user:

- **Buyer:** once we read a **GSTIN**, `findCustomerMatch()` (in `src/lib/customer.ts`)
  can fill the buyer's full name/address/state from the **customer directory** — so a
  buyer we've billed before is completed perfectly and **offline**, even if OCR only caught
  the GST number. If it's a new GSTIN, the existing **"Fetch GST details"** button is right
  there to complete it.
- **State:** derive `stateCode` from the GSTIN prefix (`gstinStateCode()`) — drives the
  CGST/SGST-vs-IGST logic correctly on import.
- **Line items:** match a read description/HSN against the **product catalog** to recover
  the correct unit + GST rate, instead of trusting an OCR'd number.
- **Validation:** `isValidGstin()` check-digit rejects a mis-read GST number before it
  pollutes the draft.

So the import is really "read what you can, then let the existing autocomplete/lookup
machinery finish the job." That's the optimisation: **minimum new parsing, maximum reuse.**

---

## Suggested UX (keeps it "not too complex" and trustworthy)

1. An **"Import / Scan invoice"** button on `/gstbill` (and/or history). Opens a small
   upload card: drag a PDF or image, or "Take photo" on mobile.
2. Show a **one-line status** while reading ("Reading PDF text…", "Scanning QR…",
   "Running OCR…") — these can take a second or two, especially OCR.
3. Open the editor **pre-filled**, with auto-filled fields **visually marked** (e.g. a
   subtle highlight / "auto-filled, please check" pill) so the user knows what to verify.
   **Never silently trust** a read value — this is the honest contract for OCR/AI.
4. It opens as a **new, unsaved** bill (fresh invoice number from `nextInvoiceNo`), so
   "import" never overwrites a saved record. User edits → **Save** as normal.
5. Everything fail-soft: unreadable file / nothing matched ⇒ "Couldn't read much — here's a
   blank invoice to fill in," never an error wall.

**Wiring:** parser writes the draft `Bill` to `sessionStorage`; navigate to
`/gstbill?import=1`; the page's load effect (currently `if (editId) … else blankBill()`)
gets a branch: `if (import) → merge draft over blankBill()`. Minimal, isolated change.

---

## Recommended rollout (free, private, highest value first)

1. **Text-PDF reader (Reader A)** — `pdfjs-dist`, in-browser, exact, covers the most common
   case. Regex for GSTIN (+`isValidGstin`), invoice no, dates, totals; coordinate-based row
   clustering for items. **Do first — biggest win per effort, zero privacy cost.**
2. **The merge + editor wiring + "auto-filled" UI** — the `sessionStorage` draft →
   `/gstbill?import=1` branch and the verify-highlight. Small, and it's what makes *any*
   reader usable. (Effectively part of step 1.)
3. **QR / e-invoice reader (Reader B)** — `jsQR`/`zxing-js`; decode the JWT payload for
   near-perfect header/buyer prefill. Cheap add, big reliability jump for e-invoices.
4. **Tesseract.js OCR (Reader C)** — lazy-loaded fallback for photos/scans; same parser as
   step 1. Manage expectations (verify-before-save).
5. **Optional "Smart read" (AI vision)** — later, **opt-in only**, server-side key, for
   messy/handwritten cases. Flagged because it sends private invoices to a third party.

Steps **1–4 are all free and run on the device** — nothing leaves the browser, nothing
costs money, nothing breaks the free-hosting model. Step 5 is a deliberate, gated upgrade.

**Is it worth building? Yes — and it's well-matched to this app.** The editor, the
customer directory, the product catalog, the GSTIN validation/lookup, and the
"fill-only-blanks" merge pattern already exist. The only genuinely new code is the file
readers, and the most valuable one (text-PDF) is also the simplest, cheapest, and most
private. The "fill only matching fields" behaviour the user wants falls out of the design
for free.

---

## Sources

- **GST e-invoice / QR / IRN schema:** [dev.to — how IRN, the IRP API and QR codes work (2026)](https://dev.to/buildbyravirai/gst-e-invoicing-in-india-2026-how-irn-the-irp-api-and-qr-codes-actually-work-a-developers-5gcg) · [Tally — e-invoice format in GST](https://tallysolutions.com/gst/e-invoice-format-in-gst) · [Tally — e-invoice in GST guide](https://tallysolutions.com/gst/e-invoice-in-gst) · [lookuptax — IRP India](https://www.lookuptax.com/docs/einvoicing/IRP-India) · [ClearTax — e-invoice object reference](https://docs.cleartax.in/cleartax-docs/e-invoicing-api/e-invoicing-api-reference/resources-and-master/e-invoice-object) · [Taxmann — e-invoicing concept & guidance](https://www.taxmann.com/post/blog/gst-e-invoicing-concept-process-and-guidance/) · final authority: official portal `einvoice.gst.gov.in` + NIC API spec
- **OCR / extraction options:** [dev.to — Document AI vs Tesseract in web apps](https://dev.to/acetoolz/ocr-integration-in-web-apps-google-document-ai-vs-tesseract-44od) · [dev.to — Tesseract still beats most commercial APIs (2026)](https://dev.to/michael_lip_52d5151c3e364/ocr-in-2026-why-tesseract-still-beats-most-commercial-apis-1nd3) · [toolkoala — OCR comparison 2026](https://toolkoala.pages.dev/blog/ocr-comparison-2026/) · [parsli — LLM OCR vs traditional OCR benchmark](https://parsli.co/blog/llm-ocr-vs-traditional-ocr) · [dev.to — Gemini vs Claude for PDF/invoice OCR (2026)](https://dev.to/thompson-kari/gemini-vs-claude-for-pdf-ocr-why-we-switched-our-invoice-extraction-engine-in-2026-497c) · [dev.to — 7 best AI OCR tools 2026](https://dev.to/kevin_menesesgonzlez/7-best-ocr-tools-with-ai-in-2026-compared-1189)
- **Libraries:** `pdfjs-dist` (Mozilla pdf.js) · `jsQR` / `zxing-js` (QR decode) · `tesseract.js` (in-browser OCR) — all free / open-source
- **Reuse in this repo:** `src/lib/customer.ts` (`isValidGstin`, `gstinStateCode`, `findCustomerMatch`), `src/lib/hsnSuggestions.ts`, `/api/gstin/[number]` (server-key pattern), `src/app/gstbill/page.tsx` (`blankBill`, `fillPartyFromGstin` fill-only-blanks merge)
