import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Home,
  Loader2,
  LogOut,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAccount } from '@/account/AccountContext.jsx';
import { useAuth } from '@/auth/AuthContext.jsx';
import { acceptInvitation, declineInvitation, getInvitationByToken } from '@/api/invitations.js';
import { buildInvitationSearch, extractRegistrationTokens } from '@/lib/invite-tokens.js';
import { hebrewMessageOrFallback } from '@/lib/errorText.js';
import { useOrg } from '@/org/OrgContext.jsx';

const STATUS_LOADING = 'loading';
const STATUS_ERROR = 'error';
const STATUS_READY = 'ready';

const FINALIZED_STATUSES = new Set(['revoked', 'declined', 'expired', 'failed']);

export default function AcceptInvitePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { status: authStatus, session, user, signOut } = useAuth();
  const { needsSetup, isDisabled } = useAccount();
  const { refreshOrganizations, selectOrg } = useOrg();

  const { invitationTokenKey, invitationTokenValue } = useMemo(
    () => extractRegistrationTokens(location.search),
    [location.search],
  );

  const [status, setStatus] = useState(STATUS_LOADING);
  const [invitation, setInvitation] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionState, setActionState] = useState('idle');
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!invitationTokenValue) {
      setStatus(STATUS_ERROR);
      setLoadError('קישור ההזמנה חסר אסימון זיהוי. בקש הזמנה חדשה מהארגון.');
      return;
    }

    const controller = new AbortController();
    let isActive = true;

    setStatus(STATUS_LOADING);
    setLoadError('');

    getInvitationByToken(invitationTokenValue, { signal: controller.signal })
      .then((record) => {
        if (!isActive) {
          return;
        }
        setInvitation(record);
        setStatus(STATUS_READY);
      })
      .catch((error) => {
        if (!isActive) {
          return;
        }
        console.error('Failed to load invitation by token', error);
        const message = hebrewMessageOrFallback(error?.message, 'טעינת ההזמנה נכשלה. כדאי לנסות שוב מאוחר יותר.');
        setLoadError(message);
        setStatus(STATUS_ERROR);
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [invitationTokenValue]);

  useEffect(() => {
    if (authStatus !== 'ready') {
      return;
    }
    if (session) {
      return;
    }
    const search = buildInvitationSearch(invitationTokenValue, invitationTokenKey);
    navigate(`/login${search}`, {
      replace: true,
      state: {
        from: { pathname: '/accept-invite', search },
        message: 'התחבר כדי לאשר את ההזמנה לארגון.',
      },
    });
  }, [authStatus, session, invitationTokenKey, invitationTokenValue, navigate]);

  useEffect(() => {
    if (!session) {
      return;
    }
    if (isDisabled) {
      navigate('/account/reactivate', { replace: true });
      return;
    }
    if (needsSetup) {
      const returnTo = `/accept-invite${location.search || ''}`;
      navigate(`/account/setup?returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
    }
  }, [session, isDisabled, needsSetup, navigate, location.search]);

  const invitationEmail = invitation?.email || '';
  const normalizedInvitationEmail = invitationEmail.toLowerCase();
  const activeEmail = session?.user?.email ? session.user.email.toLowerCase() : '';
  const emailMatches = Boolean(session && normalizedInvitationEmail && normalizedInvitationEmail === activeEmail);
  const organizationName = invitation?.orgName || 'ארגון חדש';

  const handleAccept = async () => {
    if (!session || !invitation || invitation.status !== 'pending') {
      setActionError('ההזמנה אינה זמינה לאישור. יש לרענן את הדף או לבקש הזמנה חדשה.');
      return;
    }

    setActionError('');
    setActionState('accepting');
    try {
      await acceptInvitation(invitation.id, { session });
      const newOrgId = invitation?.orgId || null;
      try {
        await refreshOrganizations();
        if (newOrgId) {
          await selectOrg(newOrgId);
        }
      } catch (refreshError) {
        console.error('Failed to refresh organizations after accepting invite', refreshError);
      }
      setInvitation((previous) => (previous ? { ...previous, status: 'accepted' } : previous));
    } catch (error) {
      console.error('Failed to accept invitation', error);
      setActionError(hebrewMessageOrFallback(error?.message, 'אישור ההזמנה נכשל. כדאי לנסות שוב מאוחר יותר.'));
    } finally {
      setActionState('idle');
    }
  };

  const handleDecline = async () => {
    if (!session || !invitation || invitation.status !== 'pending') {
      setActionError('ההזמנה אינה זמינה לדחייה. יש לרענן את הדף או לבקש הזמנה חדשה.');
      return;
    }

    setActionError('');
    setActionState('declining');
    try {
      await declineInvitation(invitation.id, { session });
      setInvitation((previous) => (previous ? { ...previous, status: 'declined' } : previous));
    } catch (error) {
      console.error('Failed to decline invitation', error);
      setActionError(hebrewMessageOrFallback(error?.message, 'דחיית ההזמנה נכשלה. כדאי לנסות שוב מאוחר יותר.'));
    } finally {
      setActionState('idle');
    }
  };

  const handleSignOut = async () => {
    setActionError('');
    setSigningOut(true);
    try {
      await signOut();
      const search = buildInvitationSearch(invitationTokenValue, invitationTokenKey);
      navigate(`/login${search}`, {
        replace: true,
        state: {
          from: { pathname: '/accept-invite', search },
          message: 'יש להתחבר עם החשבון שאליו נשלחה ההזמנה.',
        },
      });
    } catch (error) {
      console.error('Failed to sign out for invitation mismatch', error);
      setActionError('ההתנתקות נכשלה. אפשר לנסות שוב.');
    } finally {
      setSigningOut(false);
    }
  };

  const handleGoToCalendar = () => {
    navigate('/calendar', { replace: true });
  };

  const renderLoading = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="flex items-center justify-end gap-3 text-blue-600">
        <div className="w-10 h-10 rounded-full border-2 border-blue-200 flex items-center justify-center">
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        </div>
        <div>
          <p className="text-sm text-blue-400">טוען את פרטי ההזמנה</p>
          <p className="text-lg font-semibold text-blue-900">בודקים את החיבור...</p>
        </div>
      </div>
      <p className="text-sm text-slate-600 leading-relaxed">
        אנו מאמתים שהקישור שקיבלת עדיין פעיל ומציגים את פרטי הארגון שאליו הוזמנת.
      </p>
    </div>
  );

  const renderError = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="bg-red-50 border border-red-200 text-red-800 rounded-2xl px-4 py-3" role="alert">
        {loadError}
      </div>
      <p className="text-sm text-slate-600 leading-relaxed">
        אם הבעיה נמשכת, יש לפנות להנהלת הארגון לקבלת קישור חדש.
      </p>
    </div>
  );

  const renderMismatch = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="bg-yellow-50 border border-yellow-200 text-yellow-900 rounded-2xl px-4 py-3 flex items-start gap-3" role="alert">
        <AlertCircle className="w-5 h-5 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-sm font-semibold">כתובת האימייל אינה תואמת להזמנה</p>
          <p className="text-sm leading-relaxed">
            ההזמנה נשלחה לכתובת <span className="font-medium">{invitation?.email}</span>, אך את/ה מחובר/ת כעת עם {session?.user?.email}. התנתק/י והתחבר/י עם החשבון המתאים כדי להמשיך.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={handleSignOut}
        className="w-full bg-white border border-slate-200 text-slate-700 py-3 rounded-xl font-semibold shadow-sm hover:shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-60"
        disabled={signingOut}
      >
        <LogOut className="w-5 h-5" />
        <span>{signingOut ? 'מתנתק...' : 'התנתקות והחלפת חשבון'}</span>
      </button>
    </div>
  );

  const renderPending = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="space-y-2">
        <p className="text-sm text-blue-500 font-medium">{organizationName}</p>
        <h2 className="text-2xl font-bold text-slate-900">שלום{user?.name ? ` ${user.name}` : ''}!</h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          אישור ההזמנה פותח גישה לארגון, לפי ההרשאה שנקבעה בו. אם ההזמנה לא מוכרת, אפשר לדחות אותה.
        </p>
      </div>
      {actionError ? (
        <div className="bg-red-50 border border-red-200 text-red-800 rounded-2xl px-4 py-3" role="alert">
          {actionError}
        </div>
      ) : null}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleAccept}
          className="w-full bg-gradient-to-l from-blue-600 to-indigo-500 text-white py-3 rounded-xl font-semibold shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2 disabled:opacity-60"
          disabled={actionState !== 'idle'}
        >
          <Check className="w-5 h-5" />
          <span>{actionState === 'accepting' ? 'מאשר...' : 'אישור הצטרפות'}</span>
        </button>
        <button
          type="button"
          onClick={handleDecline}
          className="w-full bg-white border border-slate-200 text-slate-700 py-3 rounded-xl font-semibold shadow-sm hover:shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-60"
          disabled={actionState !== 'idle'}
        >
          <XCircle className="w-5 h-5" />
          <span>{actionState === 'declining' ? 'דוחה...' : 'דחיית הזמנה'}</span>
        </button>
      </div>
    </div>
  );

  const renderAccepted = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="flex items-center justify-end gap-3 text-green-600">
        <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
        <div>
          <p className="text-lg font-bold text-slate-900">ההצטרפות לארגון הושלמה</p>
          <p className="text-sm text-slate-600 leading-relaxed">
            אפשר להמשיך ליומן ולהתחיל לעבוד.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={handleGoToCalendar}
        className="w-full bg-gradient-to-l from-blue-600 to-indigo-500 text-white py-3 rounded-xl font-semibold shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2"
      >
        <Home className="w-5 h-5" />
        <span>מעבר ליומן</span>
      </button>
    </div>
  );

  const renderInvalid = () => (
    <div className="p-8 space-y-6 text-end">
      <div className="bg-slate-100 border border-slate-200 text-slate-700 rounded-2xl px-4 py-3 flex items-start gap-3" role="status">
        <AlertCircle className="w-5 h-5 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-sm font-semibold">{invitation?.status === 'declined' ? 'ההזמנה נדחתה' : 'ההזמנה אינה זמינה'}</p>
          <p className="text-sm leading-relaxed">
            {invitation?.status === 'declined'
              ? 'לא נפתחה גישה לארגון. אם זו טעות, יש לבקש ממנהלי הארגון הזמנה חדשה.'
              : 'ההזמנה הזו כבר עובדה או בוטלה ולכן לא ניתן להשתמש בה. אם צריך, אפשר לבקש ממנהלי הארגון קישור חדש.'}
          </p>
        </div>
      </div>
    </div>
  );

  const renderContent = () => {
    if (status === STATUS_LOADING || authStatus !== 'ready') {
      return renderLoading();
    }

    if (status === STATUS_ERROR) {
      return renderError();
    }

    if (!session) {
      return renderLoading();
    }

    if (!invitation) {
      return renderError();
    }

    if (invitation.status === 'accepted') {
      return renderAccepted();
    }

    if (FINALIZED_STATUSES.has(invitation.status) && invitation.status !== 'pending' && invitation.status !== 'accepted') {
      return renderInvalid();
    }

    if (!emailMatches) {
      return renderMismatch();
    }

    return renderPending();
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50 to-slate-200 flex items-center justify-center px-4 py-12">
      <div className="max-w-2xl w-full bg-white shadow-xl rounded-3xl overflow-hidden border border-slate-100">
        <div className="bg-gradient-to-l from-blue-500 to-indigo-500 p-6 text-end text-white">
          <div className="flex items-center justify-center gap-3">
            <ShieldCheck className="w-10 h-10" />
            <div className="text-center">
              <h1 className="text-2xl font-bold">אישור הצטרפות לארגון</h1>
              <p className="text-sm text-blue-100 mt-1 flex items-center gap-1 justify-end">
                <Building2 className="w-4 h-4" />
                <span>{organizationName}</span>
              </p>
            </div>
          </div>
        </div>
        {renderContent()}
      </div>
    </div>
  );
}
