import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import ConfirmDialog from '@/components/ui/ConfirmDialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.jsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.jsx';
import HmoPaymentDialog from '@/features/finance/components/HmoPaymentDialog.jsx';
import {
  describeAuthorization,
  describeLineNote,
  describePayment,
  describeStage,
  exportRows,
  GROUPINGS,
  groupLines,
  readyLineIds,
  stageTone,
} from '@/features/finance/lib/hmo-pipeline-view.js';
import { formatDayMonth, formatMonthKey } from '@/features/finance/lib/pay-summary.js';
import { isAdminOrOffice, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import { authenticatedFetch } from '@/lib/api-client.js';
import { formatCurrency } from '@/lib/currency.js';
import { toast } from '@/lib/toast.jsx';
import { useAuth } from '@/auth/AuthContext.jsx';
import { useOrg } from '@/org/OrgContext.jsx';

const GRID = 'grid grid-cols-[1.5rem_4rem_minmax(0,1fr)_6rem_5.5rem] items-center gap-2 md:grid-cols-[1.5rem_5rem_minmax(0,1fr)_9rem_8rem_6rem_7rem_2rem]';

const ROW_TONES = {
  ok: '',
  warning: 'bg-amber-50',
  alert: 'bg-red-50',
};

const STAGE_TEXT = {
  ok: 'text-emerald-700',
  warning: 'text-amber-800',
  alert: 'text-red-700',
};

const NOTE_TEXT = {
  warning: 'text-amber-800',
  alert: 'text-red-700',
};

async function downloadWorkbook(rows, fileName) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('הגשה', { views: [{ rightToLeft: true }] });
  const columns = Object.keys(rows[0] || {});
  sheet.columns = columns.map((key) => ({ header: key, key, width: Math.max(10, key.length + 4) }));
  rows.forEach((row) => sheet.addRow(row));
  sheet.getRow(1).font = { bold: true };
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function SummaryCard({ label, value, tone = 'neutral' }) {
  const toneClass = tone === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-900';
  return (
    <div className={`rounded-xl px-3 py-2.5 ${toneClass}`}>
      <div className={`text-xs ${tone === 'warning' ? 'text-amber-800' : 'text-slate-500'}`}>{label}</div>
      <div className="text-lg font-bold">{value}</div>
    </div>
  );
}

/**
 * The HMO pipeline (stage 7 S7): one fund's lessons of one service month, live. Ready lines are
 * marked submitted (one by one or all at once), the fund's payment is recorded for the month, and
 * a line changed after its submission is flagged. Nothing here is locked.
 */
export default function HmoPipelineWorkspace({ monthKey }) {
  const { session } = useAuth();
  const { activeOrg, activeOrgId } = useOrg();
  const canAct = isAdminOrOffice(normalizeMembershipRole(activeOrg?.membership?.role));

  const [providers, setProviders] = useState([]);
  const [providerId, setProviderId] = useState('');
  const [month, setMonth] = useState(null);
  const [loading, setLoading] = useState(false);
  const [grouping, setGrouping] = useState('student');
  const [selected, setSelected] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [voidLine, setVoidLine] = useState(null);
  const [paymentOpen, setPaymentOpen] = useState(false);

  useEffect(() => {
    if (!activeOrgId || !session) return;
    let cancelled = false;
    authenticatedFetch('settings/medical-providers', { session, params: { org_id: activeOrgId } })
      .then((payload) => {
        if (cancelled) return;
        const active = (payload?.providers || []).filter((provider) => provider?.is_active !== false);
        setProviders(active);
        setProviderId((current) => (active.some((provider) => provider.id === current) ? current : active[0]?.id || ''));
      })
      .catch((error) => {
        console.error('Failed to load the funds', error);
        toast.apiError(error, { fallback: 'טעינת הגורמים המממנים נכשלה.' });
      });
    return () => { cancelled = true; };
  }, [activeOrgId, session]);

  const loadMonth = useCallback(async () => {
    if (!activeOrgId || !providerId || !monthKey) {
      setMonth(null);
      return;
    }
    setLoading(true);
    try {
      const payload = await authenticatedFetch('billing', {
        session,
        params: { org_id: activeOrgId, view: 'hmo_month', hmo_provider_id: providerId, month: monthKey },
      });
      setMonth(payload || null);
      setSelected(new Set(readyLineIds(payload?.lines)));
    } catch (error) {
      console.error('Failed to load the HMO month', error);
      toast.apiError(error, { fallback: 'טעינת חודש הגורם המממן נכשלה.' });
      setMonth(null);
    } finally {
      setLoading(false);
    }
  }, [activeOrgId, monthKey, providerId, session]);

  useEffect(() => {
    void loadMonth();
  }, [loadMonth]);

  const lines = useMemo(() => month?.lines || [], [month]);
  const groups = useMemo(() => groupLines(lines, grouping), [lines, grouping]);
  const payment = describePayment(month?.payment);
  const providerName = month?.provider?.name || providers.find((provider) => provider.id === providerId)?.name || '';
  const selectedReady = readyLineIds(lines).filter((id) => selected.has(id));

  const toggle = (id) => setSelected((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const post = (body) => authenticatedFetch('billing', { session, method: 'POST', body: { org_id: activeOrgId, ...body } });

  const markSubmitted = async () => {
    if (selectedReady.length === 0) return;
    setSaving(true);
    try {
      const result = await post({
        action: 'mark_hmo_submitted', hmo_provider_id: providerId, month: monthKey, lesson_participant_ids: selectedReady,
      });
      const skipped = result?.skipped?.length || 0;
      toast.success(result?.submitted === 1 ? 'שורה אחת סומנה כהוגשה.' : `${result?.submitted || 0} שורות סומנו כהוגשו.`);
      if (skipped > 0) toast(skipped === 1 ? 'שורה אחת לא סומנה: היא כבר לא מוכנה להגשה.' : `${skipped} שורות לא סומנו: הן כבר לא מוכנות להגשה.`);
      await loadMonth();
    } catch (error) {
      toast.apiError(error, { fallback: 'הסימון כהוגש נכשל.' });
    } finally {
      setSaving(false);
    }
  };

  const confirmVoid = async () => {
    const line = voidLine;
    setVoidLine(null);
    if (!line?.submission?.id) return;
    try {
      await post({ action: 'void_hmo_submission', submission_id: line.submission.id });
      toast.success('סימון ההגשה בוטל.');
      await loadMonth();
    } catch (error) {
      toast.apiError(error, { fallback: 'ביטול סימון ההגשה נכשל.' });
    }
  };

  const exportMonth = async () => {
    const rows = exportRows(lines);
    if (rows.length === 0) {
      toast('אין שורות מוכנות או מוגשות לייצוא.');
      return;
    }
    try {
      await downloadWorkbook(rows, `${providerName || 'גורם מממן'} ${monthKey}.xlsx`);
    } catch (error) {
      console.error('Failed to export the HMO month', error);
      toast.apiError(error, { fallback: 'הייצוא לאקסל נכשל.' });
    }
  };

  if (providers.length === 0 && !loading) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
        לא הוגדרו גורמים מממנים פעילים. אפשר להוסיף אותם בהגדרות.
      </div>
    );
  }

  return (
    <div className="space-y-3" dir="rtl">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={providerId} onValueChange={setProviderId}>
          <SelectTrigger className="w-48" aria-label="גורם מממן"><SelectValue placeholder="גורם מממן" /></SelectTrigger>
          <SelectContent>
            {providers.map((provider) => (
              <SelectItem key={provider.id} value={provider.id}>{provider.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-slate-600">{`חודש שירות: ${formatMonthKey(monthKey)}`}</span>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
      </div>

      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <SummaryCard label="מוכן להגשה" value={`${month?.totals?.ready?.count || 0} · ${formatCurrency(month?.totals?.ready?.amount || 0)}`} />
          <SummaryCard label="הוגש" value={`${month?.totals?.submitted?.count || 0} · ${formatCurrency(month?.totals?.submitted?.amount || 0)}`} />
          <SummaryCard label="חריגים" value={month?.totals?.exceptions || 0} tone="warning" />
          <SummaryCard label="לא סומנו" value={month?.totals?.unmarked || 0} tone="warning" />
        </div>

        {payment && (
          <div className={`flex flex-wrap items-center gap-3 rounded-xl px-3 py-2 text-sm ${payment.tone === 'ok' ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>
            <span className="font-semibold">{payment.label}</span>
            <span className="text-xs">{payment.sums}</span>
            {month?.totals?.anomalies > 0 && (
              <span className="text-xs text-red-700">{month.totals.anomalies === 1 ? 'שורה אחת השתנתה אחרי ההגשה' : `${month.totals.anomalies} שורות השתנו אחרי ההגשה`}</span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          <span>קיבוץ:</span>
          {GROUPINGS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setGrouping(option.value)}
              className={`rounded-full px-3 py-1 ${grouping === option.value ? 'bg-indigo-50 font-semibold text-indigo-800' : 'border border-slate-200 hover:bg-slate-50'}`}
              aria-pressed={grouping === option.value}
            >
              {option.label}
            </button>
          ))}
          <span className="flex-1" />
          <Button type="button" variant="outline" size="sm" onClick={exportMonth}>ייצוא לאקסל</Button>
          {canAct && (
            <Button type="button" variant="outline" size="sm" onClick={() => setPaymentOpen(true)} disabled={!month}>
              {`התקבל מ${providerName}`}
            </Button>
          )}
          {canAct && readyLineIds(lines).length > 0 && (
            <Button type="button" size="sm" onClick={markSubmitted} disabled={saving || selectedReady.length === 0}>
              {saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {`סימון ${selectedReady.length} כהוגשו`}
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className={`${GRID} bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-500`}>
          <span />
          <span>תאריך</span>
          <span>{grouping === 'student' ? 'שירות' : 'שם'}</span>
          <span className="hidden md:block">מדריך</span>
          <span className="hidden md:block">אישור</span>
          <span>סכום</span>
          <span>מצב</span>
          <span className="hidden md:block" />
        </div>

        {groups.length === 0 && !loading && (
          <div className="px-4 py-8 text-center text-sm text-slate-500">אין שיעורים של הגורם המממן בחודש הזה.</div>
        )}

        {groups.map((group) => (
          <div key={group.key} className="border-t border-slate-200">
            <div className="px-4 pb-1 pt-2.5 text-sm font-bold text-slate-900">
              {group.title}
              <span className="ms-1 text-xs font-normal text-slate-500">{`· ${group.subtitle}`}</span>
            </div>
            {group.lines.map((line) => {
              const tone = stageTone(line);
              const note = describeLineNote(line);
              const isReady = line.stage === 'ready';
              return (
                <div key={line.lesson_participant_id} className={ROW_TONES[tone]} data-testid={`hmo-line-${line.lesson_participant_id}`}>
                  <div className={`${GRID} px-4 py-2 text-sm text-slate-900`}>
                    <Checkbox
                      checked={isReady && selected.has(line.lesson_participant_id)}
                      disabled={!isReady || !canAct}
                      onCheckedChange={() => toggle(line.lesson_participant_id)}
                      aria-label="בחירה להגשה"
                    />
                    <span>{formatDayMonth(line.lesson_date)}</span>
                    <span className="truncate">{grouping === 'student' ? line.service_name || '' : line.client_name}</span>
                    <span className="hidden truncate md:block">{line.instructor_name || ''}</span>
                    <span className="hidden text-slate-600 md:block">{describeAuthorization(line)}</span>
                    <span>{formatCurrency(line.claim_amount || 0)}</span>
                    <span className={`text-xs ${STAGE_TEXT[tone]}`}>
                      {line.stage === 'unmarked' ? (
                        <Link
                          to={`/calendar?date=${line.lesson_date}&lesson=${line.lesson_instance_id}`}
                          className="underline decoration-dotted"
                          title="סימון ביומן"
                        >
                          {describeStage(line)}
                        </Link>
                      ) : describeStage(line)}
                    </span>
                    <span className="hidden md:block">
                      {canAct && line.stage === 'submitted' && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="פעולות">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setVoidLine(line)}>ביטול סימון ההגשה</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </span>
                  </div>
                  {note && <div className={`px-4 pb-2 ps-[7.5rem] text-xs ${NOTE_TEXT[tone] || 'text-slate-600'}`}>{note}</div>}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={Boolean(voidLine)}
        onOpenChange={(open) => { if (!open) setVoidLine(null); }}
        onConfirm={confirmVoid}
        title="ביטול סימון ההגשה"
        description="השורה תחזור להיות מוכנה להגשה. אם היא כבר נשלחה לקופה, יש לעדכן את הקופה."
        confirmLabel="ביטול הסימון"
        destructive={false}
      />

      {month && (
        <HmoPaymentDialog
          open={paymentOpen}
          onOpenChange={setPaymentOpen}
          providerId={providerId}
          providerName={providerName}
          monthKey={monthKey}
          payment={month.payment}
          submittedCount={month?.totals?.submitted?.count || 0}
          onSaved={loadMonth}
        />
      )}
    </div>
  );
}
