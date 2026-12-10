"use client";

// A small "Fetch details" action shown under a GSTIN field. When the GSTIN is a
// valid number, it calls our /api/gstin proxy and hands the result back to the
// parent to fill into its own fields. It owns only its button + a one-line
// status; the parent decides what to do with the details (bill-to vs customer
// map differently). Fail-soft throughout: if the lookup isn't set up or is down,
// it just says so and the form stays manual.

import { useState } from "react";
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
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        onClick={run}
        disabled={!valid || busy}
        className="text-[11px] font-semibold text-accent hover:underline disabled:cursor-not-allowed disabled:text-faint disabled:no-underline"
        title={valid ? "Look up name & address from the GST network" : "Enter a valid 15-character GSTIN first"}
      >
        {busy ? "Fetching…" : "Fetch GST details"}
      </button>
      {msg && (
        <span
          className={`text-[11px] leading-tight ${
            msg.tone === "pos" ? "text-pos" : msg.tone === "neg" ? "text-neg" : "text-faint"
          }`}
        >
          {msg.text}
        </span>
      )}
    </div>
  );
}
