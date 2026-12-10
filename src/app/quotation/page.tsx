"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import PageHeader from "@/components/ui/PageHeader";
import Button, { buttonStyles } from "@/components/ui/Button";
import { IconPlus } from "@/components/dashboard/icons";
import FitToWidth from "@/components/FitToWidth";
import QuotePreview from "@/components/QuotePreview";
import QuotePreviewMobile from "@/components/QuotePreviewMobile";
import PartyAutocomplete from "@/components/PartyAutocomplete";
import ProductAutocomplete from "@/components/ProductAutocomplete";
import { nextInvoiceNo, round2 } from "@/lib/gst";
import {
  asNumber,
  blankQuote,
  blankQuoteItem,
  computeQuote,
  formatAmount,
  hasSubItems,
  itemTotal,
  nextQuoteNo,
  quoteToBill,
} from "@/lib/quote";
import { getAllBills, saveBill, getProfile, isCloud } from "@/lib/storage";
import { getAllQuotes, getQuote, saveQuote } from "@/lib/quoteStorage";
import { getAllCustomers } from "@/lib/customerStorage";
import { getAllProducts } from "@/lib/productStorage";
import type { CompanyProfile, Customer, ExtraCharge, Product, Quote, QuoteItem } from "@/lib/types";

// Sentinel select value that switches the Unit field into free-text mode.
const OTHER_UNIT = "__other__";

// ---- small styled inputs (compact, themed to the app tokens) ----
const inputCls =
  "w-full rounded-lg border border-hair bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-faint outline-none transition-colors focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25";

function Text({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={inputCls}
      />
      {hint ? <span className="mt-0.5 block text-[11px] leading-tight text-faint">{hint}</span> : null}
    </label>
  );
}

function Area({
  label,
  value,
  onChange,
  rows = 2,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <textarea
        value={value}
        rows={rows}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} resize-y`}
      />
    </label>
  );
}

// Unit field: pick a common unit from the dropdown, or choose "Other…" to type
// any unit you want. A saved custom unit opens straight into the text box.
function UnitPicker({
  value,
  options,
  onChange,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  const inList = options.includes(value);
  const [other, setOther] = useState(!inList && value !== "");
  const isOther = other || (!inList && value !== "");

  return (
    <div className="space-y-1">
      <select
        value={isOther ? OTHER_UNIT : value}
        onChange={(e) => {
          if (e.target.value === OTHER_UNIT) {
            setOther(true); // keep the current text, just reveal the box
          } else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
        className={inputCls}
      >
        {options.map((u) => (
          <option key={u} value={u}>
            {u}
          </option>
        ))}
        <option value={OTHER_UNIT}>Other (type your own)…</option>
      </select>
      {isOther && (
        <input
          value={value}
          placeholder="Type a unit, e.g. Running ft"
          onChange={(e) => onChange(e.target.value)}
          className={inputCls}
          autoFocus
        />
      )}
    </div>
  );
}

// Apply a patch to a line and re-derive its Amount when Qty and Rate are both
// plain numbers (otherwise leave Amount for manual entry). Shared by main items
// and sub-points so they auto-calc identically.
function withAmount(next: QuoteItem, p: Partial<QuoteItem>): QuoteItem {
  if ("qty" in p || "rate" in p) {
    const q = asNumber(next.qty);
    const r = asNumber(next.rate);
    if (q !== null && r !== null) next.amount = round2(q * r);
  }
  return next;
}

// The priced fields for one line — name, qty, unit, rate, discount, amount.
// Reused for an ordinary main item and for each sub-point under a heading, so
// both edit identically. `onPatch` carries the auto-amount behaviour via the
// caller's mutation (patchItem / patchSubItem).
function LineFields({
  item,
  products,
  unitOptions,
  showUnit,
  showDiscount,
  onPatch,
  nameLabel = "Product Name",
  namePlaceholder = "Type to search saved products…",
}: {
  item: QuoteItem;
  products: Product[];
  unitOptions: string[];
  showUnit: boolean;
  showDiscount: boolean;
  onPatch: (p: Partial<QuoteItem>) => void;
  nameLabel?: string;
  namePlaceholder?: string;
}) {
  const autoCalc = asNumber(item.qty) !== null && asNumber(item.rate) !== null;
  const disc = Number(item.discount) || 0;
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
      <div className="col-span-2 md:col-span-3">
        <ProductAutocomplete
          label={nameLabel}
          value={item.productName}
          products={products}
          onNameChange={(v) => onPatch({ productName: v })}
          onSelect={(p) => onPatch({ productName: p.name, unit: p.unit, rate: String(p.rate) })}
          placeholder={namePlaceholder}
        />
      </div>
      <Text label="Qty" value={item.qty} onChange={(v) => onPatch({ qty: v })} placeholder="e.g. 1 or As per requirement" />
      {showUnit && (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">Unit</span>
          <UnitPicker value={item.unit} options={unitOptions} onChange={(v) => onPatch({ unit: v })} />
        </label>
      )}
      <Text label="Rate" value={item.rate} onChange={(v) => onPatch({ rate: v })} placeholder="e.g. 7600 or 750/mtr" />
      {showDiscount && (
        <Text
          label="Disc (₹)"
          type="number"
          value={String(item.discount ?? 0)}
          onChange={(v) => onPatch({ discount: Number(v) })}
          placeholder="0"
        />
      )}
      <div className="col-span-2 md:col-span-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">
            Amount (₹){" "}
            {autoCalc ? (
              <span className="font-normal text-faint">· auto Qty × Rate</span>
            ) : (
              <span className="font-normal text-faint">· enter manually</span>
            )}
          </span>
          <input
            type="number"
            value={String(item.amount)}
            onChange={(e) => onPatch({ amount: Number(e.target.value) })}
            className={inputCls}
          />
          {showDiscount && disc > 0 ? (
            <span className="mt-0.5 block text-[11px] leading-tight text-faint">
              − ₹{formatAmount(disc)} disc ={" "}
              <span className="font-medium text-ink">
                ₹{formatAmount(Math.max(0, (Number(item.amount) || 0) - disc))}
              </span>{" "}
              net
            </span>
          ) : null}
        </label>
      </div>
    </div>
  );
}

function QuotationInner() {
  const params = useSearchParams();
  const router = useRouter();
  const editId = params.get("id");

  const [quote, setQuote] = useState<Quote | null>(null);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [showFull, setShowFull] = useState(false);

  // Saved-customer directory for the buyer-name autocomplete. A quotation only
  // reads it (its address is free-text and carries no GSTIN, so it isn't a good
  // source of truth to write back) — invoices are what populate the directory.
  useEffect(() => {
    getAllCustomers().then(setCustomers).catch(() => {});
    getAllProducts().then(setProducts).catch(() => {});
  }, []);

  // Load the company profile, then the existing quote or a fresh one.
  useEffect(() => {
    (async () => {
      const prof = await getProfile();
      setProfile(prof);
      if (editId) {
        const existing = await getQuote(editId);
        if (existing) {
          // Migrate a legacy single-freight quote into the editable charges box
          // so the old amount stays visible and can be changed or removed.
          if ((existing.freight || 0) > 0 && (existing.extraCharges?.length ?? 0) === 0) {
            existing.extraCharges = [{ id: crypto.randomUUID(), label: "Freight", amount: existing.freight }];
            existing.freight = 0;
          }
          setQuote(existing);
          return;
        }
      }
      const all = await getAllQuotes();
      // Snapshot the chosen quotation template + accent so a past quote keeps
      // its look even if the default is later changed (mirrors the bill).
      setQuote({
        ...blankQuote(nextQuoteNo(all.map((q) => q.quoteNo), new Date(), prof.invoicePrefix)),
        template: prof.quoteTemplate,
        accentColor: prof.accentColor,
      });
    })();
  }, [editId]);

  const totals = useMemo(() => (quote ? computeQuote(quote) : null), [quote]);

  // Common units for the dropdown: "Each" (quotations' usual unit) plus the
  // units configured in the company profile, de-duplicated. Typing any other
  // unit is still allowed via the "Other…" option.
  const unitOptions = useMemo(
    () => Array.from(new Set(["Each", ...(profile?.units ?? [])].filter(Boolean))),
    [profile],
  );

  if (!quote || !totals || !profile) {
    return <p className="pt-10 text-center text-muted">Loading…</p>;
  }

  // ---- mutations ----
  const patch = (p: Partial<Quote>) => setQuote({ ...quote, ...p });

  const patchItem = (id: string, p: Partial<QuoteItem>) =>
    setQuote({
      ...quote,
      items: quote.items.map((it) => (it.id === id ? withAmount({ ...it, ...p }, p) : it)),
    });

  const addItem = () => setQuote({ ...quote, items: [...quote.items, blankQuoteItem()] });
  const removeItem = (id: string) =>
    setQuote({ ...quote, items: quote.items.filter((it) => it.id !== id) });

  // Sub-points: turn an item into a heading with priced sub-lines (and back,
  // by removing them). Each sub-point edits exactly like a main item.
  const addSubItem = (id: string) =>
    setQuote({
      ...quote,
      items: quote.items.map((it) =>
        it.id === id ? { ...it, subItems: [...(it.subItems ?? []), blankQuoteItem()] } : it,
      ),
    });
  const patchSubItem = (id: string, subId: string, p: Partial<QuoteItem>) =>
    setQuote({
      ...quote,
      items: quote.items.map((it) =>
        it.id === id
          ? {
              ...it,
              subItems: (it.subItems ?? []).map((su) =>
                su.id === subId ? withAmount({ ...su, ...p }, p) : su,
              ),
            }
          : it,
      ),
    });
  const removeSubItem = (id: string, subId: string) =>
    setQuote({
      ...quote,
      items: quote.items.map((it) =>
        it.id === id ? { ...it, subItems: (it.subItems ?? []).filter((su) => su.id !== subId) } : it,
      ),
    });

  // Extra charges — editable total-box lines (Transport, Packing, …), mirroring
  // the invoice. Added to the quotation total; a minus amount is a deduction.
  const charges = quote.extraCharges ?? [];
  const addCharge = () =>
    setQuote({ ...quote, extraCharges: [...charges, { id: crypto.randomUUID(), label: "", amount: 0 }] });
  const patchCharge = (id: string, p: Partial<ExtraCharge>) =>
    setQuote({ ...quote, extraCharges: charges.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  const removeCharge = (id: string) =>
    setQuote({ ...quote, extraCharges: charges.filter((c) => c.id !== id) });

  async function save() {
    setBusy(true);
    setStatus("");
    try {
      await saveQuote(quote!);
      setStatus("✓ Saved" + (isCloud() ? " to cloud" : " on this device"));
    } catch (e) {
      setStatus("✕ " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadPdf() {
    setBusy(true);
    try {
      await saveQuote(quote!);
      const { generateQuotePdfBlob } = await import("@/lib/pdf/quotePdf");
      const blob = await generateQuotePdfBlob(quote!, totals!, profile!);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${quote!.quoteNo.replace(/[\/\\]/g, "-")}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus("✓ PDF downloaded & quotation saved");
    } catch (e) {
      setStatus("✕ " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Turn this quotation into a GST tax invoice: amounts become the taxable base,
  // GST is added on top, then open it in the invoice editor.
  async function convertToInvoice() {
    if (!confirm("Create a GST tax invoice from this quotation? GST will be added on top of the quoted amounts.")) {
      return;
    }
    setBusy(true);
    try {
      await saveQuote(quote!);
      const bill = quoteToBill(quote!, profile!);
      const bills = await getAllBills();
      bill.invoiceNo = nextInvoiceNo(bills.map((b) => b.invoiceNo), new Date(), profile!.invoicePrefix);
      await saveBill(bill);
      router.push(`/gstbill?id=${bill.id}`);
    } catch (e) {
      setStatus("✕ " + (e as Error).message);
      setBusy(false);
    }
  }

  const statusTone = status.startsWith("✕") ? "text-neg" : status.startsWith("✓") ? "text-pos" : "text-muted";

  return (
    <>
      <PageHeader
        title={editId ? "Edit quotation" : "New quotation"}
        subtitle={quote.quoteNo || "Draft"}
        backHref="/quotation/history"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={save} disabled={busy}>Save</Button>
            <Button variant="primary" size="sm" onClick={downloadPdf} disabled={busy}>Download PDF</Button>
          </>
        }
      />

      {status && <p className={`-mt-1 mb-4 text-sm ${statusTone}`}>{status}</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* ---------- FORM ---------- */}
        <div className="no-print min-w-0 space-y-5">
          {/* Quotation meta */}
          <section className="rounded-2xl border border-hair bg-surface p-4 shadow-card">
            <h2 className="mb-3 font-semibold text-ink">Quotation details</h2>
            <div className="grid grid-cols-2 gap-3">
              <Text label="Quotation No." value={quote.quoteNo} onChange={(v) => patch({ quoteNo: v })} />
              <Text label="Date" type="date" value={quote.quoteDate} onChange={(v) => patch({ quoteDate: v })} />
              <Text label="Valid Until" type="date" value={quote.validUntil} onChange={(v) => patch({ validUntil: v })} />
              <Text
                label="GST %"
                type="number"
                value={String(quote.gstPercent)}
                onChange={(v) => patch({ gstPercent: Number(v) })}
                hint="Noted as extra, not added to the total."
              />
              <div className="col-span-2">
                <Text label="Subject" value={quote.subject} onChange={(v) => patch({ subject: v })} />
              </div>
              <div className="col-span-2">
                <Text label="Heading" value={quote.heading} onChange={(v) => patch({ heading: v })} />
              </div>
            </div>
          </section>

          {/* Buyer */}
          <section className="rounded-2xl border border-hair bg-surface p-4 shadow-card">
            <h2 className="mb-3 font-semibold text-ink">Quotation to (M/s)</h2>
            <div className="space-y-3">
              <PartyAutocomplete
                label="Name"
                value={quote.buyerName}
                customers={customers}
                onNameChange={(v) => patch({ buyerName: v })}
                onSelect={(c) => patch({ buyerName: c.name, buyerAddress: c.address })}
                placeholder="Type a name to search saved customers…"
              />
              <Area label="Address" value={quote.buyerAddress} onChange={(v) => patch({ buyerAddress: v })} rows={3} />
            </div>
          </section>

          {/* Items */}
          <section className="rounded-2xl border border-hair bg-surface p-4 shadow-card">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold text-ink">Items</h2>
              <Button variant="secondary" size="sm" onClick={addItem}>
                <IconPlus className="h-[18px] w-[18px]" /> Add item
              </Button>
            </div>
            <div className="space-y-3">
              {quote.items.map((it, i) => {
                const group = hasSubItems(it);
                return (
                  <div key={it.id} className="rounded-xl border border-hair p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-faint">
                        {group ? `Main point ${i + 1}` : `Item ${i + 1}`}
                      </span>
                      {quote.items.length > 1 && (
                        <button
                          className="text-xs font-medium text-neg hover:underline"
                          onClick={() => removeItem(it.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>

                    {group ? (
                      // Heading only — its sub-points carry the prices.
                      <ProductAutocomplete
                        label="Main point (heading)"
                        value={it.productName}
                        products={products}
                        onNameChange={(v) => patchItem(it.id, { productName: v })}
                        onSelect={(p) => patchItem(it.id, { productName: p.name })}
                        placeholder="e.g. Jockey Pump"
                      />
                    ) : (
                      <LineFields
                        item={it}
                        products={products}
                        unitOptions={unitOptions}
                        showUnit={profile.quote.showUnit}
                        showDiscount={profile.quote.showDiscount}
                        onPatch={(p) => patchItem(it.id, p)}
                      />
                    )}

                    {/* Sub-points */}
                    {group && (
                      <div className="mt-3 space-y-2 rounded-lg bg-surface-2/60 p-2">
                        {it.subItems!.map((su, j) => (
                          <div key={su.id} className="rounded-lg border border-hair bg-surface p-2">
                            <div className="mb-1.5 flex items-center justify-between">
                              <span className="text-[11px] font-semibold text-faint">Sub-point {j + 1}</span>
                              <button
                                className="text-[11px] font-medium text-neg hover:underline"
                                onClick={() => removeSubItem(it.id, su.id)}
                              >
                                Remove
                              </button>
                            </div>
                            <LineFields
                              item={su}
                              products={products}
                              unitOptions={unitOptions}
                              showUnit={profile.quote.showUnit}
                              showDiscount={profile.quote.showDiscount}
                              onPatch={(p) => patchSubItem(it.id, su.id, p)}
                              nameLabel="Sub-point name"
                              namePlaceholder="e.g. Mechanical changes"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mt-2 flex items-center justify-between">
                      <button
                        className="text-xs font-medium text-accent hover:underline"
                        onClick={() => addSubItem(it.id)}
                      >
                        + Add sub-point
                      </button>
                      {group && (
                        <span className="text-xs text-muted">
                          Group total{" "}
                          <span className="font-semibold tabular-nums text-ink">
                            ₹ {formatAmount(itemTotal(it))}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Additional charges — editable total-box lines (transport, packing…) */}
          <section className="rounded-2xl border border-hair bg-surface p-4 shadow-card">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="font-semibold text-ink">Additional charges</h2>
              <Button variant="secondary" size="sm" onClick={addCharge}>
                <IconPlus className="h-[18px] w-[18px]" /> Add charge
              </Button>
            </div>
            <p className="mb-3 text-xs text-muted">
              Extra lines before the total — e.g. <span className="font-medium text-ink">Transport Charges</span>, Packing, Loading.
              Rename each label to whatever you need. Added to the quotation <span className="font-medium text-ink">Total</span>.
              Use a minus amount for a deduction.
            </p>

            {charges.length === 0 ? (
              <p className="rounded-xl border border-dashed border-hair px-3 py-4 text-center text-xs text-faint">
                No extra charges. Tap “Add charge” to add Transport Charges or any custom line.
              </p>
            ) : (
              <div className="space-y-2">
                {charges.map((c) => (
                  <div key={c.id} className="flex items-end gap-2">
                    <label className="block min-w-0 flex-1">
                      <span className="mb-1 block text-xs font-medium text-muted">Label</span>
                      <input
                        value={c.label}
                        onChange={(e) => patchCharge(c.id, { label: e.target.value })}
                        placeholder="e.g. Transport Charges"
                        className={inputCls}
                      />
                    </label>
                    <label className="block w-28 shrink-0">
                      <span className="mb-1 block text-xs font-medium text-muted">Amount (₹)</span>
                      <input
                        type="number"
                        value={String(c.amount)}
                        onChange={(e) => patchCharge(c.id, { amount: Number(e.target.value) })}
                        className={`${inputCls} text-right`}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => removeCharge(c.id)}
                      aria-label="Remove charge"
                      className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-neg transition-colors hover:bg-surface-2"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden="true">
                        <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t border-hair pt-2 text-sm">
                  <span className="text-muted">Charges total</span>
                  <span className="font-semibold tabular-nums text-ink">₹ {formatAmount(totals.extraTotal)}</span>
                </div>
              </div>
            )}
          </section>

          {/* Terms */}
          <section className="rounded-2xl border border-hair bg-surface p-4 shadow-card">
            <h2 className="mb-3 font-semibold text-ink">Terms</h2>
            <Area
              label="Terms & Conditions (one per line)"
              value={quote.terms}
              onChange={(v) => patch({ terms: v })}
              rows={4}
            />
            <div className="mt-3 rounded-xl bg-surface-2 p-3 text-sm">
              {totals.discountTotal > 0 ? (
                <div className="mb-1 flex justify-between text-xs">
                  <span className="text-muted">Total discount given</span>
                  <span className="tabular-nums text-pos">− ₹ {formatAmount(totals.discountTotal)}</span>
                </div>
              ) : null}
              <div className="flex justify-between">
                <span className="text-muted">Quotation total (shown to customer)</span>
                <span className="font-semibold tabular-nums text-ink">₹ {formatAmount(totals.total)}</span>
              </div>
              <div className="mt-1 flex justify-between text-xs text-faint">
                <span>With {totals.gstPercent}% GST (for your reference, not on quote)</span>
                <span className="tabular-nums">₹ {formatAmount(totals.withGst)}</span>
              </div>
            </div>
          </section>

          {/* Convert — the natural next step once the quote is ready */}
          <div className="flex">
            <Button variant="secondary" onClick={convertToInvoice} disabled={busy} className="w-full justify-center sm:w-auto">
              Convert to GST invoice
            </Button>
          </div>
        </div>

        {/* ---------- PREVIEW ---------- */}
        <div className="preview-scroll min-w-0 lg:sticky lg:top-20 lg:self-start lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:overflow-x-hidden lg:pr-1">
          <div className="no-print mb-2 flex items-center justify-between gap-2">
            <p className="text-xs text-muted">
              Live preview. Tap <span className="font-medium text-ink">Download PDF</span> for the printable A4 copy.
            </p>
            <Button variant="secondary" size="sm" className="shrink-0" onClick={() => setShowFull(true)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              View
            </Button>
          </div>
          {/* Phone: a readable, stacked layout */}
          <div className="no-print lg:hidden">
            <QuotePreviewMobile quote={quote} totals={totals} profile={profile} />
          </div>
          {/* Desktop screen + print: the true A4, scaled to the column */}
          <div className="a4-preview hidden lg:block">
            <FitToWidth>
              <QuotePreview quote={quote} totals={totals} profile={profile} />
            </FitToWidth>
          </div>
        </div>
      </div>

      {/* Full-screen A4 view (original template) */}
      {showFull && (
        <div className="no-print fixed inset-0 z-50 flex flex-col bg-ink/95" role="dialog" aria-modal="true" aria-label="Quotation full view">
          <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 text-white">
            <span className="truncate text-sm font-medium">Quotation · {quote.quoteNo || "Draft"}</span>
            <div className="flex items-center gap-2">
              <button
                onClick={downloadPdf}
                disabled={busy}
                className={buttonStyles("primary", "sm")}
              >
                Download PDF
              </button>
              <button
                onClick={() => setShowFull(false)}
                aria-label="Close preview"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto overscroll-contain p-3">
            <div className="mx-auto w-full max-w-[794px]">
              <FitToWidth>
                <QuotePreview quote={quote} totals={totals} profile={profile} />
              </FitToWidth>
            </div>
            <p className="py-4 text-center text-xs text-white/60">
              Pinch to zoom in · tap the close button to return
            </p>
          </div>
        </div>
      )}
    </>
  );
}

export default function QuotationPage() {
  return (
    <Suspense fallback={<p className="pt-10 text-center text-muted">Loading…</p>}>
      <QuotationInner />
    </Suspense>
  );
}
