"use client";

// A small "Fetch details" action shown under a GSTIN field. When the GSTIN is a
// valid number, it calls our /api/gstin proxy and hands the result back to the
// parent to fill into its own fields. It owns only its button + a one-line
// status; the parent decides what to do with the details (bill-to vs customer
// map differently). Fail-soft throughout: if the lookup isn't set up or is down,
// it just says so and the form stays manual.

import { useEffect, useState } from "react";
import { isValidGstin } from "@/lib/customer";
import { fetchGstinDetails, type GstinDetails } from "@/lib/gstinLookup";

export default function GstinLookupButton({
  gstin,
  onResult,
}: {
  gstin: string;
  onResult: (d: GstinDetails) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "pos" | "neg" | "muted"; text: string } | null>(null);

  const valid = isValidGstin(gstin);

  // Drop a stale success/error line as soon as the GSTIN is edited, so the
  // status always reflects the number currently in the field.
  useEffect(() => {
    setMsg(null);
  }, [gstin]);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetchGstinDetails(gstin);
      if (r.ok) {
        onResult(r.data);
        const name = r.data.tradeName || r.data.legalName;
        setMsg({
          tone: "pos",
          text: `✓ Filled: ${name}${r.data.status ? ` · ${r.data.status}` : ""}`,
        });
      } else if (r.code === "not_configured") {
        setMsg({ tone: "muted", text: r.message });
      } else {
        setMsg({ tone: "neg", text: r.message });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <button
        type="button"
        onClick={run}
        disabled={!valid || busy}
        aria-busy={busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-2.5 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:border-hair disabled:bg-surface-2 disabled:text-faint"
        title={valid ? "Look up name & address from the GST network" : "Enter a valid 15-character GSTIN first"}
      >
        {busy && (
          <span
            aria-hidden
            className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
          />
        )}
        {busy ? "Fetching…" : "Fetch GST details"}
      </button>
      {!valid && !busy && (
        <span className="text-[11px] leading-tight text-faint">
          Enter a valid 15-digit GSTIN to enable
        </span>
      )}
      {msg && (
        <span
          role={msg.tone === "neg" ? "alert" : undefined}
          className={`text-[11px] font-medium leading-tight ${
            msg.tone === "pos" ? "text-pos" : msg.tone === "neg" ? "text-neg" : "text-faint"
          }`}
        >
          {msg.tone === "neg" ? `✕ ${msg.text}` : msg.text}
        </span>
      )}
    </div>
  );
}
