import React, { useRef } from 'react';
import { Loader2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatCurrency } from '@/lib/currency.js';

function formatDisplayDate(value) {
  if (!value) return '—';
  try {
    return new Intl.DateTimeFormat('he-IL', {
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

/**
 * The confirmation before a payment or a manual adjustment is saved to the client's wallet.
 * A saved row is never deleted: cancelling it writes a linked reversal, and the row stays marked
 * as cancelled.
 *
 * @param {{
 *   open: boolean,
 *   onOpenChange: (open: boolean) => void,
 *   onConfirm: () => void,
 *   saving?: boolean,
 *   entry?: {
 *     type: 'credit' | 'debit',
 *     amount: number,        // agorot integer
 *     accountName?: string,
 *     effectiveAt?: string,
 *     notes?: string,
 *   } | null,
 * }} props
 */
export default function ConfirmLedgerEntryDialog({
  open,
  onOpenChange,
  onConfirm,
  saving = false,
  entry = null,
}) {
  const confirmButtonRef = useRef(null);

  if (!entry) return null;

  const isDebit = entry.type === 'debit';

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        className="max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          confirmButtonRef.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{isDebit ? 'אישור התאמה ידנית' : 'אישור רישום תשלום'}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-start">

              <div className="rounded-xl border border-border bg-slate-50 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    variant="outline"
                    className={isDebit
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'}
                  >
                    {isDebit ? 'התאמה ידנית' : 'תשלום'}
                  </Badge>
                  <span className={`text-xl font-bold ${isDebit ? 'text-red-700' : 'text-emerald-700'}`}>
                    {isDebit ? '-' : '+'}{formatCurrency(entry.amount)}
                  </span>
                </div>

                {entry.accountName ? (
                  <div className="text-sm text-zinc-700">
                    <span className="text-muted-foreground">לקוח: </span>
                    {entry.accountName}
                  </div>
                ) : null}

                {entry.effectiveAt ? (
                  <div className="text-sm text-zinc-700">
                    <span className="text-muted-foreground">תאריך: </span>
                    {formatDisplayDate(entry.effectiveAt)}
                  </div>
                ) : null}

                {entry.notes ? (
                  <div className="text-sm text-zinc-700">
                    <span className="text-muted-foreground">הערות: </span>
                    {entry.notes}
                  </div>
                ) : null}
              </div>

              <p className="text-xs text-muted-foreground">
                {isDebit
                  ? 'לתיקון טעות: ״ביטול ההתאמה״ בתפריט השורה. השורה נשארת ברשימה, מסומנת כמבוטלת.'
                  : 'לתיקון טעות: ״ביטול התשלום״ בתפריט השורה. השורה נשארת ברשימה, מסומנת כמבוטלת.'}
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <AlertDialogFooter className="flex-row-reverse gap-2">
          <Button
            ref={confirmButtonRef}
            type="button"
            variant={isDebit ? 'destructive' : 'default'}
            onClick={onConfirm}
            disabled={saving}
          >
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {isDebit ? 'שמירת ההתאמה' : 'שמירת התשלום'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            ביטול
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
