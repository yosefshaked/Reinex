import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Info, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import ClientWalletWorkspace from '@/features/finance/components/ClientWalletWorkspace.jsx';
import { WALLET_CHANGED_EVENT } from '@/features/finance/lib/wallet-statement.js';
import HmoAuthorizationManager from '@/features/students/components/HmoAuthorizationManager.jsx';
import { isAdminRole, normalizeMembershipRole } from '@/features/students/utils/endpoints.js';
import { useServices } from '@/hooks/useOrgData.js';
import { useAuth } from '@/auth/AuthContext.jsx';
import { useOrg } from '@/org/OrgContext.jsx';

function getHmoApprovalStatusLabel(status) {
  switch (status) {
    case 'send_separately':
      return 'האישור יישלח בנפרד';
    case 'no_approval_yet':
      return 'אין אישור עדיין';
    default:
      return '';
  }
}

/** The waiting-list finance path, until the first money row, an HMO authorization or 30 days. */
function IntakeFinanceNotice({ notice, onDismiss }) {
  return (
    <section className="rounded-2xl border border-sky-200 bg-sky-50/80 p-4 shadow-sm shadow-sky-100">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Info className="h-4 w-4 text-sky-700" />
            <span className="text-sm font-semibold text-sky-950">מסלול מימון מטופס ההמתנה</span>
            <Badge variant="outline" className="border-sky-300 bg-white text-sky-900">{notice.label}</Badge>
          </div>
          <div className="flex flex-wrap gap-2 text-xs text-sky-800">
            {notice.hmo_provider_name ? (
              <Badge variant="outline" className="border-sky-200 bg-white text-sky-800">{notice.hmo_provider_name}</Badge>
            ) : null}
            {getHmoApprovalStatusLabel(notice.hmo_approval_status) ? (
              <Badge variant="outline" className="border-sky-200 bg-white text-sky-800">
                {getHmoApprovalStatusLabel(notice.hmo_approval_status)}
              </Badge>
            ) : null}
            <span>
              זה מסלול המימון שנבחר בטופס רשימת ההמתנה. יוצג עד שתירשם תנועה כספית, ייווצר אישור גורם מממן, או שיעברו 30 ימים מהשיבוץ.
            </span>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-sky-700 hover:bg-sky-100 hover:text-sky-900"
          onClick={onDismiss}
        >
          <X className="h-4 w-4" />
          <span className="sr-only">הסתר מסלול מימון מטופס ההמתנה</span>
        </Button>
      </div>
    </section>
  );
}

/**
 * The student's "כספים" tab: the client's wallet (stage 7 S6), with the student's HMO
 * authorizations under it.
 */
export default function StudentBillingWorkspace({ studentId, onDataChanged = null }) {
  const { session } = useAuth();
  const { activeOrg, activeOrgId } = useOrg();
  const { services } = useServices({ enabled: Boolean(activeOrgId), orgId: activeOrgId, session });
  const canMutateBilling = isAdminRole(normalizeMembershipRole(activeOrg?.membership?.role));
  const [intakeNotice, setIntakeNotice] = useState(null);
  const [walletVersion, setWalletVersion] = useState(0);
  const [dismissedKey, setDismissedKey] = useState('');

  const noticeKey = useMemo(() => (activeOrgId && studentId && intakeNotice?.waiting_list_entry_id
    ? ['student-finance-intake-notice-dismissed', activeOrgId, studentId, intakeNotice.waiting_list_entry_id, intakeNotice.expires_at || ''].join(':')
    : ''), [activeOrgId, intakeNotice?.expires_at, intakeNotice?.waiting_list_entry_id, studentId]);

  useEffect(() => {
    if (!noticeKey) return;
    try {
      setDismissedKey(localStorage.getItem(noticeKey) === '1' ? noticeKey : '');
    } catch {
      setDismissedKey('');
    }
  }, [noticeKey]);

  function dismissNotice() {
    if (!noticeKey) return;
    try {
      localStorage.setItem(noticeKey, '1');
    } catch {
      // Best effort: the server still ends the notice by its own rules.
    }
    setDismissedKey(noticeKey);
  }

  const handleLoaded = useCallback((statement) => setIntakeNotice(statement?.intake_finance_notice || null), []);
  // An authorization change moves charges between the fund and the client: reload the wallet, and
  // tell the rest of the page (the balance in the student's header listens for the event).
  const handleAuthorizationsChanged = useCallback(() => {
    setWalletVersion((value) => value + 1);
    window.dispatchEvent(new CustomEvent(WALLET_CHANGED_EVENT));
  }, []);

  return (
    <div className="space-y-4">
      {intakeNotice && noticeKey && dismissedKey !== noticeKey ? (
        <IntakeFinanceNotice notice={intakeNotice} onDismiss={dismissNotice} />
      ) : null}

      <ClientWalletWorkspace
        key={walletVersion}
        studentId={studentId}
        onLoaded={handleLoaded}
        onDataChanged={onDataChanged}
      />

      <section className="overflow-hidden rounded-2xl border border-border bg-white p-5 shadow-sm">
        <HmoAuthorizationManager
          studentId={studentId}
          services={services}
          canMutateBilling={canMutateBilling}
          onChanged={handleAuthorizationsChanged}
          embedded={false}
        />
      </section>
    </div>
  );
}
