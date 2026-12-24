import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Label } from '@/components/ui/label.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { authenticatedFetch } from '@/lib/api-client.js';
import { formatCurrency } from '@/lib/currency.js';
import { toast } from '@/lib/toast.jsx';
import { formatDateKey } from '@/lib/date-key-format.js';
import { returnsHmoSlot } from '@/features/finance/lib/wallet-statement.js';

const ABSENCE_OPTIONS = [
  { value: 'no_show', label: 'היעדרות' },
  { value: 'cancelled_student', label: 'ביטול מראש' },
];

/**
 * "לא לחייב על השיעור" (stage 7 S6): marks the lesson as an absence with a waiver and a reason.
 * It saves through the calendar attendance route, like the lesson dialog, so the attendance, the
 * instructor's pay and the bill change together. A waived absence pays the instructor nothing
 * (payroll PD4, PD20), so the dialog asks no pay question and says so.
 */
export default function NotChargeLessonDialog({ open, onOpenChange, line, clientName = '', session, orgId, onSaved }) {
  const [status, setStatus] = useState('no_show');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !line) return;
    setStatus(ABSENCE_OPTIONS.some((option) => option.value === line.participant_status) ? line.participant_status : 'no_show');
    setReason('');
    setError('');
  }, [line, open]);

  async function handleConfirm() {
    if (!reason.trim()) {
      setError('יש לכתוב סיבה.');
      return;
    }
    setSaving(true);
    try {
      await authenticatedFetch('calendar/attendance', {
        session,
        method: 'POST',
        body: {
          org_id: orgId,
          instance_id: line.lesson_instance_id,
          participant_id: line.id,
          participant_status: status,
          is_excused: true,
          reason: reason.trim(),
        },
      });
      toast.success('השיעור עודכן ללא חיוב.');
      onOpenChange(false);
      await onSaved?.();
    } catch (saveError) {
      toast.apiError(saveError, { fallback: 'שמירת השינוי נכשלה.' });
    } finally {
      setSaving(false);
    }
  }

  const amount = line ? -line.amount : 0;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader className="text-right">
          <DialogTitle>לא לחייב על השיעור</DialogTitle>
          <DialogDescription>
            {[clientName, line?.service_name, formatDateKey(line?.date), formatCurrency(amount)].filter(Boolean).join(' · ')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">מה קרה</div>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="מה קרה">
              {ABSENCE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={status === option.value}
                  onClick={() => setStatus(option.value)}
                  className={`rounded-full border px-3.5 py-2 text-sm ${status === option.value
                    ? 'border-indigo-600 bg-indigo-50 font-semibold text-indigo-800'
                    : 'border-slate-300 bg-white text-slate-700'}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="not-charge-reason">סיבה (חובה)</Label>
            <Input
              id="not-charge-reason"
              value={reason}
              onChange={(event) => { setReason(event.target.value); setError(''); }}
              placeholder="למשל: מחלה, הודעה בבוקר"
            />
            {error ? <p className="text-xs text-red-600">{error}</p> : null}
          </div>

          <div className="rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-700">
            השיעור יישאר ברשימה עם {formatCurrency(0)}, והיתרה תעלה ב-{formatCurrency(amount)}.
            {returnsHmoSlot(line) ? (
              <span className="block text-xs text-slate-500">שיעור בכיסוי קופה: גם הניצול מהאישור יחזור.</span>
            ) : null}
            <span className="block text-xs text-slate-500">
              {line?.instructor_name ? `ללא שכר ל${line.instructor_name} על השיעור.` : 'ללא שכר על השיעור.'}
            </span>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-start">
          <Button type="button" onClick={handleConfirm} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            אישור
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>ביטול</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
