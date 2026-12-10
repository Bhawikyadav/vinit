"use client";

// A plain HSN/SAC text input with a native type-ahead list of common fire-safety
// codes (from hsnSuggestions). The user can still type any code freely — the list
// is only a shortcut. Picking a suggestion fills the CODE only; it never touches
// the GST rate (the user confirms that). Each instance gets its own <datalist> id
// so there are no duplicate ids on the page.

import { useId } from "react";
import { HSN_SUGGESTIONS } from "@/lib/hsnSuggestions";

export default function HsnInput({
  label = "HSN/SAC",
  value,
  onChange,
  inputClassName,
  placeholder = "Code — or type to search",
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  inputClassName: string;
  placeholder?: string;
}) {
  const listId = useId();
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input
        list={listId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`font-mono ${inputClassName}`}
      />
      <datalist id={listId}>
        {HSN_SUGGESTIONS.map((h) => (
          <option key={h.code} value={h.code}>
            {h.description}
          </option>
        ))}
      </datalist>
    </label>
  );
}
