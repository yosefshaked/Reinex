import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import ConfirmDialog from '@/components/ui/ConfirmDialog.jsx';
import ConfirmLedgerEntryDialog from '@/components/ui/ConfirmLedgerEntryDialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.jsx';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet.jsx';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import ManualEntryForm from '@/features/finance/components/ManualEntryForm.jsx';
import NotChargeLessonDialog from '@/features/finance/components/NotChargeLessonDialog.jsx';
import UnmarkedLessonsDialog from '@/features/finance/components/UnmarkedLessonsDialog.jsx';
import {
  describeMoneyLine,
  describeMonthSums,
  describeParticipantStatus,
  describePriceSource,
  describeUnmarkedIncluded,
  describeWaiver,
  formatLineDate,
  groupStatementByMonth,
  lineActions,
  listUnmarkedLessons,
  WALLET_CHANGED_EVENT,
} from '@/features/finance/lib/wallet-statement.js';
import { formatDayMonth, formatSignedCurrency } from '@/features/finance/lib/pay-summary.js';
import { isAdminOrOffice, isAdminRole, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import { useServices } from '@/hooks/useOrgData.js';
import { authenticatedFetch } from '@/lib/api-client.js';
import { formatCurrency, toAgorot } from '@/lib/currency.js';
import { toast } from '@/lib/toast.jsx';
import { useAuth } from '@/auth/AuthContext.jsx';
import { useOrg } from '@/org/OrgContext.jsx';

const TAG_TONES = {
  personal: 'bg-indigo-50 text-indigo-800',
  neutral: 'bg-slate-100 text-slate-700',
  hmo: 'bg-emerald-50 text-emerald-800',
  warning: 'bg-amber-50 text-amber-900',
};

const GRID = 'grid grid-cols-[4.5rem_minmax(0,1fr)_auto_auto_2rem] items-center gap-2 sm:grid-cols-[5rem_minmax(0,1fr)_9rem_7rem_6.5rem_2rem]';

function LineTag({ line }) {
  const tag = describePriceSource(line);
  if (!tag) return <span className="hidden sm:block" />;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={`hidden w-fit cursor-help rounded-full px-2 py-0.5 text-[11px] sm:inline-block ${TAG_TONES[tag.tone] || TAG_TONES.neutral}`}>
          {tag.label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-xs">{tag.hint}</TooltipContent>
    </Tooltip>
  );
}

function amountClass(line) {
  if (line.kind === 'lesson') return line.amount < 0 ? 'font-semibold text-slate-900' : 'text-slate-500';
  if (line.cancelled_on) return 'text-slate-400 line-through';
  return line.amount >= 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-slate-900';
}

/**
 * The wallet of one client (stage 7 S6): the balance of all time, the unmarked lessons it includes,
 * and one statement by date. The student page and the one-time customer page both show it; the
 * wallet belongs to the client profile.
 */
export default function ClientWalletWorkspace({ studentId = '', clientProfileId = '', onDataChanged = null, onLoaded = null }) {
  const { session } = useAuth();
  const { activeOrg, activeOrgId } = useOrg();
  const { services } = useServices({ enabled: Boolean(activeOrgId), orgId: activeOrgId, session });
  const membershipRole = normalizeMembershipRole(activeOrg?.membership?.role);
  const canView = isAdminOrOffice(membershipRole);
  const canMutate = isAdminRole(membershipRole);

  const [loading, setLoading] = useState(false);
  const [statement, setStatement] = useState(null);
  const [entryMode, setEntryMode] = useState('');
  const [entryResetVersion, setEntryResetVersion] = useState(0);
  const [confirmEntry, setConfirmEntry] = useState(null);
  const [cancelLine, setCancelLine] = useState(null);
  const [notChargeLine, setNotChargeLine] = useState(null);
  const [unmarkedOpen, setUnmarkedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadData = useCallback(async () => {
    if ((!studentId && !clientProfileId) || !activeOrgId || !canView) return;
    setLoading(true);
    try {
      const payload = await authenticatedFetch('billing', {
        session,
        params: {
          org_id: activeOrgId,
          view: 'wallet',
          student_id: studentId || undefined,
          client_profile_id: studentId ? undefined : clientProfileId,
        },
      });
      setStatement(payload || null);
      setLoadFailed(false);
      if (typeof onLoaded === 'function') onLoaded(payload || null);
    } catch (error) {
      console.error('Failed to load the client wallet', error);
      // The balance is unknown, not zero: the screen says so and offers no entry until it loads.
      setStatement(null);
      setLoadFailed(true);
      toast.apiError(error, { fallback: 'טעינת הארנק נכשלה.' });
    } finally {
      setLoading(false);
    }
  }, [activeOrgId, canView, clientProfileId, onLoaded, session, studentId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const refresh = useCallback(async () => {
    await loadData();
    window.dispatchEvent(new CustomEvent(WALLET_CHANGED_EVENT));
    if (typeof onDataChanged === 'function') await onDataChanged();
  }, [loadData, onDataChanged]);

  const client = statement?.client || null;
  const wallet = statement?.wallet || {};
  const lines = useMemo(() => (Array.isArray(statement?.lines) ? statement.lines : []), [statement?.lines]);
  const months = useMemo(() => groupStatementByMonth(lines), [lines]);
  const unmarkedLessons = useMemo(() => listUnmarkedLessons(lines), [lines]);
  const resolvedClientProfileId = client?.id || clientProfileId;
  const draftKey = activeOrgId && resolvedClientProfileId ? `manual-entry:${activeOrgId}:client:${resolvedClientProfileId}` : '';

  function requestEntry(formData) {
    setConfirmEntry({
      type: formData.mode === 'adjustment' ? 'debit' : 'credit',
      amount: toAgorot(formData.amount),
      accountName: client?.name || '',
      effectiveAt: formData.effectiveAt,
      notes: formData.notes,
      // One key per confirmed entry: a second click or a retry of this entry saves nothing new.
      idempotencyKey: crypto.randomUUID(),
      _formData: { ...formData },
    });
  }

  async function saveEntry() {
    if (!confirmEntry || !resolvedClientProfileId) return;
    const formData = confirmEntry._formData;
    setSaving(true);
    try {
      await authenticatedFetch('billing', {
        session,
        method: 'POST',
        body: {
          org_id: activeOrgId,
          action: confirmEntry.type === 'debit' ? 'append_manual_debit' : 'append_manual_credit',
          account_type: 'client_profile',
          account_ref_id: resolvedClientProfileId,
          amount: confirmEntry.amount,
          effective_at: formData.effectiveAt || null,
          source_type: confirmEntry.type === 'debit' ? 'manual_adjustment' : 'manual_payment',
          notes: formData.notes || null,
          external_reference: formData.externalReference || null,
          idempotency_key: confirmEntry.idempotencyKey,
        },
      });
      toast.success(confirmEntry.type === 'debit' ? 'ההתאמה נשמרה.' : 'התשלום נשמר.');
      setConfirmEntry(null);
      setEntryResetVersion((value) => value + 1);
      setEntryMode('');
      await refresh();
    } catch (error) {
      toast.apiError(error, { fallback: 'השמירה נכשלה.' });
    } finally {
      setSaving(false);
    }
  }

  async function cancelMoneyLine() {
    if (!cancelLine) return;
    setSaving(true);
    try {
      await authenticatedFetch('billing', {
        session,
        method: 'POST',
        // Dated now: the statement shows the cancellation on the day it was made, not on the payment's date.
        body: {
          org_id: activeOrgId,
          action: 'reverse_transaction',
          transaction_id: cancelLine.id,
          reason_code: 'manual_reversal',
          effective_at: new Date().toISOString(),
        },
      });
      toast.success(cancelLine.kind === 'payment' ? 'התשלום בוטל.' : 'ההתאמה בוטלה.');
      setCancelLine(null);
      await refresh();
    } catch (error) {
      toast.apiError(error, { fallback: 'הביטול נכשל.' });
    } finally {
      setSaving(false);
    }
  }

  if (!canView) {
    return (
      <div className="rounded-xl border border-border bg-white p-6 text-sm text-muted-foreground shadow-sm">
        אין הרשאה לצפייה בחיובים.
      </div>
    );
  }

  const balance = Number(wallet.balance) || 0;
  const balanceTone = balance < 0 ? 'text-red-700' : balance > 0 ? 'text-emerald-700' : 'text-slate-800';

  return (
    <TooltipProvider>
      <div className="space-y-3" dir="rtl">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-500">{client?.name ? `יתרה · ${client.name}` : 'יתרה'}</div>
              <div data-testid="wallet-balance" className={`mt-0.5 text-3xl font-bold leading-tight ${balanceTone}`} dir="ltr">
                {!statement ? '—' : formatSignedCurrency(balance)}
              </div>
              {wallet.unmarked_count > 0 ? (
                <button
                  type="button"
                  onClick={() => setUnmarkedOpen(true)}
                  className="mt-1.5 text-sm text-amber-800 underline underline-offset-4 hover:text-amber-950"
                >
                  {describeUnmarkedIncluded(wallet.unmarked_amount, wallet.unmarked_count)}
                </button>
              ) : null}
            </div>
            <span className="flex-1" />
            {canMutate && statement && resolvedClientProfileId ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => setEntryMode('adjustment')}>התאמה ידנית</Button>
                <Button type="button" onClick={() => setEntryMode('payment')}>רישום תשלום</Button>
              </div>
            ) : null}
          </div>
        </section>

        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {loading && !statement ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              טוען...
            </div>
          ) : null}
          {loadFailed && !loading ? (
            <div className="flex flex-col items-center gap-2 py-10 text-sm text-slate-600">
              <span>לא הצלחנו לטעון את הארנק, ולכן היתרה לא ידועה.</span>
              <Button type="button" variant="outline" size="sm" onClick={() => void loadData()}>נסו שוב</Button>
            </div>
          ) : null}
          {statement && months.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">עדיין אין שיעורים או תשלומים.</div>
          ) : null}
          {months.map((month, monthIndex) => (
            <div key={month.monthKey} className={monthIndex > 0 ? 'border-t border-slate-200' : ''}>
              <div className="flex flex-wrap items-baseline gap-2 px-5 pb-1.5 pt-3">
                <span className="text-sm font-bold text-slate-900">{month.label}</span>
                <span className="text-xs text-slate-500">
                  {`· ${describeMonthSums(month)}`}
                </span>
              </div>
              {month.lines.map((line) => {
                const actions = lineActions(line, { canMutate });
                const isLesson = line.kind === 'lesson';
                const statusLabel = isLesson && !line.unmarked && line.status !== 'attended' ? describeParticipantStatus(line.status) : '';
                const waiver = describeWaiver(line);
                return (
                  <div
                    key={`${line.kind}-${line.id}`}
                    data-testid="wallet-line"
                    data-line-kind={line.kind}
                    className={`border-t border-slate-100 ${line.unmarked ? 'bg-amber-50/70' : ''}`}
                  >
                    <div className={`${GRID} px-5 py-2 text-sm text-slate-900`}>
                      <span className="text-slate-600">{formatLineDate(line.date)}</span>
                      <span className="min-w-0 truncate">
                        {isLesson ? (line.service_name || 'שיעור') : describeMoneyLine(line)}
                        {line.unmarked ? <span className="text-xs text-amber-800"> · לא סומן</span> : null}
                        {statusLabel ? <span className="text-xs text-slate-500">{` · ${statusLabel}`}</span> : null}
                        {line.cancelled_on ? <span className="text-xs text-slate-500">{` · בוטל ${formatDayMonth(line.cancelled_on)}`}</span> : null}
                        {!isLesson && line.notes ? <span className="block truncate text-xs text-slate-500">{line.notes}</span> : null}
                      </span>
                      <span className="hidden truncate text-slate-500 sm:block">{isLesson ? line.instructor_name || '' : ''}</span>
                      <LineTag line={line} />
                      <span className={amountClass(line)} dir="ltr">{line.amount === 0 ? formatCurrency(0) : formatSignedCurrency(line.amount)}</span>
                      {actions.length > 0 ? (
                        <DropdownMenu dir="rtl">
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="פעולות">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {actions.includes('not_charge') ? (
                              <DropdownMenuItem onSelect={() => setNotChargeLine(line)}>לא לחייב על השיעור</DropdownMenuItem>
                            ) : null}
                            {actions.includes('open_in_calendar') ? (
                              <DropdownMenuItem asChild>
                                <Link to={`/calendar?date=${line.date}&lesson=${line.lesson_instance_id}`}>פתיחת השיעור ביומן</Link>
                              </DropdownMenuItem>
                            ) : null}
                            {actions.includes('cancel_payment') ? (
                              <DropdownMenuItem onSelect={() => setCancelLine(line)} className="text-red-700">ביטול התשלום</DropdownMenuItem>
                            ) : null}
                            {actions.includes('cancel_adjustment') ? (
                              <DropdownMenuItem onSelect={() => setCancelLine(line)} className="text-red-700">ביטול ההתאמה</DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : <span />}
                    </div>
                    {waiver ? <div className="px-5 pb-2 ps-[6rem] text-xs text-slate-500">{waiver}</div> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </section>

        <Sheet open={Boolean(entryMode)} modal={false} onOpenChange={(open) => { if (!saving && !open) setEntryMode(''); }}>
          <SheetContent side="left" showOverlay={false} className="w-[92vw] overflow-hidden border-slate-200 p-0 sm:max-w-[460px]">
            <div className="flex h-full flex-col p-6">
              <SheetHeader className="shrink-0 text-right">
                <SheetTitle>{entryMode === 'adjustment' ? 'התאמה ידנית' : 'רישום תשלום'}</SheetTitle>
                <SheetDescription>
                  {entryMode === 'adjustment' ? 'התאמה ידנית מקטינה את היתרה, וחובה לכתוב סיבה.' : 'תשלום מגדיל את היתרה.'}
                </SheetDescription>
              </SheetHeader>
              <div className="mt-6 min-h-0 flex-1 overflow-y-auto pe-1">
                <ManualEntryForm
                  open={Boolean(entryMode)}
                  initialMode={entryMode}
                  resetVersion={entryResetVersion}
                  saving={saving}
                  availableServices={services}
                  showCreditCalculator
                  draftStorageKey={draftKey}
                  onSubmit={requestEntry}
                  onCancel={() => setEntryMode('')}
                />
              </div>
            </div>
          </SheetContent>
        </Sheet>

        <ConfirmLedgerEntryDialog
          open={Boolean(confirmEntry)}
          onOpenChange={(open) => { if (!open) setConfirmEntry(null); }}
          onConfirm={saveEntry}
          saving={saving}
          entry={confirmEntry}
        />

        <ConfirmDialog
          open={Boolean(cancelLine)}
          onOpenChange={(open) => { if (!open) setCancelLine(null); }}
          onConfirm={cancelMoneyLine}
          title={cancelLine?.kind === 'payment' ? 'לבטל את התשלום?' : 'לבטל את ההתאמה?'}
          description={cancelLine
            ? `${formatLineDate(cancelLine.date)} · ${formatCurrency(Math.abs(cancelLine.amount))}. השורה תישאר ברשימה, מסומנת כמבוטלת, והיתרה תתעדכן.`
            : ''}
          confirmLabel={cancelLine?.kind === 'payment' ? 'ביטול התשלום' : 'ביטול ההתאמה'}
        />

        <NotChargeLessonDialog
          open={Boolean(notChargeLine)}
          onOpenChange={(open) => { if (!open) setNotChargeLine(null); }}
          line={notChargeLine}
          clientName={client?.name || ''}
          session={session}
          orgId={activeOrgId}
          onSaved={refresh}
        />

        <UnmarkedLessonsDialog
          open={unmarkedOpen}
          onOpenChange={setUnmarkedOpen}
          lessons={unmarkedLessons}
          total={wallet.unmarked_amount || 0}
        />
      </div>
    </TooltipProvider>
  );
}
