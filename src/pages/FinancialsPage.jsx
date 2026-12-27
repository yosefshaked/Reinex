import React, { useCallback, useMemo, useState } from 'react';
import { Settings2 } from 'lucide-react';
import PageLayout from '@/components/ui/PageLayout.jsx';
import Card from '@/components/ui/CustomCard.jsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/auth/AuthContext.jsx';
import { useOrg } from '@/org/OrgContext.jsx';
import { authenticatedFetch } from '@/lib/api-client.js';
import { useKeyedLoad } from '@/hooks/useKeyedLoad.js';
import { useBillingPolicies } from '@/features/finance/hooks/useBillingPolicies.js';
import ClientsChargesOverview from '@/features/finance/components/ClientsChargesOverview.jsx';
import BillingSettingsWorkspace from '@/features/finance/components/BillingSettingsWorkspace.jsx';
import HmoPipelineWorkspace from '@/features/finance/components/HmoPipelineWorkspace.jsx';
import { isAdminOrOffice, isAdminRole, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import PayrollMonthTable from '@/features/finance/components/PayrollMonthTable.jsx';
import { calendarDateFromDateKey, dateKeyFromCalendarDate, firstDayOfMonth, todayKey } from '@/lib/local-time.js';

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function endOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

function addMonths(date, delta) {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

function formatMonth(date) {
  return new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric' }).format(date);
}

export default function FinancialsPage() {
  const { session } = useAuth();
  const { activeOrg, activeOrgId } = useOrg();
  const membershipRole = normalizeMembershipRole(activeOrg?.membership?.role);
  const canViewFinancials = isAdminOrOffice(membershipRole);
  const canMutateBillingPolicy = isAdminRole(membershipRole);

  const [monthDate, setMonthDate] = useState(() => calendarDateFromDateKey(firstDayOfMonth(todayKey())));
  // Dated settings: read and saved as versions from a date (dated-settings.js on the server).
  const billingPolicies = useBillingPolicies({
    session,
    orgId: activeOrgId,
    enabled: Boolean(canViewFinancials),
  });
  const [isBillingPolicyOpen, setIsBillingPolicyOpen] = useState(false);

  const monthStart = useMemo(() => dateKeyFromCalendarDate(startOfMonth(monthDate)), [monthDate]);
  const monthEnd = useMemo(() => dateKeyFromCalendarDate(endOfMonth(monthDate)), [monthDate]);

  // Keyed by org and month: another month's numbers are never shown or printed under this one's title.
  const monthKey = `${activeOrgId || ''}:${monthStart}`;
  const loadPayroll = useCallback(() => authenticatedFetch('payroll', {
    session,
    params: { org_id: activeOrgId, start_date: monthStart, end_date: monthEnd },
  }), [activeOrgId, monthEnd, monthStart, session]);
  const loadBilling = useCallback(() => authenticatedFetch('billing', {
    session,
    params: { org_id: activeOrgId, view: 'clients', month: monthStart.slice(0, 7) },
  }), [activeOrgId, monthStart, session]);
  const canLoad = Boolean(activeOrgId && canViewFinancials);
  const payroll = useKeyedLoad({ loadKey: monthKey, load: loadPayroll, enabled: canLoad });
  const billing = useKeyedLoad({ loadKey: monthKey, load: loadBilling, enabled: canLoad });

  // A policy change moves both sides: what clients are charged and what instructors are paid.
  const reloadPayroll = payroll.reload;
  const reloadBilling = billing.reload;
  const reloadAfterPolicyChange = useCallback(async () => {
    await Promise.all([reloadBilling(), reloadPayroll()]);
  }, [reloadBilling, reloadPayroll]);

  if (!canViewFinancials) {
    return (
      <PageLayout title="כספים" description="שכר עובדים וחיובי לקוחות">
        <Card className="rounded-2xl border border-border bg-surface p-lg shadow-sm">
          <h2 className="text-lg font-semibold text-zinc-900">אין הרשאה למסך הכספים</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            למסך זה יש הרשאת גישה רק למנהלי הארגון ולאנשי משרד.
          </p>
        </Card>
      </PageLayout>
    );
  }

  return (
    <PageLayout>
      <h1 className="sr-only">כספים</h1>
      <Tabs defaultValue="payroll" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList className="h-auto rounded-2xl bg-slate-100 p-1">
            <TabsTrigger value="payroll" className="min-h-10 rounded-xl px-4 py-2 sm:min-h-0">שכר</TabsTrigger>
            <TabsTrigger value="billing" className="min-h-10 rounded-xl px-4 py-2 sm:min-h-0">חיובי לקוחות</TabsTrigger>
            <TabsTrigger value="claims" className="min-h-10 rounded-xl px-4 py-2 sm:min-h-0">גורמים מממנים</TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-between">
            <Button type="button" size="sm" variant="outline" onClick={() => setMonthDate(addMonths(monthDate, -1))}>הקודם</Button>
            <div className="min-w-[7.5rem] text-center sm:min-w-[140px] text-sm font-semibold text-zinc-700" aria-live="polite">{formatMonth(monthDate)}</div>
            <Button size="sm" variant="outline" onClick={() => setMonthDate(addMonths(monthDate, 1))}>הבא</Button>
            <Button type="button" size="sm" variant="outline" className="max-sm:w-10 max-sm:px-0" onClick={() => setIsBillingPolicyOpen(true)}>
              <Settings2 className="h-4 w-4 sm:me-2" />
              <span className="max-sm:sr-only">הגדרות חיוב</span>
            </Button>
          </div>
        </div>

        <TabsContent value="payroll" className="space-y-4">
          <Card className="rounded-2xl border border-border bg-surface p-lg shadow-sm">
            <PayrollMonthTable
              payroll={payroll.data}
              loading={payroll.loading}
              ready={payroll.ready}
              failed={payroll.failed}
              error={payroll.error}
              orgId={activeOrgId}
              session={session}
              monthDate={monthDate}
              onChanged={payroll.reload}
            />
          </Card>
        </TabsContent>

        <TabsContent value="billing" className="space-y-4">
          <ClientsChargesOverview
            overview={billing.data}
            loading={billing.loading}
            failed={billing.failed}
            error={billing.error}
            onRetry={billing.reload}
          />
        </TabsContent>

        <TabsContent value="claims" className="space-y-4">
          <HmoPipelineWorkspace
            monthKey={monthStart.slice(0, 7)}
            onMonthChange={(monthKey) => setMonthDate(calendarDateFromDateKey(`${monthKey}-01`))}
            onChargesChanged={reloadBilling}
          />
        </TabsContent>
      </Tabs>

      <Dialog open={isBillingPolicyOpen} onOpenChange={setIsBillingPolicyOpen}>
        <DialogContent className="w-[min(96vw,88rem)] max-w-6xl">
          <DialogHeader>
            <DialogTitle>הגדרות חיוב שיעורים</DialogTitle>
            <DialogDescription>
              המדיניות כאן מגדירה אילו מצבים של שיעור מחויבים ומשולמים, מהתאריך שנבחר והלאה.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-6 max-h-[78vh] overflow-y-auto pe-4">
            <BillingSettingsWorkspace
              policies={billingPolicies}
              canMutateBillingPolicy={canMutateBillingPolicy}
              onSaved={reloadAfterPolicyChange}
              onChanged={reloadAfterPolicyChange}
            />
          </div>
        </DialogContent>
      </Dialog>

    </PageLayout>
  );
}
