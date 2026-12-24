import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { Label } from '@/components/ui/label.jsx';
import { Textarea } from '@/components/ui/textarea.jsx';
import { formatMonthKey } from '@/features/finance/lib/pay-summary.js';
import { formatCurrency } from '@/lib/currency.js';

function Figure({ label, value, tone = 'neutral' }) {
  return (
    <div className={`rounded-xl px-3 py-2 ${tone === 'gap' ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-900'}`}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-base font-bold">{value}</div>
    </div>
  );
}

/**
 * Closes a fund's month paid less than submitted, with the gap and a reason (stage 7 S7). The screen
 * offers it only when no rejected line is open; the server checks again.
 */
export default function HmoCloseGapDialog({ open, onOpenChange, providerName, monthKey, payment, onConfirm }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  const confirm = async () => {
    if (!reason.trim()) return;
    setSaving(true);
    try {
      await onConfirm(reason.trim());
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader className="text-right">
          <DialogTitle>{`סגירת החודש עם הפרש · ${providerName} · ${formatMonthKey(monthKey)}`}</DialogTitle>
          <DialogDescription>כל השורות שנדחו טופלו.</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-2">
          <Figure label="הוגש" value={formatCurrency(payment?.expected || 0)} />
          <Figure label="התקבל" value={formatCurrency(payment?.received || 0)} />
          <Figure label="הפרש" value={formatCurrency(payment?.gap || 0)} tone="gap" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="hmo-close-gap-reason">סיבה</Label>
          <Textarea id="hmo-close-gap-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} disabled={saving} />
        </div>

        <p className="text-xs text-slate-500">
          ההפרש נרשם עם הסיבה. זה לא משנה חיוב של אף לקוח, והתזכורת על החודש הזה נעצרת. אפשר לפתוח את החודש מחדש.
        </p>

        <DialogFooter className="gap-2 sm:justify-start">
          <Button type="button" onClick={confirm} disabled={saving || !reason.trim()}>
            {saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            סגירת החודש
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>ביטול</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
