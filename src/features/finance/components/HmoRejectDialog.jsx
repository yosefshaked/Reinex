import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Label } from '@/components/ui/label.jsx';
import { formatLineDate } from '@/features/finance/lib/wallet-statement.js';
import { formatCurrency } from '@/lib/currency.js';

function ChargeOption({ value, current, onSelect, title, amount, hint, disabled }) {
  const selected = value === current;
  return (
    <button
      type="button"
      onClick={() => onSelect(value)}
      disabled={disabled}
      aria-pressed={selected}
      className={`w-full rounded-xl border px-3 py-2.5 text-start ${selected ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:bg-slate-50'}`}
    >
      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <span>{title}</span>
        {amount !== null && amount !== undefined && <span>{`· ${formatCurrency(amount)}`}</span>}
      </div>
      <div className="text-xs text-slate-500">{hint}</div>
    </button>
  );
}

/**
 * "נדחה ע"י הקופה" on a submitted line (stage 7 S7, owner decisions 2026-12-16): an optional reason,
 * and what the client pays for the lesson, the copay by default or the regular price. The line leaves
 * the expected amount and frees its slot; it is submitted again or closed afterwards.
 */
export default function HmoRejectDialog({ open, onOpenChange, line, providerName, onConfirm }) {
  const [reason, setReason] = useState('');
  const [clientCharge, setClientCharge] = useState('copay');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setClientCharge('copay');
  }, [open]);

  const confirm = async () => {
    setSaving(true);
    try {
      await onConfirm({ reason: reason.trim(), clientCharge });
    } finally {
      setSaving(false);
    }
  };

  const reference = line?.authorization_reference ? ` #${line.authorization_reference}` : '';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader className="text-right">
          <DialogTitle>{`נדחה ע"י ${providerName || 'הקופה'}`}</DialogTitle>
          <DialogDescription>
            {[line?.client_name, formatLineDate(line?.lesson_date), line?.service_name, formatCurrency(line?.claim_amount || 0)].filter(Boolean).join(' · ')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="hmo-reject-reason">סיבה (לא חובה)</Label>
          <Input id="hmo-reject-reason" value={reason} onChange={(event) => setReason(event.target.value)} disabled={saving} />
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-slate-900">מה הלקוח משלם על השיעור?</div>
          <ChargeOption
            value="copay"
            current={clientCharge}
            onSelect={setClientCharge}
            title="השתתפות עצמית"
            amount={line?.copay_amount}
            hint="כמו עד עכשיו"
            disabled={saving}
          />
          <ChargeOption
            value="full"
            current={clientCharge}
            onSelect={setClientCharge}
            title="חיוב מלא"
            amount={line?.regular_amount}
            hint="המחיר הרגיל, למשל כשהשיעור הוגש בטעות במקום לחייב את הלקוח בלבד"
            disabled={saving}
          />
        </div>

        <p className="text-xs text-slate-500">
          {`השורה יוצאת מהסכום הצפוי מהקופה, והמקום שלה באישור${reference} מתפנה. אחר כך היא מוגשת מחדש או נסגרת.`}
        </p>

        <DialogFooter className="gap-2 sm:justify-start">
          <Button type="button" onClick={confirm} disabled={saving}>
            {saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            סימון כנדחה
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>ביטול</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
