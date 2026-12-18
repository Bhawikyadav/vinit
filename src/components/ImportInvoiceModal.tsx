"use client";

// Import-invoice dialog (Reader A). The user drops/picks a PDF; we read its
// embedded text IN THE BROWSER (nothing is uploaded anywhere), show what we could
// confidently detect, and — on confirm — hand the detected result back to the
// editor to pre-fill a new invoice. A field we couldn't read is simply left out,
// so the editor keeps it blank. Everything is fail-soft: a scan/unreadable PDF
// just tells the user to fill it in by hand.

import { useEffect, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import { importInvoiceFile, type ImportResult } from "@/lib/invoiceImport";

type Phase = "pick" | "reading" | "done" | "error";

export default function ImportInvoiceModal({
  ownGstin,
  onImported,
  onClose,
}: {
  ownGstin: string;
  onImported: (r: ImportResult) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("pick");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [readingMsg, setReadingMsg] = useState("Reading…");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
    const isImage =
      file.type.startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif|heic|heif)$/i.test(file.name);
    if (!isPdf && !isImage) {
      setError("Please choose a PDF or an image (photo/scan) of an invoice.");
      setPhase("error");
      return;
    }
    setError("");
    setReadingMsg(
      isPdf ? "Reading the PDF…" : "Reading the image (OCR)… this can take several seconds.",
    );
    setPhase("reading");
    try {
      const r = await importInvoiceFile(file, ownGstin);
      setResult(r);
      setPhase("done");
    } catch {
      setError(
        "Couldn't read that file. If it's a blurry photo, try a sharper one — or enter the invoice by hand.",
      );
      setPhase("error");
    }
  }

  const confirm = () => {
    if (result) onImported(result);
    onClose();
  };

  return (
    <div
      className="bm-modal-in no-print fixed inset-0 z-50 flex items-end justify-center bg-ink/60 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import an invoice from a PDF or photo"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-card sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Import an invoice</h2>
            <p className="mt-0.5 text-xs text-muted">
              Reads a PDF or a photo on your device — nothing is uploaded. We fill the fields
              we recognise and leave the rest blank for you.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 text-muted hover:bg-surface-2 hover:text-ink"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {/* ---- Pick / drop ---- */}
        {(phase === "pick" || phase === "error") && (
          <>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                handleFile(e.dataTransfer.files?.[0]);
              }}
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors ${
                dragging ? "border-accent bg-accent-weak" : "border-hair bg-surface-2 hover:border-accent"
              }`}
            >
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-muted">
                <path d="M12 16V4m0 0L8 8m4-4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3" strokeLinecap="round" />
              </svg>
              <span className="text-sm font-medium text-ink">Drop a PDF or photo here, or click to choose</span>
              <span className="text-[11px] text-faint">A PDF invoice, or a clear photo / scan of a paper bill</span>
            </button>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf,image/*"
              className="hidden"
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            {phase === "error" && <p className="mt-3 text-sm text-neg">{error}</p>}
          </>
        )}

        {/* ---- Reading ---- */}
        {phase === "reading" && (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-hair border-t-accent" aria-hidden />
            <p className="text-sm text-muted">{readingMsg}</p>
          </div>
        )}

        {/* ---- Done: show what we detected ---- */}
        {phase === "done" && result && (
          <div className="space-y-4">
            <p className="truncate text-xs text-faint" title={result.sourceName}>
              From <span className="font-medium text-muted">{result.sourceName}</span>
            </p>

            {result.filled.length > 0 ? (
              <div className="rounded-xl border border-hair bg-surface-2 p-3">
                <p className="mb-2 text-xs font-semibold text-ink">Detected — these will be filled in:</p>
                <ul className="space-y-1">
                  {result.filled.map((f, i) => (
                    <li key={i} className="flex items-start gap-1.5 text-sm text-ink">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" className="mt-0.5 shrink-0 text-pos">
                        <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="rounded-xl border border-hair bg-surface-2 p-3 text-sm text-muted">
                Couldn&apos;t confidently read any fields from this PDF. You can still open a
                blank invoice and fill it in.
              </div>
            )}

            {result.warnings.length > 0 && (
              <ul className="space-y-1.5">
                {result.warnings.map((w, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-muted">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mt-0.5 shrink-0 text-warn">
                      <path d="M12 9v4m0 4h.01M10.3 3.9l-8 14A2 2 0 004 21h16a2 2 0 001.7-3.1l-8-14a2 2 0 00-3.4 0z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            )}

            <p className="text-[11px] text-faint">
              Always check every field before saving — an imported value can be wrong.
            </p>
          </div>
        )}

        {/* ---- Footer actions ---- */}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          {phase === "done" && (
            <Button variant="primary" size="sm" onClick={confirm}>
              {result && result.filled.length > 0 ? "Open in editor" : "Open blank invoice"}
            </Button>
          )}
          {phase === "error" && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setPhase("pick");
                setError("");
              }}
            >
              Try another file
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
