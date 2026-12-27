import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import ConfirmDialog from '@/components/ui/ConfirmDialog.jsx';
import CopyValue from '@/components/ui/CopyValue.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.jsx';
import { Label } from '@/components/ui/label.jsx';
import { Textarea } from '@/components/ui/textarea.jsx';
import LoadFailedNotice from '@/components/ui/LoadFailedNotice.jsx';
import HmoCloseGapDialog from '@/features/finance/components/HmoCloseGapDialog.jsx';
import HmoFundsRail from '@/features/finance/components/HmoFundsRail.jsx';
import HmoOpenMonths from '@/features/finance/components/HmoOpenMonths.jsx';
import HmoPaymentDialog from '@/features/finance/components/HmoPaymentDialog.jsx';
import HmoRejectDialog from '@/features/finance/components/HmoRejectDialog.jsx';
import {
  defaultFilter,
  describeAuthorizationSlot,
  describeCloseGapWait,
  describeLineNote,
  describeNextStep,
  describeRejection,
  describeResubmitBlock,
  describeStage,
  describeStepDetail,
  describeTableHint,
  buildClaimSheets,
  exportRows,
  filterCounts,
  filterLines,
  GROUPINGS,
  LINE_FILTERS,
  readyLineIds,
  sortLines,
  stageTone,
  STEP_TITLES,
} from '@/features/finance/lib/hmo-pipeline-view.js';
import { formatDayMonth, formatMonthKey } from '@/features/finance/lib/pay-summary.js';
import { downloadExcel } from '@/lib/excel-download.js';
import { isAdminOrOffice, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import { useHmoOpenMonths } from '@/features/finance/hooks/useHmoOpenMonths.js';
import { authenticatedFetch } from '@/lib/api-client.js';
import { currentMonthKey } from '@/lib/local-time.js';
import { formatCurrency } from '@/lib/currency.js';
import { toast } from '@/lib/toast.jsx';
import { useAuth } from '@/auth/AuthContext.jsx';
import { useOrg } from '@/org/OrgContext.jsx';

const COLUMNS = 'items-center gap-2 md:grid-cols-[1.5rem_3.5rem_minmax(0,1fr)_6rem_6.5rem_5rem_5.5rem_2.5rem] 2xl:grid-cols-[1.5rem_3.5rem_minmax(0,1fr)_6rem_7rem_6.5rem_5rem_5.5rem_2.5rem]';
// On a phone a line takes two rows: date and student, then amount and stage; the menu sits beside both.
const GRID = `grid grid-cols-[1.5rem_4.5rem_minmax(0,1fr)_2.5rem] ${COLUMNS}`;

const ROW_TONES = {
  ok: '',
  muted: 'bg-slate-50',
  warning: 'bg-amber-50',
  alert: 'bg-red-50',
};

const STAGE_TEXT = {
  ok: 'text-emerald-700',
  muted: 'text-slate-500',
  warning: 'text-amber-800',
  alert: 'text-red-700',
};

const NOTE_TEXT = {
  warning: 'text-amber-800',
  alert: 'text-red-700',
};

const STEP_BOX = {
  done: 'border border-emerald-200 bg-emerald-50',
  current: 'border-2 border-indigo-600 bg-indigo-50',
  todo: 'border border-slate-200 bg-slate-50',
};

const STEP_TITLE = {
  done: 'text-emerald-700',
  current: 'font-bold text-indigo-800',
  todo: 'text-slate-500',
};

const REJECTION_ERRORS = {
  quota_used: 'האישור נוצל במלואו.',
  already_active: 'השיעור כבר מוגש.',
  authorization_inactive: 'אין אישור פעיל בתאריך השיעור.',
  not_open: 'השורה כבר טופלה.',
};

/** A rejected line closed without a new submission: an optional note. */
function CloseRejectionDialog({ open, onOpenChange, line, onConfirm }) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setNote('');
  }, [open]);
  const confirm = async () => {
    setSaving(true);
    try {
      await onConfirm(note.trim());
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader className="text-right">
          <DialogTitle>סגירה ללא הגשה</DialogTitle>
          <DialogDescription>
            {`${line?.client_name || ''} · ${formatDayMonth(line?.lesson_date)}. השורה נשארת לא משולמת, והלקוח ממשיך לשלם כפי שנבחר.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="hmo-close-rejection-note">הערה (לא חובה)</Label>
          <Textarea id="hmo-close-rejection-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} disabled={saving} />
        </div>
        <DialogFooter className="gap-2 sm:justify-start">
          <Button type="button" onClick={confirm} disabled={saving}>
            {saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            סגירה
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>ביטול</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The authorization cell: the reference copies on a click (without the "#"), then the slot. */
function AuthorizationCell({ line }) {
  const reference = line.authorization_reference || '';
  const slot = describeAuthorizationSlot(line);
  return (
    <span className="hidden min-w-0 items-center gap-1 text-slate-600 md:flex">
      {reference && <CopyValue value={reference}>{`#${reference}`}</CopyValue>}
      {reference && slot && <span aria-hidden="true">·</span>}
      {slot && <span className="shrink-0">{slot}</span>}
      {!reference && !slot && '—'}
    </span>
  );
}

function StepsBar({ month }) {
  const steps = month?.progress?.steps || [];
  if (steps.length === 0) return null;
  return (
    <ol className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="התקדמות החודש">
      {steps.map((step, index) => (
        <li key={step.key} className={`rounded-xl px-3 py-2 ${STEP_BOX[step.status]}`} aria-current={step.status === 'current' ? 'step' : undefined}>
          <div className={`text-xs ${STEP_TITLE[step.status]}`}>{`${index + 1} · ${STEP_TITLES[step.key]}${step.status === 'done' ? ' ✓' : ''}`}</div>
          <div className="mt-0.5 text-xs text-slate-700">{describeStepDetail(step.key, month)}</div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The HMO pipeline (stage 7 S7). On the side, every fund of the month with its progress, ordered by
 * what needs the office; in the panel, the chosen fund's month: four steps, the one next step, and
 * the lines filtered on what needs attention. Ready lines are marked submitted, a submitted line can
 * be marked rejected by the fund, and a rejected line is submitted again or closed. The fund's payment
 * is recorded for the month, and a month paid less is closed with its gap once no rejected line is open.
 */
export default function HmoPipelineWorkspace({ monthKey, onMonthChange, onChargesChanged }) {
  const { session } = useAuth();
  const { activeOrg, activeOrgId } = useOrg();
  const membershipRole = normalizeMembershipRole(activeOrg?.membership?.role);
  // Office reads the funds; the actions are admin and owner only, as api/billing accepts them.
  const canView = isAdminOrOffice(membershipRole);
  const canAct = isAdminOrOffice(membershipRole);

  const [funds, setFunds] = useState(null);
  const [fundsLoading, setFundsLoading] = useState(false);
  const [fundsError, setFundsError] = useState(null);
  const [providerId, setProviderId] = useState('');
  const [month, setMonth] = useState(null);
  const [monthError, setMonthError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [grouping, setGrouping] = useState('student');
  const [filter, setFilter] = useState('attention');
  const [selected, setSelected] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [voidLine, setVoidLine] = useState(null);
  const [rejectLine, setRejectLine] = useState(null);
  const [closeLine, setCloseLine] = useState(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [closeGapOpen, setCloseGapOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const filterKey = useRef('');
  const openMonths = useHmoOpenMonths({ session, orgId: activeOrgId, enabled: canView });

  // Only the latest request of each kind is applied: a slow answer for the month or fund left a
  // moment ago must not replace the one on screen.
  const fundsRequest = useRef(0);
  const monthRequest = useRef(0);
  // A fund picked from the open months may be disabled: the funds of the month list active funds
  // only, so the picked fund is kept rather than replaced by the first of the list.
  const pinnedProviderId = useRef('');

  const loadFunds = useCallback(async () => {
    if (!activeOrgId || !session || !monthKey) return;
    const requestId = ++fundsRequest.current;
    setFundsLoading(true);
    setFundsError(null);
    try {
      const payload = await authenticatedFetch('billing', { session, params: { org_id: activeOrgId, view: 'hmo_funds', month: monthKey } });
      if (requestId !== fundsRequest.current) return;
      setFunds({ ...payload, monthKey });
      const list = payload?.funds || [];
      setProviderId((current) => {
        if (current && current === pinnedProviderId.current) return current;
        return list.some((fund) => fund.provider.id === current) ? current : list[0]?.provider.id || '';
      });
    } catch (error) {
      if (requestId !== fundsRequest.current) return;
      console.error('Failed to load the funds of the month', error);
      setFundsError(error);
      setFunds(null);
    } finally {
      if (requestId === fundsRequest.current) setFundsLoading(false);
    }
  }, [activeOrgId, monthKey, session]);

  const loadMonth = useCallback(async () => {
    const requestId = ++monthRequest.current;
    setMonthError(null);
    if (!activeOrgId || !providerId || !monthKey) {
      setMonth(null);
      setLoading(false);
      return;
    }
    // Another fund or month: the old one leaves the screen at once, so no action (a payment, a
    // submission) can be taken on it while the new one loads. A reload of the same month keeps it.
    setMonth((current) => (current?.provider?.id === providerId && current?.month === monthKey ? current : null));
    setLoading(true);
    try {
      const payload = await authenticatedFetch('billing', {
        session,
        params: { org_id: activeOrgId, view: 'hmo_month', hmo_provider_id: providerId, month: monthKey },
      });
      if (requestId !== monthRequest.current) return;
      setMonth(payload || null);
      setSelected(new Set(readyLineIds(payload?.lines)));
      // A fund's month opens on what needs attention; an action inside it keeps the chosen filter.
      const key = `${providerId}:${monthKey}`;
      if (filterKey.current !== key) {
        filterKey.current = key;
        setFilter(defaultFilter(payload?.lines));
      }
    } catch (error) {
      if (requestId !== monthRequest.current) return;
      console.error('Failed to load the HMO month', error);
      setMonthError(error);
      setMonth(null);
    } finally {
      if (requestId === monthRequest.current) setLoading(false);
    }
  }, [activeOrgId, monthKey, providerId, session]);

  useEffect(() => {
    void loadFunds();
  }, [loadFunds]);

  useEffect(() => {
    void loadMonth();
  }, [loadMonth]);

  // An action in a month before this one may change what is open there; this month's never does.
  const reloadOpenMonths = openMonths.reload;
  const reload = useCallback(async () => {
    // A rejected or closed line changes what the client pays, so the client balances reload as well.
    onChargesChanged?.();
    await Promise.all([loadMonth(), loadFunds()]);
    if (monthKey < currentMonthKey()) void reloadOpenMonths();
  }, [loadFunds, loadMonth, monthKey, onChargesChanged, reloadOpenMonths]);

  const pickOpenMonth = (fundId, month) => {
    pinnedProviderId.current = fundId;
    setProviderId(fundId);
    if (month !== monthKey) onMonthChange?.(month);
  };

  const selectFund = (fundId) => {
    pinnedProviderId.current = '';
    setProviderId(fundId);
  };

  const lines = useMemo(() => month?.lines || [], [month]);
  const visibleLines = useMemo(() => filterLines(lines, filter), [filter, lines]);
  const rows = useMemo(() => sortLines(visibleLines, grouping), [visibleLines, grouping]);
  const tableHint = describeTableHint(month, filter);
  const counts = filterCounts(lines);
  const nextStep = describeNextStep(month);
  const closeGapWait = describeCloseGapWait(month);
  // The funds of the month left a moment ago are not listed under this month's title.
  const monthFunds = funds?.monthKey === monthKey ? funds : null;
  const providerName = month?.provider?.name || funds?.funds?.find((fund) => fund.provider.id === providerId)?.provider.name || '';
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
      await reload();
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
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'ביטול סימון ההגשה נכשל.' });
    }
  };

  const confirmReject = async ({ reason, clientCharge }) => {
    const line = rejectLine;
    if (!line?.submission?.id) return;
    try {
      await post({ action: 'reject_hmo_submission', submission_id: line.submission.id, reason, client_charge: clientCharge });
      toast.success('השורה סומנה כנדחתה.');
      setRejectLine(null);
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'סימון השורה כנדחתה נכשל.' });
    }
  };

  const resubmit = async (line) => {
    setSaving(true);
    try {
      await post({ action: 'resubmit_hmo_line', hmo_provider_id: providerId, month: monthKey, submission_id: line.rejection.id });
      toast.success('השורה הוגשה מחדש.');
      await reload();
    } catch (error) {
      const reason = (error?.data?.reasons || [])[0];
      toast.apiError(error, { fallback: REJECTION_ERRORS[reason] ? `ההגשה מחדש נכשלה: ${REJECTION_ERRORS[reason]}` : 'ההגשה מחדש נכשלה.' });
      await reload();
    } finally {
      setSaving(false);
    }
  };

  const confirmCloseRejection = async (note) => {
    const line = closeLine;
    if (!line?.rejection?.id) return;
    try {
      await post({ action: 'close_hmo_rejection', submission_id: line.rejection.id, note });
      toast.success('השורה נסגרה ללא הגשה.');
      setCloseLine(null);
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'סגירת השורה נכשלה.' });
    }
  };

  const setRejectionCharge = async (line, clientCharge) => {
    try {
      await post({ action: 'set_hmo_rejection_charge', submission_id: line.rejection.id, client_charge: clientCharge });
      toast.success(clientCharge === 'full' ? 'הלקוח יחויב במחיר המלא.' : 'הלקוח ישלם השתתפות עצמית.');
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'שינוי החיוב נכשל.' });
    }
  };

  const confirmCloseGap = async (reason) => {
    try {
      await post({ action: 'close_hmo_month', hmo_provider_id: providerId, month: monthKey, reason });
      toast.success('החודש נסגר עם הפרש.');
      setCloseGapOpen(false);
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'סגירת החודש נכשלה.' });
      await reload();
    }
  };

  const confirmReopen = async () => {
    setReopenOpen(false);
    const closureId = month?.payment?.closure?.id;
    if (!closureId) return;
    try {
      await post({ action: 'reopen_hmo_month', closure_id: closureId });
      toast.success('החודש נפתח מחדש.');
      await reload();
    } catch (error) {
      toast.apiError(error, { fallback: 'פתיחת החודש מחדש נכשלה.' });
    }
  };

  const runNextStep = () => {
    if (!nextStep?.action) return;
    if (nextStep.action === 'submit') void markSubmitted();
    else if (nextStep.action === 'payment') setPaymentOpen(true);
    else if (nextStep.action === 'show_rejected') setFilter('rejected');
    else setFilter('attention');
  };

  const exportMonth = async () => {
    const rows = exportRows(lines);
    if (rows.length === 0) {
      toast('אין שורות מוכנות או מוגשות לייצוא.');
      return;
    }
    try {
      await downloadExcel(buildClaimSheets(rows), `${providerName || 'גורם מממן'} ${monthKey}.xlsx`);
      toast.success('הקובץ ירד למחשב.');
    } catch (error) {
      console.error('Failed to export the HMO month', error);
      toast.apiError(error, { fallback: 'הייצוא לאקסל נכשל.' });
    }
  };

  const filterOptions = filter === 'rejected'
    ? [...LINE_FILTERS, { value: 'rejected', label: 'נדחו' }]
    : LINE_FILTERS;

  return (
    <div className="flex flex-col gap-3 lg:flex-row" dir="rtl">
      <HmoFundsRail
        funds={monthFunds?.funds || []}
        withoutLessons={monthFunds?.without_lessons || []}
        selectedId={providerId}
        onSelect={selectFund}
        monthLabel={formatMonthKey(monthKey)}
        loading={fundsLoading || (!monthFunds && !fundsError)}
        failed={Boolean(fundsError)}
        error={fundsError}
        onRetry={loadFunds}
      >
        {canView && (
          <HmoOpenMonths
            candidates={openMonths.candidates}
            results={openMonths.results}
            candidatesFailed={openMonths.candidatesFailed}
            onRetry={openMonths.retryFailed}
            onPickMonth={pickOpenMonth}
          />
        )}
      </HmoFundsRail>

      <div className="min-w-0 flex-1 space-y-3">
        {!providerId && monthFunds && !fundsLoading && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
            בחודש הזה אין שיעורים של גורמים מממנים פעילים.
          </div>
        )}

        {providerId && (
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">{`${providerName} · ${formatMonthKey(monthKey)}`}</h2>
              {loading && (
                <span role="status">
                  <Loader2 className="h-4 w-4 animate-spin text-slate-500" aria-hidden="true" />
                  <span className="sr-only">טוענים את החודש...</span>
                </span>
              )}
              <span className="flex-1" />
              {canAct && (
                <Button
                  type="button"
                  variant={nextStep?.action === 'payment' ? 'default' : 'outline'}
                  data-testid="hmo-record-payment"
                  size="sm"
                  onClick={() => setPaymentOpen(true)}
                  disabled={!month}
                >
                  רישום תשלום
                </Button>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={exportMonth} disabled={!month}>ייצוא לאקסל</Button>
            </div>

            <StepsBar month={month} />

            {nextStep && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl bg-indigo-50 px-3 py-2.5 text-sm text-indigo-950" data-testid="hmo-next-step">
                <span className="min-w-0 flex-1">
                  {nextStep.lead && <span className="font-bold">{`${nextStep.lead} `}</span>}
                  {nextStep.text}
                </span>
                {canAct && nextStep.secondary === 'close_with_gap' && (
                  <Button type="button" variant="outline" size="sm" onClick={() => setCloseGapOpen(true)}>סגירת החודש עם הפרש</Button>
                )}
                {canAct && month?.payment?.closure && (
                  <Button type="button" variant="outline" size="sm" onClick={() => setReopenOpen(true)}>פתיחת החודש מחדש</Button>
                )}
                {canAct && nextStep.action && nextStep.action !== 'payment' && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={runNextStep}
                    disabled={saving || (nextStep.action === 'submit' && selectedReady.length === 0)}
                  >
                    {saving && nextStep.action === 'submit' && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                    {nextStep.action === 'submit' ? `סימון ${selectedReady.length} כהוגשו` : nextStep.label}
                  </Button>
                )}
              </div>
            )}
            {closeGapWait && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
                <span>{closeGapWait}</span>
                {canAct && <Button type="button" variant="outline" size="sm" disabled>סגירת החודש עם הפרש</Button>}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
              {filterOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setFilter(option.value)}
                  className={`rounded-full px-3 py-1 ${filter === option.value ? 'bg-indigo-50 font-semibold text-indigo-800' : 'border border-slate-200 hover:bg-slate-50'}`}
                  aria-pressed={filter === option.value}
                >
                  {counts[option.value] === undefined ? option.label : `${option.label} · ${counts[option.value]}`}
                </button>
              ))}
              <span className="flex-1" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="rounded-lg px-2 py-1 text-sm text-slate-700 hover:bg-slate-50">
                    {`קיבוץ: ${GROUPINGS.find((option) => option.value === grouping)?.label || ''} ▾`}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {GROUPINGS.map((option) => (
                    <DropdownMenuItem key={option.value} onSelect={() => setGrouping(option.value)}>{option.label}</DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}

        {providerId && (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div className={`hidden md:grid ${COLUMNS} bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-500`}>
              <span />
              <span>תאריך</span>
              <span>תלמיד · שירות</span>
              <span>ת.ז.</span>
              <span className="hidden 2xl:block">מדריך</span>
              <span>אישור</span>
              <span>סכום</span>
              <span>מצב</span>
              <span />
            </div>

            {monthError && (
              <LoadFailedNotice message="לא הצלחנו לטעון את החודש של הגורם המממן." onRetry={loadMonth} error={monthError} />
            )}
            {!month && loading && (
              <div className="px-4 py-8 text-center text-sm text-slate-500" aria-hidden="true">טוענים את החודש...</div>
            )}
            {rows.length === 0 && month && (
              <div className="px-4 py-8 text-center text-sm text-slate-500">
                {lines.length === 0 ? 'אין שיעורים של הגורם המממן בחודש הזה.' : 'אין שורות בסינון הזה.'}
              </div>
            )}

            {rows.map((line) => {
              const tone = stageTone(line);
              const note = describeLineNote(line);
              const isReady = line.stage === 'ready';
              const isRejection = line.stage === 'rejected' || line.stage === 'closed';
              const block = describeResubmitBlock(line);
              return (
                <div key={line.lesson_participant_id} className={`border-t border-slate-100 ${ROW_TONES[tone]}`} data-testid={`hmo-line-${line.lesson_participant_id}`}>
                  <div className={`${GRID} px-4 py-2 text-sm text-slate-900`}>
                    <Checkbox
                      checked={isReady && selected.has(line.lesson_participant_id)}
                      disabled={!isReady || !canAct}
                      onCheckedChange={() => toggle(line.lesson_participant_id)}
                      aria-label="בחירה להגשה"
                    />
                    <span>{formatDayMonth(line.lesson_date)}</span>
                    <span className="break-words md:truncate">{[line.client_name, line.service_name].filter(Boolean).join(' · ')}</span>
                    <span className="hidden min-w-0 md:block">
                      <CopyValue value={line.identity_number} />
                    </span>
                    <span className="hidden truncate 2xl:block">{line.instructor_name || ''}</span>
                    <AuthorizationCell line={line} />
                    <span className="col-start-2 row-start-2 md:col-auto md:row-auto">{formatCurrency(line.claim_amount || 0)}</span>
                    <span className={`col-start-3 row-start-2 text-xs md:col-auto md:row-auto ${STAGE_TEXT[tone]}`}>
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
                    <span className="col-start-4 row-span-2 row-start-1 md:col-auto md:row-auto">
                      {canAct && line.stage === 'submitted' && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="h-10 w-10" aria-label="פעולות">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setRejectLine(line)}>{`נדחה ע"י הקופה…`}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setVoidLine(line)}>ביטול סימון (סומן בטעות)</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </span>
                  </div>
                  {note && (
                  <div className={`px-4 pb-2 ps-12 text-xs md:ps-[7rem] ${NOTE_TEXT[tone] || 'text-slate-600'}`}>
                    {note}
                    {line.stage === 'exception' && line.student_id && (
                      <>
                        {' · '}
                        <Link to={`/students/${line.student_id}`} className="text-indigo-700 underline decoration-dotted">פתיחת הכרטיס</Link>
                      </>
                    )}
                  </div>
                )}
                  {isRejection && (
                    <div className="space-y-1.5 px-4 pb-2.5 ps-12 text-xs md:ps-[7rem]">
                      <div className={line.stage === 'closed' ? 'text-slate-500' : 'text-amber-900'}>
                        {describeRejection(line)}
                        {canAct && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button type="button" className="ms-1 text-indigo-700 underline decoration-dotted">· שינוי</button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                              <DropdownMenuItem onSelect={() => setRejectionCharge(line, 'copay')}>
                                {`השתתפות עצמית${line.copay_amount !== null ? ` · ${formatCurrency(line.copay_amount)}` : ''}`}
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setRejectionCharge(line, 'full')}>
                                {`חיוב מלא${line.regular_amount !== null ? ` · ${formatCurrency(line.regular_amount)}` : ''}`}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                      {block && <div className="text-slate-600">{block}</div>}
                      {canAct && line.stage === 'rejected' && (
                        <div className="flex flex-wrap gap-2">
                          {!block && (
                            <Button type="button" size="sm" className="h-7" onClick={() => resubmit(line)} disabled={saving}>הוגש מחדש</Button>
                          )}
                          <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setCloseLine(line)} disabled={saving}>
                            סגירה ללא הגשה…
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {tableHint && rows.length > 0 && (
              <div className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">{tableHint}</div>
            )}
          </div>
        )}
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

      <ConfirmDialog
        open={reopenOpen}
        onOpenChange={setReopenOpen}
        onConfirm={confirmReopen}
        title="פתיחת החודש מחדש"
        description="ההפרש יחזור להיות פתוח, ואפשר יהיה לרשום תשלום נוסף או לסגור שוב."
        confirmLabel="פתיחה מחדש"
        destructive={false}
      />

      <HmoRejectDialog
        open={Boolean(rejectLine)}
        onOpenChange={(open) => { if (!open) setRejectLine(null); }}
        line={rejectLine}
        providerName={providerName}
        onConfirm={confirmReject}
      />

      <CloseRejectionDialog
        open={Boolean(closeLine)}
        onOpenChange={(open) => { if (!open) setCloseLine(null); }}
        line={closeLine}
        onConfirm={confirmCloseRejection}
      />

      {month && (
        <HmoCloseGapDialog
          open={closeGapOpen}
          onOpenChange={setCloseGapOpen}
          providerName={providerName}
          monthKey={monthKey}
          payment={month.payment}
          onConfirm={confirmCloseGap}
        />
      )}

      {month && (
        <HmoPaymentDialog
          open={paymentOpen}
          onOpenChange={setPaymentOpen}
          providerId={providerId}
          providerName={providerName}
          monthKey={monthKey}
          payment={month.payment}
          payments={month.payments || []}
          submittedCount={month?.totals?.submitted?.count || 0}
          onSaved={reload}
        />
      )}
    </div>
  );
}
