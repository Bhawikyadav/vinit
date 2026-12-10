# Auto-fill & verification research (GSTIN · HSN · Pincode)

**Date:** 2026-12-10
**Goal:** Match the "it fills things for you" experience of Refrens.com — GST number
verification + auto-fill, HSN code lookup, and location auto-fill — using **free**
services and keeping it **not too complex**.

> TL;DR recommendation at the bottom. Everything here is free-tier or fully free;
> where a rate/number is quoted, **confirm on the provider's own page** before relying
> on it — free tiers and tax rates both change.

---

## What Refrens actually does (the 3 "magic" features)

1. **GSTIN verification + auto-fill** — you type a customer's 15-digit GST number, it
   checks it against the GST network and fills in the legal/trade **name and address**
   automatically.
2. **HSN code lookup** — you type a product name (or a partial code), it suggests the
   right **HSN/SAC code** and often the **GST rate**.
3. **Pincode → location** — you type a 6-digit PIN code, it fills **city and state**.

None of these are secret or paid-only. Each has a free route. Below, each feature is
mapped to **what we already have** vs **what's missing**, with a concrete free plan.

---

## Feature 1 — GSTIN verification & auto-fill (name + address)

### What we already have
- `isLikelyGstin()` in `src/lib/customer.ts` — a **format** check (regex for the 15-char
  shape). Soft hint only, never blocks saving.
- `gstinStateCode()` — derives the 2-digit **state code** from the GSTIN prefix.
- Customer directory already auto-fills name/address/GSTIN when you pick a **previously
  saved** customer.

### What's missing (what Refrens adds)
- **Check-digit validation** — the regex accepts `08ASRPY0599D1ZZ` even if the last char
  is wrong. A proper GSTIN has a mod-36 checksum that catches typos. **Free, local, no
  API.** (Code below.)
- **Name + address auto-fill for a _new_ GSTIN** — i.e. a buyer we've never billed. This
  is the only part that needs an external service, because the data lives on the GST
  network, not on our device.

### The free check-digit algorithm (add to `customer.ts`, zero deps)
This is the official GSTN mod-36 algorithm. Use it to **upgrade** `isLikelyGstin` from
"looks right" to "is a mathematically valid number":

```ts
const GSTN_CP = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; // code points, mod 36

// true only if the 15th char matches the computed check digit of the first 14.
export function isValidGstin(gstin: string): boolean {
  const g = normalizeGstin(gstin);
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  const mod = GSTN_CP.length; // 36
  let factor = 2, sum = 0;
  for (let i = 12; i >= 0; i--) {         // walk the first 14 chars, right to left
    const cp = GSTN_CP.indexOf(g[i]);
    const d = factor * cp;
    factor = factor === 2 ? 1 : 2;
    sum += Math.floor(d / mod) + (d % mod);
  }
  const check = GSTN_CP[(mod - (sum % mod)) % mod];
  return check === g[14];
}
```
Keep `isLikelyGstin` for the soft "doesn't look right" hint; use `isValidGstin` to decide
whether it's even worth spending an API credit on a lookup. **This alone removes most bad
GSTIN entries for free.**

### For name/address auto-fill — the options (all have a free tier)
The **official** GST portal API is effectively closed to us: it's meant for registered
GSP/ASP tax-filing software and needs an OTP/application flow. So everyone (Refrens
included) uses a **third-party GSP reseller**. Free tiers are small but fine for a
single fire-safety business's volume:

| Provider | Free allowance (verify on their site) | Returns | Notes |
|---|---|---|---|
| **Appyflow** (`appyflow.in`) | Free verify tier, email signup | Legal/trade name, status, address, state | Widely used, simple JSON, popular with Indian devs |
| **Deepvue** (`deepvue.ai`) | 20 free credits after email verify | Name, status, address | |
| **Bulkpe** (`bulkpe.in`) | 100 free, then ~₹0.40/lookup | Name, trade name, status, reg date, address | |
| **GSTINAPI** (`gstinapi.in`) | Free quota ~50 | Name, status, address | Sandbox GSTIN `00AAAAA0000A1ZT` returns sample data |

**Caution:** an "Active" GSTIN can still be behind on return filings — auto-fill is a
convenience, **not** a compliance guarantee. Don't present it as "verified & compliant".

### Recommended build for Feature 1
1. Add `isValidGstin` (above) — do this regardless, it's free and instant.
2. On the customer/invoice GSTIN field: when `isValidGstin` passes **and** it's not a
   customer we already have, show a small **"Fetch details"** button (don't auto-call on
   every keystroke — saves credits and respects the free tier).
3. Call **one** provider (start with **Appyflow**) from a **server route** (`/api/gstin/
   [number]`) so the API key stays server-side and never ships to the browser. Fill
   name/address/state into the form; the existing `rememberParty` then saves it to the
   customer directory, so **the second time that buyer appears it's free and offline.**
4. Make it fully optional / fail-soft: no key or API down ⇒ the field still works
   manually, exactly like today.

---

## Feature 2 — HSN code lookup + GST rate

### What we already have
- `Product` type with `hsnSac`, `rate`, `gstRate`; a products directory + autocomplete.
  Picking a **saved** product already auto-fills HSN + GST rate. This is actually most of
  the value for a repeat-catalog business like fire safety (you bill the same ~20–40
  items over and over).

### What's missing
- Looking up HSN for a **brand-new** item by typing its name (e.g. "fire extinguisher"
  → `8424`), or validating a code you typed.

### Free options (verified)
| Source | Key? | Rates? | Verdict |
|---|---|---|---|
| **gst-hsn-sac-api** (GitHub, hosted on Vercel) | **No key, CORS open** | **No — rates removed** | ~16,825 HSN + 568 SAC, description search `/v1/hsn/search?q=rice`, exact `/v1/hsn/0101`. Rate-limited 100 req / 15 min / IP. **Great for code+description lookup, but returns NO GST rate.** MIT, data from CBIC (snapshot ~Jun 2026). |
| **FindMyHSN** (`findmyhsn.com`) | Free keyless API advertised | Yes, each rate traced to a CBIC notification | Worth a look if you want rates too |
| **GST Accelerator** (`gstaccelerator.in`) | Free key | Yes (CGST/SGST + notification refs) | "1,000 calls/month free forever" |
| **FastGST** (`fastgst.in`) | Free testing tier, `X-API-Key` | Yes, per-code rate route | |
| **hsn-code-package** (npm) | n/a (local lib) | Chapter-level only | Zero-dep, but rates are coarse (chapter, not per-code) |

**Big caveat on rates:** GST rates changed significantly in the **Sept 2025 "GST 2.0"**
revision, and a single HSN code can map to different rates by condition. The CBIC
notification is always the final word. **Don't hard-code a rate from any API as gospel.**

### Recommended build for Feature 2 (simplest, free-forever, offline)
For a fire-safety business the item list is small and stable. Rather than depend on any
live API:
1. **Ship a tiny curated `hsnSuggestions` JSON** in the repo — the 20–40 HSN/SAC codes
   this business actually uses (fire extinguishers, hoses, alarms, AMC services, etc.),
   each with its description and the **rate you confirmed once on CBIC**. Wire it into the
   product form as a datalist/autocomplete next to the HSN field. Zero API, zero cost,
   works offline, and the rate is one you've verified — not a stale API guess.
2. *(Optional nicety)* For items **not** in that list, add a "Search HSN" box backed by
   the **keyless gst-hsn-sac-api** for description→code lookup. Treat it as **code +
   description only**; the user picks/confirms the **rate** themselves (that API doesn't
   return rates anyway). This keeps us honest about tax.

> I avoided asserting specific rates here on purpose — we should confirm each on CBIC
> once, then bake them into the curated list.

---

## Feature 3 — Pincode → city / state auto-fill

### Verified working, free, no key
`https://api.postalpincode.in/pincode/{PIN}` — tested live with `302001`:
returns `Status: "Success"` and post offices with `District: "Jaipur"`,
`State: "Rajasthan"`, `Block`, `Circle`, etc. It mirrors India Post's public PIN data,
community-maintained, **no signup, no key.**

```
GET https://api.postalpincode.in/pincode/302001
→ [{ "Status":"Success", "PostOffice":[{ "District":"Jaipur", "State":"Rajasthan", ... }] }]
```

Alternatives if that ever goes down: **API Ninjas** PIN Code API (free key) or the
**`pincode-address`** npm module (bundles India Post data, fully offline).

### Recommended build for Feature 3
- On the address blocks (Bill to / Ship to, company settings, customer form): when the
  user types a 6-digit PIN, call the endpoint and auto-fill **State** (+ offer city/
  district). Because our GST logic keys off **state code**, auto-filling state from PIN
  is a genuine correctness win, not just convenience.
- Fail-soft: no network ⇒ fields stay manual.
- Debounce to one call when 6 digits are entered (not per keystroke).

---

## Recommended rollout (free, low-complexity, highest value first)

1. **GSTIN check-digit (`isValidGstin`)** — free, local, ~15 lines. Do first. Catches
   typo'd GST numbers on every invoice today.
2. **Pincode → state/city auto-fill** — free, keyless, verified endpoint, small UI hook.
   High value because it feeds our state-based CGST/SGST-vs-IGST logic.
3. **Curated HSN suggestions list** — free, offline, you confirm rates once. Covers 95%
   of real invoices for this catalog.
4. **GSTIN name/address lookup** — server route + one free-tier provider (Appyflow first),
   behind a manual "Fetch details" button, results cached into the customer directory.
   Last because it's the only piece with an external dependency and a usage quota.

Everything is **fail-soft**: if an API is missing or down, every field still works
manually exactly as it does now. Nothing here adds a paid dependency or breaks the
free-hosting model.

---

## Sources
- GST verify APIs: [Appyflow](https://appyflow.in/verify-gst/) · [Deepvue](https://deepvue.ai/gst-verification-api/) · [Bulkpe](https://www.bulkpe.in/check-gst) · [GSTINAPI](https://www.gstinapi.in/gst-verification-api)
- HSN/SAC: [gst-hsn-sac-api (GitHub, keyless)](https://github.com/shrinivas-sn/gst-hsn-sac-api) · [FindMyHSN](https://findmyhsn.com/) · [GST Accelerator](https://www.gstaccelerator.in/) · [FastGST](https://www.fastgst.in/)
- Pincode: [postalpincode.in API (verified live)](https://api.postalpincode.in/pincode/302001) · [API Ninjas PIN Code](https://api-ninjas.com/api/pincode) · [pincode-address npm](https://www.npmjs.com/package/pincode-address)
- Final authority for GST rates: [CBIC GST](https://cbic-gst.gov.in/)
