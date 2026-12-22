import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { useBillingPolicies } from '@/features/finance/hooks/useBillingPolicies.js';
import ClientsChargesOverview from '@/features/finance/components/ClientsChargesOverview.jsx';
import BillingSettingsWorkspace from '@/features/finance/components/BillingSettingsWorkspace.jsx';
import HmoPipelineWorkspace from '@/features/finance/components/HmoPipelineWorkspace.jsx';
import { isAdminOrOffice, isAdminRole, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import { toast } from '@/lib/toast.jsx';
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
  const [loadingPayroll, setLoadingPayroll] = useState(false);
  const [loadingBilling, setLoadingBilling] = useState(false);
  const [payroll, setPayroll] = useState(null);
  const [clientsOverview, setClientsOverview] = useState(null);
  // Dated settings: read and saved as versions from a date (dated-settings.js on the server).
  const billingPolicies = useBillingPolicies({
    session,
    orgId: activeOrgId,
    enabled: Boolean(canViewFinancials),
  });
  const [isBillingPolicyOpen, setIsBillingPolicyOpen] = useState(false);

  const monthStart = useMemo(() => dateKeyFromCalendarDate(startOfMonth(monthDate)), [monthDate]);
  const monthEnd = useMemo(() => dateKeyFromCalendarDate(endOfMonth(monthDate)), [monthDate]);

  const loadPayroll = useCallback(async () => {
    if (!activeOrgId || !canViewFinancials) {
      setPayroll(null);
      return;
    }

    setLoadingPayroll(true);
    try {
      const payload = await authenticatedFetch('payroll', {
        session,
        params: { org_id: activeOrgId, start_date: monthStart, end_date: monthEnd },
      });
      setPayroll(payload || null);
    } catch (error) {
      console.error('Failed to load payroll page data', error);
      toast.apiError(error, { fallback: 'טעינת נתוני השכר נכשלה.' });
      setPayroll(null);
    } finally {
      setLoadingPayroll(false);
    }
  }, [activeOrgId, canViewFinancials, monthEnd, monthStart, session]);

  const loadBillingOverview = useCallback(async () => {
    if (!activeOrgId || !canViewFinancials) {
      setClientsOverview(null);
      return;
    }

    setLoadingBilling(true);
    try {
      const payload = await authenticatedFetch('billing', {
        session,
        params: { org_id: activeOrgId, view: 'clients', month: monthStart.slice(0, 7) },
      });
      setClientsOverview(payload || null);
    } catch (error) {
      console.error('Failed to load billing overview', error);
      toast.apiError(error, { fallback: 'טעינת נתוני החיובים נכשלה.' });
      setClientsOverview(null);
    } finally {
      setLoadingBilling(false);
    }
  }, [activeOrgId, canViewFinancials, monthStart, session]);

  // A policy change moves both sides: what clients are charged and what instructors are paid.
  const reloadAfterPolicyChange = useCallback(async () => {
    await Promise.all([loadBillingOverview(), loadPayroll()]);
  }, [loadBillingOverview, loadPayroll]);

  useEffect(() => {
    if (!canViewFinancials) {
      return undefined;
    }
    void loadPayroll();
    void loadBillingOverview();
    return undefined;
  }, [canViewFinancials, loadBillingOverview, loadPayroll]);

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
            <TabsTrigger value="payroll" className="rounded-xl px-4 py-2">שכר</TabsTrigger>
            <TabsTrigger value="billing" className="rounded-xl px-4 py-2">חיובי לקוחות</TabsTrigger>
            <TabsTrigger value="claims" className="rounded-xl px-4 py-2">גורמים מממנים</TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setMonthDate(addMonths(monthDate, -1))}>הקודם</Button>
            <div className="min-w-[140px] text-center text-sm font-semibold text-zinc-700">{formatMonth(monthDate)}</div>
            <Button size="sm" variant="outline" onClick={() => setMonthDate(addMonths(monthDate, 1))}>הבא</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setIsBillingPolicyOpen(true)}>
              <Settings2 className="me-2 h-4 w-4" />
              הגדרות חיוב
            </Button>
          </div>
        </div>

        <TabsContent value="payroll" className="space-y-4">
          <Card className="rounded-2xl border border-border bg-surface p-lg shadow-sm">
            <PayrollMonthTable
              payroll={payroll}
              loading={loadingPayroll}
              orgId={activeOrgId}
              session={session}
              monthDate={monthDate}
              onChanged={loadPayroll}
            />
          </Card>
        </TabsContent>

        <TabsContent value="billing" className="space-y-4">
          <ClientsChargesOverview overview={clientsOverview} loading={loadingBilling} />
        </TabsContent>

        <TabsContent value="claims" className="space-y-4">
          <HmoPipelineWorkspace
            monthKey={monthStart.slice(0, 7)}
            onMonthChange={(monthKey) => setMonthDate(calendarDateFromDateKey(`${monthKey}-01`))}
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
