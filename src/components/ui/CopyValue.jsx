import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { toast } from '@/lib/toast.jsx';

const COPIED_MS = 1500;

/**
 * A value that copies itself to the clipboard on a click, for pasting it into another system
 * (for example a fund's website). A check mark beside it confirms the copy for a moment.
 */
export default function CopyValue({ value, children, className = '' }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  if (!value) return null;

  const copy = async (event) => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    } catch (error) {
      console.error('Failed to copy a value to the clipboard', error);
      toast.apiError(error, { fallback: 'ההעתקה נכשלה.' });
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title="לחיצה מעתיקה"
      className={`inline-flex max-w-full items-center gap-1 rounded px-0.5 text-start tabular-nums hover:bg-slate-100 hover:underline hover:decoration-dotted focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 ${copied ? 'text-emerald-700' : ''} ${className}`}
    >
      <span className="truncate">{children ?? value}</span>
      {copied && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span className="sr-only" aria-live="polite">{copied ? 'הועתק' : ''}</span>
    </button>
  );
}
