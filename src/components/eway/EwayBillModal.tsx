"use client";

// E-way bill export dialog. Collects the few facts an e-way bill needs that the
// invoice doesn't store (dispatch + ship-to city/PIN, and transport details),
// pre-filling what it can from the invoice and from remembered defaults, shows
// any blockers before you commit, and downloads the portal-ready JSON.
//
// The file is uploaded FREE at ewaybillgst.gov.in → e-Waybill → Generate Bulk;
// no paid GSP/API account is involved. See src/lib/eway/ewayBill.ts for the
// schema and its one caveat.

import { useEffect, useMemo, useState } from "react";
import Button from "@/components/ui/Button";
import { stateName } from "@/lib/states";
import {
  buildEwayJson,
  defaultTransport,
  ewayThresholdNote,
  ewayWarnings,
  extractPincode,
  type EwayAddress,
  type EwayInputs,
  type EwayTransport,
} from "@/lib/eway/ewayBill";
import { loadEwayDefaults, saveEwayDefaults } from "@/lib/eway/ewayDefaults";
import type { Bill, BillTotals, CompanyProfile } from "@/lib/types";

const fld =
  "w-full rounded-lg border border-hair bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-faint outline-none transition-colors focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25";

// Best-effort city guess from a free-text address. Our PIN auto-fill writes
// "<district>, <state> - <pincode>", so when the string carries a 6-digit PIN we
// take the text before the first comma as the place. "" when we can't tell — the
// user then types it. Never wrong-but-confident: a bad guess is left blank.
function guessPlace(address: string): string {
  if (!extractPincode(address)) return "";
  const first = (address.split(",")[0] || "").trim();
  return first.length > 0 && first.length <= 40 ? first : "";
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className={fld} />
      {hint ? <span className="mt-1 block text-[11px] text-faint">{hint}</span> : null}
    </label>
  );
}

export default function EwayBillModal({
  bill,
  totals,
  profile,
  onClose,
  onStatus,
}: {
  bill: Bill;
  totals: BillTotals;
  profile: CompanyProfile;
  onClose: () => void;
  onStatus?: (msg: string) => void;
}) {
  const delivery = bill.shipSameAsBill ? bill.billTo : bill.shipTo;

  // Seed from the invoice + remembered defaults. Lazy initialisers run once, on
  // mount (the modal is freshly mounted each time it opens), so later edits are
  // never overwritten — and no mount effect that would trip set-state-in-effect.
  const [from, setFrom] = useState<EwayAddress>(() => {
    const d = loadEwayDefaults();
    return {
      place: d.from?.place || stateName(profile.stateCode) || "",
      pincode: d.from?.pincode || extractPincode(profile.regOffice) || extractPincode(profile.branchOffice),
    };
  });
  const [to, setTo] = useState<EwayAddress>(() => {
    const text = `${delivery.address} ${delivery.addressLine2 ?? ""}`;
    return { place: guessPlace(text), pincode: extractPincode(text) };
  });
  const [transport, setTransport] = useState<EwayTransport>(() => ({
    ...defaultTransport(),
    ...loadEwayDefaults().transport,
  }));

  // Close on Escape, like the full-screen preview overlay.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const inputs: EwayInputs = useMemo(
    () => ({ bill, totals, profile, transport, from, to }),
    [bill, totals, profile, transport, from, to],
  );
  const warnings = useMemo(() => ewayWarnings(inputs), [inputs]);
  const threshold = useMemo(() => ewayThresholdNote(totals), [totals]);
  const errors = warnings.filter((w) => w.tone === "error");

  const patchT = (p: Partial<EwayTransport>) => setTransport((t) => ({ ...t, ...p }));

  function download() {
    const payload = buildEwayJson(inputs);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${bill.invoiceNo.replace(/[\/\\]/g, "-") || "invoice"}-eway.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    // Remember the business-level bits for next time (not the recipient).
    saveEwayDefaults({
      from,
      transport: {
        transporterId: transport.transporterId,
        transporterName: transport.transporterName,
        transMode: transport.transMode,
        vehicleType: transport.vehicleType,
      },
    });
    onStatus?.("✓ E-way bill JSON downloaded — upload it at ewaybillgst.gov.in (Generate Bulk)");
    onClose();
  }

  return (
    <div
      className="bm-drawer-backdrop no-print fixed inset-0 z-50 flex items-end justify-center bg-ink/60 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="E-way bill JSON export"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bm-modal-pop flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-canvas shadow-card sm:rounded-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-hair px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink">E-way bill JSON</h2>
            <p className="truncate text-xs text-muted">Invoice {bill.invoiceNo || "Draft"}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {/* Threshold read */}
          <p
            className={`rounded-xl border px-3 py-2 text-xs ${
              threshold.likely
                ? "border-accent/30 bg-accent-weak text-ink"
                : "border-hair bg-surface-2 text-muted"
            }`}
          >
            {threshold.note}
          </p>

          {/* Dispatch from */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">Dispatch from (your company)</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Place / City" value={from.place} onChange={(v) => setFrom({ ...from, place: v })} placeholder="e.g. Kotputli" />
              <Field label="PIN code" value={from.pincode} onChange={(v) => setFrom({ ...from, pincode: v.replace(/\D/g, "").slice(0, 6) })} placeholder="6 digits" />
            </div>
            <p className="text-[11px] text-faint">Remembered for next time. State: {stateName(profile.stateCode) || "— set in Settings"}.</p>
          </section>

          {/* Ship to */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">
              Ship to{bill.shipSameAsBill ? " (same as buyer)" : " (consignee)"}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Place / City" value={to.place} onChange={(v) => setTo({ ...to, place: v })} placeholder="delivery city" />
              <Field label="PIN code" value={to.pincode} onChange={(v) => setTo({ ...to, pincode: v.replace(/\D/g, "").slice(0, 6) })} placeholder="6 digits" />
            </div>
            <p className="text-[11px] text-faint">
              {delivery.name || "Buyer"} · {stateName(delivery.stateCode) || "state not set"}
            </p>
          </section>

          {/* Transport */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">Transport (optional — Part-B)</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted">Mode</span>
                <select value={transport.transMode} onChange={(e) => patchT({ transMode: e.target.value as EwayTransport["transMode"] })} className={fld}>
                  <option value="1">Road</option>
                  <option value="2">Rail</option>
                  <option value="3">Air</option>
                  <option value="4">Ship</option>
                </select>
              </label>
              <Field label="Approx distance (km)" value={transport.transDistance} onChange={(v) => patchT({ transDistance: v.replace(/\D/g, "") })} hint="0 = let the portal auto-calculate" />
              <Field label="Vehicle no." value={transport.vehicleNo} onChange={(v) => patchT({ vehicleNo: v })} placeholder="e.g. RJ14AB1234" />
              <Field label="Transporter GSTIN / ID" value={transport.transporterId} onChange={(v) => patchT({ transporterId: v })} placeholder="optional" />
            </div>
          </section>

          {/* Warnings */}
          {warnings.length > 0 && (
            <section className="space-y-1.5">
              {errors.length > 0 && (
                <p className="text-xs font-semibold text-neg">Fix these or the portal will reject the upload:</p>
              )}
              <ul className="space-y-1">
                {warnings.map((wn, i) => (
                  <li key={i} className={`flex gap-1.5 text-xs ${wn.tone === "error" ? "text-neg" : "text-muted"}`}>
                    <span aria-hidden="true">{wn.tone === "error" ? "✕" : "ℹ"}</span>
                    <span>{wn.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 space-y-2 border-t border-hair px-4 py-3 sm:px-5">
          <p className="text-[11px] leading-relaxed text-faint">
            Upload the file FREE at <span className="font-medium text-muted">ewaybillgst.gov.in → e-Waybill → Generate Bulk</span>.
            It validates each row and returns the 12-digit e-way bill number. If it flags a field, tell us.
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
            <Button variant="primary" size="sm" onClick={download} title={errors.length ? "You can still download, but fix the errors first" : undefined}>
              Download JSON
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
