# E-way bill connection — research & what was built

**Date:** 2026-12-10
**Question asked:** "Can we connect from e-way bill?" — i.e. can Bill Maker generate
the GST **e-way bill** (electronic way bill for moving goods) from an invoice,
and is there a **free** way to do it?

> TL;DR: There is **no free API**. But the government portal lets you **generate
> e-way bills for free by uploading a JSON file**. We now export exactly that JSON
> from any invoice — no paid GSP/API account, no new running cost. One field name
> and the format version should be confirmed with a single free test upload (below).

---

## 1. Do you even need it that often?

An e-way bill is only required **above a value threshold**, and VM is in Rajasthan,
mostly local:

| Movement | Threshold (confirm on portal) |
|---|---|
| **Inter-state** (goods leave Rajasthan) | **₹50,000** (uniform) |
| **Intra-state, between cities in Rajasthan** | ~**₹1,00,000** |
| **Intra-state, within the same city** | ~**₹2,00,000** (some goods excluded) |

So many local fire-safety invoices fall **below** the limit and need no e-way bill.
⚠️ State intra-state limits come from third-party summaries and conflict in places —
the final word is the e-way bill portal / CBIC. The app shows a soft threshold read
on each invoice but never asserts it as compliance.

## 2. Why not a direct API "connection"?

- **No open/free public API.** The NIC e-way bill system isn't openly callable.
- **Direct API access** needs ~**1,000 e-way bills/day**, whitelisted static IP, and
  your own system changes — not a small business.
- **Via a GSP** (GST Suvidha Provider) is the route the big apps (Tally, Zoho,
  Vyapar, Refrens) use, but a GSP is a **paid commercial account** and an external
  dependency — it breaks our free, no-cost-hosting model.
- Generating the e-way bill inside the e-invoice/IRN call only applies **above ₹5
  crore** turnover. Not relevant here.

## 3. The free route we took: JSON bulk upload ✅

The portal has a free **Bulk Generation** feature: upload a JSON file, it validates
each row and returns the 12-digit e-way bill number. This is the same format
accounting apps export. No GSP, no API fee, no per-bill cost.

**We already hold every field an e-way bill needs** (GSTINs, HSN, taxable value,
item lines, state codes), so the app maps an invoice straight to that JSON.

---

## What was built (2026-12-10)

- **`src/lib/eway/ewayBill.ts`** — pure mapping from `Bill` + `BillTotals` +
  `CompanyProfile` → the portal's `{ version, billLists:[…] }` JSON. Handles:
  - Intra vs inter-state split per line (CGST+SGST vs IGST rates), `otherValue`
    carrying extra charges + round-off so `totInvValue` reconciles to the grand total.
  - `dd/mm/yyyy` dates, numeric pincodes/HSN/state codes, unit → UQC mapping
    (Nos→NOS, Kg→KGS, Mtr→MTR, …; unknown→OTH).
  - Buyer with no GSTIN → `"URP"` (unregistered). Ship-to ≠ Bill-to → transaction
    type 2 (Bill-To/Ship-To) with the delivery address + actual state.
  - `ewayWarnings()` (blockers vs FYIs) and `ewayThresholdNote()` (soft "likely
    needs one?" read).
- **`src/lib/eway/ewayDefaults.ts`** — remembers your dispatch place/PIN + usual
  transporter in `localStorage` so they're not re-typed each time.
- **`src/components/eway/EwayBillModal.tsx`** — an "E-way bill" button on the
  invoice page opens a dialog that pre-fills what it can (pincodes pulled from the
  address text, place guessed from the PIN-autofill format), lets you confirm
  dispatch/ship place + PIN and fill transport (mode, distance, vehicle,
  transporter), shows warnings, and downloads `<invoiceNo>-eway.json`.
- Everything is **fail-soft and optional** — the invoice flow is unchanged if you
  never touch it. No new dependency, no server route, no cost.

### How to use it

1. Open an invoice → **E-way bill** → confirm the dispatch/ship PIN + city and
   (optionally) vehicle/distance → **Download JSON**.
2. Log in at **ewaybillgst.gov.in** → **e-Waybill → Generate Bulk** → upload the
   file → **Generate**. Copy the e-way bill number it returns onto your records.

---

## ⚠️ The one thing to confirm (free, 2 minutes)

NIC doesn't publish the bulk JSON schema on an open page; it ships as a portal
template and bumps a `version` string over time. We used the best-attested format.
**Do one test upload of a single bill.** If the portal flags anything, it names the
field per row, and the fix is one line in `ewayBill.ts`:

- `EWAY_JSON_VERSION` (currently `"1.0.1118"`) — match the portal's current template.
- `transactionType` — a few NIC samples call this `transType`. If rejected, rename
  that one key (comment marks the spot). Value/meaning are identical.

An "Active" portal upload is a convenience, **not** a compliance guarantee.

## Sources

- Thresholds: [state limits](https://busy.in/gst/state-wise-threshold-limits-for-e-way-bills/) · [Rajasthan](https://www.bajajfinserv.in/eway-bill-limit-in-rajasthan) · [rules 2026](https://www.freightfox.ai/blog/e-way-bill-rules-and-limits-2026)
- Access routes / GSP: [guide 2026](https://traqo.ai/blog/eway-bill-automation-guide-2026) · [integration](https://filflo.in/blog/e-way-bill-software-integration-india) · [Masters India](https://www.mastersindia.co/blog/eway-bill-api-integration/) · [GSTN GSP ecosystem](https://gstn.org.in/gsp-ecosystem)
- Free JSON bulk upload: [free JSON method](https://gogstbill.com/knowledgebase/generate-e-way-bill-using-json-file-free/) · [official bulk tool manual (PDF)](https://njjain.com/wp-content/uploads/2017/07/EWB-Bulk-Generation-Offline-tool-user-manual.pdf) · [Zoho export→upload](https://www.zoho.com/in/books/kb/e-way-bills/generate-e-way-bills-in-bulk.html)
- Format reference (field names, `billLists` wrapper, dd/mm/yyyy): [NIC GSP spec (PDF)](https://docs.gsp.vayana.com/files/ewayBillV1.02.01-14May2018.pdf) · third-party bulk sample (`version`/`billLists`/`transType`): GitHub `vishurohilla319/ewaybill`
- Final authority: [e-way bill portal](https://ewaybillgst.gov.in) · [CBIC GST](https://cbic-gst.gov.in/)
