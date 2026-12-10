"use client";

// A helper PIN-code input. It isn't stored anywhere — it exists only to resolve a
// 6-digit PIN into a district + state and hand that back to the parent, which
// fills the real fields (State dropdown, and optionally the address). Looks up
// automatically once 6 digits are entered. Fully fail-soft: a miss just shows a
// quiet "not found" and changes nothing.

import { useState } from "react";
import { lookupPincode, type PincodeResult } from "@/lib/pincode";

export default function PincodeField({
  onResolved,
  inputClassName,
  label = "PIN code",
}: {
  onResolved: (r: PincodeResult) => void;
  inputClassName: string;
  label?: string;
}) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<{ tone: "pos" | "neg"; text: string } | null>(null);

  async function onChange(v: string) {
    const digits = v.replace(/\D/g, "").slice(0, 6);
    setPin(digits);
    setHint(null);
    if (digits.length !== 6) return;
    setBusy(true);
    const r = await lookupPincode(digits);
    setBusy(false);
    if (r) {
      onResolved(r);
      setHint({ tone: "pos", text: `✓ ${[r.district, r.state].filter(Boolean).join(", ")}` });
    } else {
      setHint({ tone: "neg", text: "PIN not found" });
    }
  }

  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input
        type="text"
        inputMode="numeric"
        value={pin}
        onChange={(e) => onChange(e.target.value)}
        placeholder="6 digits → fills state"
        className={inputClassName}
      />
      <span
        className={`mt-1 block text-[11px] leading-tight ${
          hint ? (hint.tone === "pos" ? "text-pos" : "text-neg") : "text-faint"
        }`}
      >
        {busy ? "Looking up…" : hint ? hint.text : "Type a PIN to auto-fill the state"}
      </span>
    </label>
  );
}
