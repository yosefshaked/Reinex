import { publicErrorCode } from '@/lib/error-support.js';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar.jsx';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import {
  Briefcase,
  Calendar,
  Clock,
  HelpCircle,
  Link2,
  Loader2,
  MailPlus,
  MessageCircle,
  Phone,
  RotateCcw,
  Search,
  Settings,
  Shield,
  UserPlus,
  UserX,
} from 'lucide-react';
import { toast } from '@/lib/toast.jsx';
import LoadFailedNotice from '@/components/ui/LoadFailedNotice.jsx';
import { useKeyedLoad } from '@/hooks/useKeyedLoad.js';
import { useListDetail } from '@/hooks/useListDetail.js';
import { NARROW_SCREEN_QUERY } from '@/hooks/use-media-query.js';
import BackToListButton from '@/components/ui/BackToListButton.jsx';
import { authenticatedFetch } from '@/lib/api-client';
import { isAdminOrOffice, isAdminRole } from '@/features/students/utils/endpoints.js';
import { useInstructors, useServices } from '@/hooks/useOrgData.js';
import { cn } from '@/lib/utils';
import { useOrg } from '@/org/OrgContext.jsx';
import EmployeeWizardDialog from './EmployeeWizardDialog.jsx';
import EmployeeActivityTimeline from './EmployeeActivityTimeline.jsx';
import EmployeeAttendancePanel from './EmployeeAttendancePanel.jsx';
import EditEmployeeDialog from './EditEmployeeDialog.jsx';
import EditServiceCapabilitiesDialog from './EditServiceCapabilitiesDialog.jsx';
import ConfirmDialog from '@/components/ui/ConfirmDialog.jsx';
import EmployeeFinancePanel from './EmployeeFinancePanel.jsx';
import EmployeeRatesPanel from './EmployeeRatesPanel.jsx';
import LinkEmployeeMemberDialog from './LinkEmployeeMemberDialog.jsx';
import InstructorDocumentsSection from '../InstructorDocumentsSection.jsx';
import { getAvailabilitySummary } from '@/lib/instructor-availability.js';
import { getServiceCompensationBasisLabel } from '@/lib/instructor-compensation.js';
import { calendarDateFromDateKey, dateKeyFromCalendarDate, firstDayOfMonth, todayKey } from '@/lib/local-time.js';
import { availabilityFacts } from './employee-overview.js';

const REQUEST = { idle: 'idle', loading: 'loading' };
const TAB_KEYS = {
  overview: 'overview',
  schedule: 'schedule',
  attendance: 'attendance',
  finance: 'finance',
  documents: 'documents',
  activity: 'activity',
};

// What an admin can give (docs/product/roles-and-permissions.md); an invitation takes it from the employee type.
const ORG_ROLES = [
  { value: 'member', label: 'הדרכה', description: 'צפייה בתלמידים ובמפגשים האישיים, סימון נוכחות ותיעוד. ללא כספים וללא שיבוץ.' },
  { value: 'office', label: 'משרד', description: 'ניהול הלו"ז, הכספים, הטפסים והעובדים. ללא הגדרות, מחירון והזמנות.' },
  { value: 'admin', label: 'ניהול', description: 'כל הפעולות, כולל הגדרות, מחירון, הזמנות והרשאות.' },
];

const orgRoleOption = (role) => ORG_ROLES.find((option) => option.value === role) || ORG_ROLES[0];

const FILTER_ALL = 'all';
const FILTER_INSTRUCTORS = 'instructor';
const FILTER_OFFICE = 'office';
const FILTER_NO_USER = 'no-user';

const FILTERS = [
  { key: FILTER_ALL, label: 'הכל' },
  { key: FILTER_INSTRUCTORS, label: 'מדריכים' },
  { key: FILTER_OFFICE, label: 'משרד' },
  { key: FILTER_NO_USER, label: 'ללא משתמש' },
];

function shiftDate(dateString, deltaDays) {
  const date = new Date(`${dateString}T00:00:00`);
  date.setDate(date.getDate() + deltaDays);
  return dateKeyFromCalendarDate(date);
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function endOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

function addMonths(date, delta) {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

/** Someone who was invited and has not signed in yet; empty when no invitation waits. */
function invitedLabel(employee) {
  const pending = employee?.metadata?.invitation_pending;
  if (!pending) return '';
  return pending.invited_at ? `הוזמן/ה ב-${formatDate(pending.invited_at, { day: 'numeric', month: 'numeric' })}, עוד לא נכנס/ה` : 'הוזמן/ה, עוד לא נכנס/ה';
}

function formatDate(dateString, options = { day: 'numeric', month: 'numeric', year: 'numeric' }) {
  if (!dateString) return '—';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('he-IL', options).format(date);
}

function getInitials(employee) {
  const first = employee?.first_name || '';
  const last = employee?.last_name || '';
  if (first && last) return `${first[0]}${last[0]}`.toUpperCase();
  if (first) return first.slice(0, 2).toUpperCase();
  return (employee?.email || '?').slice(0, 2).toUpperCase();
}

function getEmployeeName(employee) {
  return `${employee?.first_name || ''} ${employee?.last_name || ''}`.trim() || employee?.email || employee?.employee_id || 'עובד';
}

function normalizeComparableValue(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function hasComparableValue(value) {
  return normalizeComparableValue(value).length > 0;
}

function getLinkedProfileName(profile) {
  if (!profile) return '';
  return [profile.first_name, profile.last_name].filter(Boolean).join(' ').trim() || profile.full_name || '';
}

function getEmployeeProfileDifferences(employee, profile) {
  if (!employee || !profile) return [];

  const differences = [];
  const employeeName = getEmployeeName(employee);
  const profileName = getLinkedProfileName(profile);
  if (hasComparableValue(profileName) && normalizeComparableValue(employeeName) !== normalizeComparableValue(profileName)) {
    differences.push('name');
  }
  if (hasComparableValue(profile.phone) && normalizeComparableValue(employee.phone) !== normalizeComparableValue(profile.phone)) {
    differences.push('phone');
  }
  if (hasComparableValue(profile.email) && normalizeComparableValue(employee.email) !== normalizeComparableValue(profile.email)) {
    differences.push('email');
  }

  return differences;
}

function areSameContactValue(left, right) {
  return normalizeComparableValue(left) === normalizeComparableValue(right);
}

function getEmployeeType(employee) {
  if (employee?.employee_type) return employee.employee_type;
  if (employee?.instructor_profile || (employee?.service_capabilities || []).length > 0) return 'instructor';
  return 'office';
}

function getEmployeeTypeLabel(employee) {
  return getEmployeeType(employee) === 'instructor' ? 'מדריך/ה' : 'עובד/ת משרד';
}

function getWhatsAppLink(employee) {
  const phone = String(employee?.phone || '').replace(/[^\d]/g, '');
  if (!phone) return '';
  const normalized = phone.startsWith('0') ? `972${phone.slice(1)}` : phone;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(`שלום ${getEmployeeName(employee)},`)}`;
}

function getStudentName(instance) {
  const student = instance?.participants?.[0]?.student;
  if (!student) return 'ללא תלמיד';
  return [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(' ') || 'ללא תלמיד';
}

function getServiceName(services, serviceId, fallbackName) {
  return fallbackName || services.find((service) => service.id === serviceId)?.name || 'שירות';
}

function getInstanceOutcomeStatus(instance) {
  if (instance?.status === 'no_show') return 'no_show';
  const hasParticipantNoShow = Array.isArray(instance?.participants)
    && instance.participants.some((participant) => participant?.participant_status === 'no_show');
  if (hasParticipantNoShow) return 'no_show';
  return instance?.status || '';
}

function groupInstancesByMonth(instances, descending = false) {
  const sorted = [...instances].sort((left, right) => {
    const leftTime = new Date(left.datetime_start).getTime();
    const rightTime = new Date(right.datetime_start).getTime();
    return descending ? rightTime - leftTime : leftTime - rightTime;
  });

  const groups = new Map();
  sorted.forEach((instance) => {
    const date = new Date(instance.datetime_start);
    if (Number.isNaN(date.getTime())) return;
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label: new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric' }).format(date),
        items: [],
      });
    }
    groups.get(key).items.push(instance);
  });

  return Array.from(groups.values()).sort((left, right) => (
    descending ? right.key.localeCompare(left.key) : left.key.localeCompare(right.key)
  ));
}

function Row({ label, value, muted = false }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-b-0">
      <div className="shrink-0 text-[12px] font-medium text-slate-500">{label}</div>
      <div className={cn('min-w-0 flex-1 text-[13px] text-slate-900', muted && 'text-slate-500')}>{value || '—'}</div>
    </div>
  );
}

function DenseStat({ label, value, accent = 'slate' }) {
  const accentClasses = {
    slate: 'border-slate-200 bg-white text-slate-900',
    blue: 'border-blue-200 bg-blue-50/70 text-blue-950',
    emerald: 'border-emerald-200 bg-emerald-50/70 text-emerald-950',
    amber: 'border-amber-200 bg-amber-50/70 text-amber-950',
  };

  return (
    <div className={cn('rounded-2xl border px-3 py-3 shadow-sm', accentClasses[accent] || accentClasses.slate)}>
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-bold leading-none">{value}</div>
    </div>
  );
}

function SectionCard({ title, description, action, children, className }) {
  return (
    <section className={cn('rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm', className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          {description ? <p className="mt-1 text-xs text-slate-500">{description}</p> : null}
        </div>
        {action || null}
      </div>
      {children}
    </section>
  );
}

function EmptyState({ title, body }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-5 text-center">
      <div className="text-sm font-medium text-slate-700">{title}</div>
      <div className="mt-1 text-xs text-slate-500">{body}</div>
    </div>
  );
}

function LessonRow({ instance, services }) {
  const outcome = getInstanceOutcomeStatus(instance);
  const isNoShow = outcome === 'no_show';
  const statusLabel = isNoShow ? 'לא הגיע' : (instance.status === 'scheduled' ? 'מתוכנן' : 'בוצע');
  const statusClassName = isNoShow
    ? 'border-amber-200 bg-amber-50 text-amber-800'
    : instance.status === 'scheduled'
      ? 'border-blue-200 bg-blue-50 text-blue-800'
      : 'border-emerald-200 bg-emerald-50 text-emerald-800';

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-bold text-slate-900">{getStudentName(instance)}</div>
          <div className="mt-1 text-xs text-slate-500">
            {getServiceName(services, instance.service_id, instance.service?.name || instance.service?.service_name)} • {formatDate(instance.datetime_start, {
              weekday: 'short',
              day: 'numeric',
              month: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
        </div>
        <span className={cn('rounded-full border px-2.5 py-1 text-xs font-bold', statusClassName)}>
          {statusLabel}
        </span>
      </div>
    </div>
  );
}

function MonthGroup({ groups, services, emptyTitle, emptyBody }) {
  if (groups.length === 0) {
    return <EmptyState title={emptyTitle} body={emptyBody} />;
  }

  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <div key={group.key} className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">{group.label}</h4>
            <span className="text-xs text-slate-500">{group.items.length}</span>
          </div>
          <div className="space-y-2">
            {group.items.map((instance) => (
              <LessonRow key={instance.id} instance={instance} services={services} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function UnifiedEmployeeList({ session, orgId, canLoad }) {
  const { activeOrg, members, updateMemberRole, enableDirectory, disableDirectory } = useOrg();
  // The office manages the employees; an instructor reads their own card. What opens or closes an
  // account (linking, inviting, enabling, disabling, the role in the org) is for an admin.
  const canManage = isAdminOrOffice(activeOrg?.membership?.role);
  const canManageAccounts = isAdminRole(activeOrg?.membership?.role);
  const sessionAccessToken = session?.access_token || null;
  const authSession = useMemo(() => (sessionAccessToken ? { access_token: sessionAccessToken } : null), [sessionAccessToken]);

  const [showWizard, setShowWizard] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showCapabilitiesDialog, setShowCapabilitiesDialog] = useState(false);
  const [showLinkDialog, setShowLinkDialog] = useState(false);
  const [inviteUserDialogOpen, setInviteUserDialogOpen] = useState(false);
  const [inviteUserEmployee, setInviteUserEmployee] = useState(null);
  const [inviteUserEmail, setInviteUserEmail] = useState('');
  const [inviteUserPendingConflict, setInviteUserPendingConflict] = useState(null);
  const [showRoleDialog, setShowRoleDialog] = useState(false);
  const [targetOrgRole, setTargetOrgRole] = useState('member');
  const [selectedEmployee, setSelectedEmployee] = useState(null);
  const detail = useListDetail('employee', NARROW_SCREEN_QUERY);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState(detail.openId || null);
  // Bumped when a rate was saved or cancelled, so the pay beside it is read again.
  const [ratesVersion, setRatesVersion] = useState(0);
  const [showInactive, setShowInactive] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterKey, setFilterKey] = useState(FILTER_ALL);
  const [activeTab, setActiveTab] = useState(TAB_KEYS.overview);
  const [actionState, setActionState] = useState(REQUEST.idle);
  const [pendingDeactivate, setPendingDeactivate] = useState(null);

  const { instructors, unlinkedMembers, loadingInstructors, instructorsError, refetchInstructors } = useInstructors({
    includeInactive: true,
    includeUnlinked: canManageAccounts,
    orgId,
    session,
    enabled: canLoad,
  });
  const { services } = useServices({ enabled: canLoad, orgId, session });

  useEffect(() => {
    if (!canLoad || !canManageAccounts) return undefined;
    enableDirectory();
    return () => {
      disableDirectory();
    };
  }, [canLoad, canManageAccounts, disableDirectory, enableDirectory]);

  const filteredEmployees = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return instructors
      .filter((employee) => showInactive || employee.is_active)
      .filter((employee) => {
        if (filterKey === FILTER_INSTRUCTORS) return getEmployeeType(employee) === 'instructor';
        if (filterKey === FILTER_OFFICE) return getEmployeeType(employee) === 'office';
        if (filterKey === FILTER_NO_USER) return !employee.user_id;
        return true;
      })
      .filter((employee) => {
        if (!query) return true;
        return [getEmployeeName(employee), employee.email, employee.phone, employee.employee_id]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(query);
      });
  }, [filterKey, instructors, searchTerm, showInactive]);

  const currentEmployee = useMemo(() => {
    if (!filteredEmployees.length) return null;
    return filteredEmployees.find((employee) => employee.id === selectedEmployeeId) || filteredEmployees[0];
  }, [filteredEmployees, selectedEmployeeId]);

  const membersByUserId = useMemo(() => {
    const map = new Map();
    (Array.isArray(members) ? members : []).forEach((member) => {
      if (member?.user_id) {
        map.set(member.user_id, member);
      }
    });
    return map;
  }, [members]);

  const currentEmployeeMembership = useMemo(() => {
    if (!currentEmployee?.user_id) return null;
    return membersByUserId.get(currentEmployee.user_id) || null;
  }, [currentEmployee, membersByUserId]);

  const currentEmployeeLinkedProfile = currentEmployeeMembership?.profile || null;
  const currentEmployeeProfileDifferences = useMemo(
    () => getEmployeeProfileDifferences(currentEmployee, currentEmployeeLinkedProfile),
    [currentEmployee, currentEmployeeLinkedProfile],
  );
  const hasEmployeePhone = Boolean(String(currentEmployee?.phone || '').trim());
  const hasLinkedProfilePhone = Boolean(String(currentEmployeeLinkedProfile?.phone || '').trim());
  const hasEmployeeEmail = Boolean(String(currentEmployee?.email || '').trim());
  const hasLinkedProfileEmail = Boolean(String(currentEmployeeLinkedProfile?.email || '').trim());
  const phoneValuesMatch = areSameContactValue(currentEmployee?.phone, currentEmployeeLinkedProfile?.phone);
  const emailValuesMatch = areSameContactValue(currentEmployee?.email, currentEmployeeLinkedProfile?.email);

  const currentEmployeeOrgRole = String(currentEmployeeMembership?.role || 'member').toLowerCase();
  const currentEmployeeRoleLabel = currentEmployeeOrgRole === 'owner'
    ? 'בעלים'
    : orgRoleOption(currentEmployeeOrgRole).label;
  const canManageCurrentEmployeeRole = Boolean(canManageAccounts && currentEmployeeMembership?.id && currentEmployeeOrgRole !== 'owner');

  useEffect(() => {
    if (currentEmployee?.id && currentEmployee.id !== selectedEmployeeId) {
      setSelectedEmployeeId(currentEmployee.id);
    }
  }, [currentEmployee, selectedEmployeeId]);

  useEffect(() => {
    if (!showRoleDialog) return;
    setTargetOrgRole(orgRoleOption(currentEmployeeOrgRole).value);
  }, [currentEmployeeOrgRole, showRoleDialog]);

  const openEmployeeEditor = useCallback((employee) => {
    setSelectedEmployee(employee);
    setShowEditDialog(true);
  }, []);

  // Both loads belong to a key, and a failed one is unknown: the counters show "—" and the lists say so.
  const loadOverview = useCallback(async () => {
    const today = todayKey();
    const payload = await authenticatedFetch('calendar/instances', {
      session: authSession,
      params: { org_id: orgId, start_date: today, end_date: shiftDate(today, 6) },
    });
    return Array.isArray(payload) ? payload : [];
  }, [authSession, orgId]);
  const overview = useKeyedLoad({ loadKey: orgId || '', load: loadOverview, enabled: Boolean(canLoad && orgId) });
  const overviewInstances = useMemo(() => overview.data || [], [overview.data]);
  const fetchOverviewInstances = overview.reload;

  const currentInstructorId = currentEmployee && getEmployeeType(currentEmployee) === 'instructor' ? currentEmployee.id : '';
  const loadEmployeeLessons = useCallback(async () => {
    const today = calendarDateFromDateKey(firstDayOfMonth(todayKey()));
    const payload = await authenticatedFetch('calendar/instances', {
      session: authSession,
      params: {
        org_id: orgId,
        start_date: dateKeyFromCalendarDate(startOfMonth(addMonths(today, -5))),
        end_date: dateKeyFromCalendarDate(endOfMonth(addMonths(today, 2))),
        instructor_id: currentInstructorId,
      },
    });
    return Array.isArray(payload) ? payload : [];
  }, [authSession, currentInstructorId, orgId]);
  const employeeLessons = useKeyedLoad({
    loadKey: `${orgId}:${currentInstructorId}`,
    load: loadEmployeeLessons,
    enabled: Boolean(canLoad && orgId && currentInstructorId),
  });
  const employeeInstances = useMemo(() => employeeLessons.data || [], [employeeLessons.data]);
  const lessonCount = (count) => (!currentInstructorId || employeeLessons.ready ? count : '—');

  const selectEmployee = (employeeId) => {
    setSelectedEmployeeId(employeeId);
    detail.open(employeeId);
  };
  // On a phone the list and the card take turns. Whoever has one card only, their own, sees it at once.
  const ownCardOnly = !canManage && filteredEmployees.length === 1;
  const shown = detail.shown(currentEmployee?.id === detail.openId);

  const handleSyncFromLinkedProfile = useCallback(async () => {
    if (!currentEmployee?.id || !currentEmployeeLinkedProfile) return;

    const profileFirstName = String(currentEmployeeLinkedProfile.first_name || '').trim();
    const profileLastName = String(currentEmployeeLinkedProfile.last_name || '').trim();
    const profileEmail = String(currentEmployeeLinkedProfile.email || '').trim();
    const profilePhone = String(currentEmployeeLinkedProfile.phone || '').trim();

    setActionState(REQUEST.loading);
    try {
      await authenticatedFetch('instructors', {
        session,
        method: 'PUT',
        body: {
          org_id: orgId,
          instructor_id: currentEmployee.id,
          first_name: profileFirstName || currentEmployee.first_name || '',
          last_name: profileLastName || currentEmployee.last_name || null,
          email: profileEmail || currentEmployee.email || null,
          phone: profilePhone || currentEmployee.phone || null,
        },
      });
      toast.success('פרטי העובד סונכרנו מפרופיל המשתמש.');
      await refetchInstructors();
      await fetchOverviewInstances();
    } catch (error) {
      console.error('Failed to sync employee from linked profile', error);
      toast.apiError(error, { fallback: 'סנכרון מפרופיל המשתמש נכשל.' });
    } finally {
      setActionState(REQUEST.idle);
    }
  }, [currentEmployee, currentEmployeeLinkedProfile, fetchOverviewInstances, orgId, refetchInstructors, session]);

  const summary = useMemo(() => ({
    activeEmployees: instructors.filter((employee) => employee.is_active).length,
    missingUser: instructors.filter((employee) => employee.is_active && !employee.user_id).length,
    upcomingLessons: overviewInstances.filter((instance) => instance.status === 'scheduled').length,
  }), [instructors, overviewInstances]);

  const employeeActivities = useMemo(() => {
    const map = new Map();
    overviewInstances.forEach((instance) => {
      const current = map.get(instance.instructor_employee_id) || { scheduled: 0, completed: 0 };
      if (instance.status === 'scheduled') current.scheduled += 1;
      if (instance.status === 'completed') current.completed += 1;
      map.set(instance.instructor_employee_id, current);
    });
    return map;
  }, [overviewInstances]);

  const todayStart = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }, []);

  const upcomingInstances = useMemo(() => employeeInstances.filter((instance) => {
    if (instance.status !== 'scheduled') return false;
    const start = new Date(instance.datetime_start);
    return !Number.isNaN(start.getTime()) && start >= todayStart;
  }), [employeeInstances, todayStart]);

  const historyInstances = useMemo(() => employeeInstances.filter((instance) => {
    const outcome = getInstanceOutcomeStatus(instance);
    return outcome === 'completed' || outcome === 'no_show';
  }), [employeeInstances]);

  const upcomingMonthGroups = useMemo(() => groupInstancesByMonth(upcomingInstances, false), [upcomingInstances]);
  const historyMonthGroups = useMemo(() => groupInstancesByMonth(historyInstances, true), [historyInstances]);

  const currentEmployeeServices = useMemo(() => (
    (currentEmployee?.service_capabilities || []).map((capability) => ({
      ...capability,
      service: services.find((service) => service.id === capability.service_id) || null,
      name: getServiceName(services, capability.service_id),
      availabilitySummary: getAvailabilitySummary(capability.availability_windows),
      paymentBasisLabel: getServiceCompensationBasisLabel(
        services.find((service) => service.id === capability.service_id)?.payment_model,
      ),
    }))
  ), [currentEmployee, services]);

  const currentEmployeeMissingItems = useMemo(() => {
    if (!currentEmployee) return [];
    const items = [];
    if (!currentEmployee.phone) items.push('טלפון');
    if (!currentEmployee.email) items.push('דוא״ל');
    if (!currentEmployee.start_date) items.push('תאריך התחלה');
    if (!currentEmployee.employee_id) items.push('מספר עובד');
    if (currentEmployee.setup_incomplete) items.push('שירותים ושעות עבודה');
    return items;
  }, [currentEmployee]);

  const currentEmployeeMissingCount = useMemo(() => currentEmployeeMissingItems.length, [currentEmployeeMissingItems]);

  const currentEmployeeSetupIncomplete = Boolean(currentEmployee?.setup_incomplete);

  const handleLinkUser = useCallback((employee) => {
    setInviteUserEmployee(employee);
    setInviteUserEmail(employee?.email || '');
    setInviteUserPendingConflict(null);
    setInviteUserDialogOpen(true);
  }, []);

  const handleInviteUserSubmit = useCallback(async ({ resendPending = false } = {}) => {
    if (!inviteUserEmployee?.id || !inviteUserEmail.trim()) return;
    setActionState(REQUEST.loading);
    try {
      const result = await authenticatedFetch('instructors-link-user', {
        session,
        method: 'POST',
        body: {
          org_id: orgId,
          instructor_id: inviteUserEmployee.id,
          email: inviteUserEmail.trim(),
          resend_pending: resendPending,
        },
      });
      if (result?.user_exists) {
        toast.success(resendPending
          ? 'ההזמנה חודשה. למשתמש כבר יש חשבון והוא יכול להתחבר כדי לאשר את ההזמנה.'
          : 'ההזמנה נוצרה. למשתמש כבר יש חשבון והוא יכול להתחבר כדי לאשר את ההזמנה.');
      } else {
        toast.success(resendPending ? 'ההזמנה נשלחה מחדש בהצלחה.' : 'ההזמנה נשלחה בהצלחה.');
      }
      setInviteUserPendingConflict(null);
      setInviteUserDialogOpen(false);
      setInviteUserEmployee(null);
      setInviteUserEmail('');
      await refetchInstructors();
    } catch (error) {
      console.error('Failed to link user', error);
      if (publicErrorCode(error) === 'invitation_already_pending') {
        setInviteUserPendingConflict({
          email: inviteUserEmail.trim(),
          expiresAt: error?.data?.expires_at || null,
        });
      } else {
        toast.apiError(error, { fallback: 'שליחת ההזמנה נכשלה.' });
      }
    } finally {
      setActionState(REQUEST.idle);
    }
  }, [inviteUserEmail, inviteUserEmployee, orgId, refetchInstructors, session]);

  const handleCreateEmployeeForMember = async (member) => {
    setActionState(REQUEST.loading);
    try {
      const fullName = member?.profile?.full_name || '';
      const parts = fullName.split(' ').filter(Boolean);
      await authenticatedFetch('instructors', {
        session,
        method: 'POST',
        body: {
          org_id: orgId,
          user_id: member.user_id,
          employee_id: member.user_id,
          employee_type: 'office',
          first_name: parts[0] || member?.profile?.email || 'משתמש',
          last_name: parts.length > 1 ? parts.slice(1).join(' ') : '',
          email: member?.profile?.email || undefined,
        },
      });
      toast.success('נוצר עובד חדש עבור חבר הארגון.');
      await refetchInstructors();
    } catch (error) {
      console.error('Failed to create employee for member', error);
      toast.apiError(error, { fallback: 'יצירת כרטיס העובד נכשלה.' });
    } finally {
      setActionState(REQUEST.idle);
    }
  };

  const handleLinkDialogSuccess = async () => {
    await refetchInstructors();
  };

  const handleToggleActive = async (employee, nextIsActive) => {
    setActionState(REQUEST.loading);
    try {
      let saved;
      if (nextIsActive) {
        saved = await authenticatedFetch('instructors', {
          session,
          method: 'PUT',
          body: { org_id: orgId, instructor_id: employee.id, is_active: true },
        });
      } else {
        saved = await authenticatedFetch('instructors', {
          session,
          method: 'DELETE',
          body: { org_id: orgId, instructor_id: employee.id },
        });
      }
      if (saved?.account_access === 'admin_kept') {
        toast.warning('העובד הושבת, אבל הגישה למערכת נשארה פתוחה כי זהו חשבון ניהול. לסגירת הגישה יש לשנות קודם את ההרשאה בארגון.');
      } else {
        toast.success(nextIsActive ? 'העובד הופעל מחדש.' : 'העובד הושבת.');
      }
      await refetchInstructors();
    } catch (error) {
      console.error('Failed to update employee active state', error);
      toast.apiError(error, { fallback: 'עדכון סטטוס העובד נכשל.' });
    } finally {
      setActionState(REQUEST.idle);
    }
  };

  const handleSaveOrgRole = useCallback(async () => {
    if (!currentEmployeeMembership?.id) return;
    if (targetOrgRole === currentEmployeeOrgRole) {
      setShowRoleDialog(false);
      return;
    }

    setActionState(REQUEST.loading);
    try {
      await updateMemberRole(currentEmployeeMembership.id, targetOrgRole);
      toast.success(`ההרשאה עודכנה: ${orgRoleOption(targetOrgRole).label}.`);
      setShowRoleDialog(false);
    } catch (error) {
      console.error('Failed to update employee org role', error);
      toast.apiError(error, { fallback: 'עדכון הרשאת הארגון נכשל.' });
    } finally {
      setActionState(REQUEST.idle);
    }
  }, [currentEmployeeMembership, currentEmployeeOrgRole, targetOrgRole, updateMemberRole]);

  if (!canLoad) {
    return <div className="rounded-3xl border border-slate-200 bg-white p-6 text-sm text-slate-600">אין חיבור לשרת. יש לרענן את הדף ולנסות שוב.</div>;
  }

  if (loadingInstructors && instructors.length === 0) {
    return (
      <div className="flex items-center justify-center gap-3 rounded-3xl border border-slate-200 bg-white p-10">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <span role="status" className="text-sm text-slate-600">טוענים את העובדים...</span>
      </div>
    );
  }

  if (instructorsError) {
    return (
      <LoadFailedNotice
        className="rounded-2xl border border-red-200 bg-red-50"
        message="לא הצלחנו לטעון את העובדים."
        onRetry={refetchInstructors}
        retrying={loadingInstructors}
      />
    );
  }

  return (
    <div className="antialiased text-foreground">
      <div className="grid gap-3 lg:grid-cols-[minmax(260px,300px)_minmax(0,1fr)]">
        {shown.list && !(ownCardOnly && detail.narrow) ? (
        <aside className="rounded-2xl border border-slate-200 bg-blue-50/30 shadow-sm lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-6rem)] lg:overflow-hidden lg:flex lg:flex-col">
          <div className="shrink-0 space-y-2 border-b border-slate-200/80 p-3">
            <div className="hidden grid-cols-2 gap-2 lg:grid">
              <DenseStat label="פעילים" value={summary.activeEmployees} accent="blue" />
              <DenseStat label="חסרי משתמש" value={summary.missingUser} accent="amber" />
            </div>
            <div className="hidden lg:block">
              <DenseStat label="שיעורים השבוע" value={overview.ready ? summary.upcomingLessons : '—'} accent="emerald" />
            </div>
            <p className="text-xs text-slate-600 lg:hidden">
              {summary.activeEmployees} פעילים · {summary.missingUser} חסרי משתמש · {overview.ready ? summary.upcomingLessons : '—'} שיעורים השבוע
            </p>
            {canManage ? (
            <div className="lg:rounded-2xl lg:border lg:border-slate-200 lg:bg-white lg:p-2 lg:shadow-sm">
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
                <Button onClick={() => setShowWizard(true)} size="sm" className="w-full justify-center">
                  <UserPlus className="me-2 h-4 w-4" />
                  עובד חדש
                </Button>
                <Button variant="outline" size="sm" onClick={() => setShowInactive((prev) => !prev)} className="w-full">
                  {showInactive ? 'הסתרת מושבתים' : 'הצגת מושבתים'}
                </Button>
              </div>
            </div>
            ) : null}
            <div className="relative">
              <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                aria-label="חיפוש עובדים"
                placeholder="חיפוש לפי שם, טלפון או מספר עובד"
                className="bg-white pe-9"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FILTERS.map((filter) => (
                <button
                  key={filter.key}
                  type="button"
                  aria-pressed={filterKey === filter.key}
                  onClick={() => setFilterKey(filter.key)}
                  className={cn(
                    'min-h-10 rounded-xl border px-3 py-1.5 text-xs font-bold transition sm:min-h-0',
                    filterKey === filter.key
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300',
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1 overflow-y-auto px-2.5 py-2.5 lg:flex-1 lg:min-h-0">
            {filteredEmployees.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white/60 p-4 text-center text-sm text-slate-500">
                {canManage ? 'לא נמצאו עובדים.' : 'אין כרטיס עובד שמחובר לחשבון הזה.'}
              </div>
            )}
            {filteredEmployees.map((employee) => {
              const isSelected = employee.id === (currentEmployee?.id ?? null);
              const activity = employeeActivities.get(employee.id);
              const primaryService = (employee.service_capabilities || [])[0];
              const primaryServiceName = primaryService ? getServiceName(services, primaryService.service_id) : null;

              return (
                <button
                  key={employee.id}
                  type="button"
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => selectEmployee(employee.id)}
                  className={cn(
                    'w-full rounded-2xl border px-3 py-2 text-start transition',
                    isSelected
                      ? 'border-blue-300/70 bg-gradient-to-b from-white to-blue-50/60 shadow-[0_12px_28px_-20px_rgba(15,23,42,0.28)]'
                      : 'border-slate-200 bg-white shadow-sm hover:border-slate-300',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-bold text-slate-900">{getEmployeeName(employee)}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {getEmployeeTypeLabel(employee)} • {employee.is_active ? 'פעיל' : 'מושבת'}
                      </div>
                    </div>
                    {!employee.user_id ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-700">
                        {employee.metadata?.invitation_pending ? 'הוזמן/ה' : 'ללא משתמש'}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1">
                    {primaryServiceName ? (
                      <span className="rounded-full bg-blue-100/90 px-2 py-px text-xs font-bold text-blue-700">
                        {primaryServiceName}
                      </span>
                    ) : null}
                    {activity?.scheduled ? (
                      <span className="rounded-full bg-emerald-100/90 px-2 py-px text-xs font-bold text-emerald-700">
                        השבוע {activity.scheduled}
                      </span>
                    ) : null}
                    {(employee.service_capabilities || []).length > 1 ? (
                      <span className="rounded-full bg-slate-100 px-2 py-px text-xs font-bold text-slate-600">
                        +{employee.service_capabilities.length - 1} שירותים
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}

            {unlinkedMembers.length > 0 && (
              <div className="mt-2 rounded-2xl border border-amber-200 bg-amber-50 px-2.5 py-2.5">
                <div className="text-xs font-bold text-amber-900">{unlinkedMembers.length} חברי ארגון ללא כרטיס עובד</div>
                <div className="mt-2 space-y-1">
                  {unlinkedMembers.slice(0, 3).map((member) => (
                    <div key={member.user_id} className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white/80 px-2.5 py-2">
                      <div className="min-w-0 flex-1 truncate text-xs font-medium text-slate-900">
                        {member.profile?.full_name || member.profile?.email || 'ללא שם'}
                      </div>
                      <Button size="sm" variant="outline" onClick={() => handleCreateEmployeeForMember(member)} disabled={actionState === REQUEST.loading}>
                        <UserPlus className="me-1.5 h-3.5 w-3.5" />
                        יצירת כרטיס
                      </Button>
                    </div>
                  ))}
                  {unlinkedMembers.length > 3 ? (
                    <div className="px-1 text-xs text-amber-900">ועוד {unlinkedMembers.length - 3}</div>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </aside>
        ) : null}

        {shown.details || ownCardOnly ? (
        <div className="min-w-0 space-y-3">
          {shown.back && !ownCardOnly ? <BackToListButton onClick={detail.close}>חזרה לעובדים</BackToListButton> : null}
          {!currentEmployee ? (
            <div className="flex min-h-[40vh] items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white p-8">
              <p className="text-sm text-slate-500">יש לבחור עובד מהרשימה כדי לראות את הפרטים.</p>
            </div>
          ) : (
            <>
              <section className="rounded-2xl border border-slate-200 bg-gradient-to-bl from-white to-blue-50/40 px-4 py-4 shadow-sm">
                <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
                  <div className="flex items-start gap-3">
                    <Avatar className="h-14 w-14 shrink-0 rounded-2xl">
                      <AvatarFallback className="rounded-2xl bg-gradient-to-br from-blue-500 to-blue-400 text-lg font-bold tracking-tight text-white">
                        {getInitials(currentEmployee)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        <Badge>{getEmployeeTypeLabel(currentEmployee)}</Badge>
                        <Badge variant={currentEmployee.is_active ? 'default' : 'secondary'}>
                          {currentEmployee.is_active ? 'פעיל' : 'מושבת'}
                        </Badge>
                        {currentEmployee.user_id ? <Badge variant="outline">משתמש מחובר</Badge> : <Badge variant="outline">{invitedLabel(currentEmployee) || 'ללא משתמש'}</Badge>}
                      </div>
                      <h2 className="text-2xl font-bold leading-tight text-slate-950">{getEmployeeName(currentEmployee)}</h2>
                      <div className="mt-1 flex flex-wrap gap-2 text-xs text-slate-500">
                        {currentEmployee.employee_id ? <span>עובד #{currentEmployee.employee_id}</span> : null}
                        {currentEmployee.phone ? <span>{currentEmployee.phone}</span> : null}
                        {currentEmployee.email ? <span>{currentEmployee.email}</span> : null}
                        {currentEmployee.start_date ? <span>התחלה: {formatDate(currentEmployee.start_date)}</span> : null}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {currentEmployeeServices.map((capability) => (
                          <span key={capability.service_id} className="rounded-full bg-blue-100/80 px-2.5 py-1 text-xs font-bold text-blue-700">
                            {capability.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canManage ? (
                    <Button size="sm" onClick={() => openEmployeeEditor(currentEmployee)}>
                      <Settings className="me-2 h-4 w-4" />
                      עריכת עובד
                    </Button>
                    ) : null}
                    {currentEmployee.phone ? (
                      <Button size="sm" variant="outline" onClick={() => window.open(getWhatsAppLink(currentEmployee), '_blank', 'noopener,noreferrer')}>
                        <MessageCircle className="me-2 h-4 w-4" />
                        WhatsApp
                      </Button>
                    ) : null}
                    {canManageAccounts && !currentEmployee.user_id ? (
                      <Button size="sm" variant="outline" onClick={() => setShowLinkDialog(true)} disabled={actionState === REQUEST.loading || unlinkedMembers.length === 0}>
                        <Link2 className="me-2 h-4 w-4" />
                        קישור לחבר ארגון
                      </Button>
                    ) : null}
                    {canManageAccounts && !currentEmployee.user_id ? (
                      <Button size="sm" variant="outline" onClick={() => handleLinkUser(currentEmployee)} disabled={actionState === REQUEST.loading}>
                        <MailPlus className="me-2 h-4 w-4" />
                        {currentEmployee.metadata?.invitation_pending ? 'שליחת ההזמנה שוב' : 'הזמנת משתמש'}
                      </Button>
                    ) : null}
                    {!canManageAccounts ? null : currentEmployee.is_active ? (
                      <Button size="sm" variant="outline" onClick={() => setPendingDeactivate(currentEmployee)} disabled={actionState === REQUEST.loading}>
                        <UserX className="me-2 h-4 w-4 text-red-600" />
                        השבתה
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => handleToggleActive(currentEmployee, true)} disabled={actionState === REQUEST.loading}>
                        <RotateCcw className="me-2 h-4 w-4 text-green-600" />
                        הפעלה מחדש
                      </Button>
                    )}
                  </div>
                </div>
              </section>

              <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
                <DenseStat label="שיעורים השבוע" value={overview.ready ? employeeActivities.get(currentEmployee.id)?.scheduled ?? 0 : '—'} accent="blue" />
                <DenseStat label="שיעורים עתידיים" value={lessonCount(upcomingInstances.length)} accent="emerald" />
                <DenseStat label="שיעורי עבר" value={lessonCount(historyInstances.length)} accent="slate" />
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      disabled={currentEmployeeMissingCount === 0}
                      className={cn(
                        'rounded-2xl border px-3 py-3 text-start shadow-sm transition-all duration-150',
                        currentEmployeeMissingCount > 0
                          ? 'cursor-pointer border-amber-200 bg-amber-50/70 text-amber-950 hover:shadow-md hover:scale-[1.02] active:scale-[0.99]'
                          : 'border-slate-200 bg-white text-slate-900'
                      )}
                    >
                      <span className="block text-xs font-medium text-slate-600">חוסרים בכרטיס</span>
                      <span className="mt-1 block text-xl font-bold leading-none">{currentEmployeeMissingCount}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-56 space-y-3 p-3">
                    <p className="text-xs font-semibold text-slate-700">שדות חסרים בכרטיס:</p>
                    <ul className="space-y-1">
                      {currentEmployeeMissingItems.map((item) => (
                        <li key={item} className="flex items-center gap-2 text-xs text-slate-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    {canManage ? (
                    <Button size="sm" className="w-full" onClick={() => openEmployeeEditor(currentEmployee)}>
                      <Settings className="me-2 h-3 w-3" />
                      עריכת כרטיס העובד
                    </Button>
                    ) : null}
                  </PopoverContent>
                </Popover>
              </div>

              <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <TabsList className="flex h-auto w-full justify-start gap-1 overflow-x-auto rounded-2xl bg-slate-100/80 p-1">
                  <TabsTrigger value={TAB_KEYS.overview} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">סקירה</TabsTrigger>
                  <TabsTrigger value={TAB_KEYS.schedule} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">לו״ז</TabsTrigger>
                  <TabsTrigger value={TAB_KEYS.attendance} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">נוכחות</TabsTrigger>
                  {canManage ? <TabsTrigger value={TAB_KEYS.finance} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">פיננסים</TabsTrigger> : null}
                  <TabsTrigger value={TAB_KEYS.documents} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">מסמכים</TabsTrigger>
                  <TabsTrigger value={TAB_KEYS.activity} className="min-h-10 rounded-xl px-4 py-2 text-xs sm:min-h-0">פעילות</TabsTrigger>
                </TabsList>
                <TabsContent value={TAB_KEYS.overview} className="space-y-3">
                  {canManage && currentEmployeeSetupIncomplete ? (
                    <SectionCard title="השלמת הגדרת מדריך" description="העובד מסומן כמדריך אבל חסרים לו חלונות זמינות או שירותים פעילים">
                      <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-3 py-3 text-sm text-amber-900">
                        כדי שהעובד יהיה מוכן לשיבוץ, יש להשלים לפחות שירות אחד וחלונות זמינות לשירות.
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => setShowCapabilitiesDialog(true)}>
                          <Clock className="me-2 h-4 w-4" />
                          השלמת זמינות
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setShowCapabilitiesDialog(true)}>
                          <Briefcase className="me-2 h-4 w-4" />
                          השלמת שירותים
                        </Button>
                      </div>
                    </SectionCard>
                  ) : null}
                  <div className="grid gap-3 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,0.9fr)]">
                    <SectionCard
                      title="כרטיס עובד"
                      description="זהות, קישור משתמש ופרטי העסקה בסיסיים"
                      action={(
                        <div className="flex flex-wrap gap-2">
                          {canManageCurrentEmployeeRole ? (
                            <Button size="sm" variant="outline" onClick={() => setShowRoleDialog(true)}>
                              <Shield className="me-2 h-4 w-4" />
                              שינוי הרשאה
                            </Button>
                          ) : null}
                          {canManage ? (
                          <Button size="sm" variant="outline" onClick={() => openEmployeeEditor(currentEmployee)}>
                            <Settings className="me-2 h-4 w-4" />
                            עריכה
                          </Button>
                          ) : null}
                        </div>
                      )}
                    >
                      <div className="grid gap-x-4 gap-y-0 md:grid-cols-2">
                        <Row label="שם מלא" value={getEmployeeName(currentEmployee)} />
                        <Row label="קישור משתמש" value={currentEmployee.user_id ? 'מחובר לחשבון פעיל' : 'ללא משתמש מקושר'} />
                        {canManageAccounts ? (
                          <Row
                            label="הרשאה במערכת"
                            value={currentEmployee.user_id ? currentEmployeeRoleLabel : 'אין משתמש מקושר'}
                            muted={!currentEmployee.user_id || !currentEmployeeMembership}
                          />
                        ) : null}
                        <Row label="טלפון" value={currentEmployee.phone} />
                        <Row label="דוא״ל" value={currentEmployee.email} />
                        <Row label="תאריך התחלה" value={formatDate(currentEmployee.start_date)} />
                        {currentEmployee.end_date ? <Row label="יום עבודה אחרון" value={formatDate(currentEmployee.end_date)} /> : null}
                        <Row label="מספר עובד" value={currentEmployee.employee_id} />
                        <Row label="סוג עובד" value={getEmployeeTypeLabel(currentEmployee)} />
                      </div>
                    </SectionCard>

                    <div className="space-y-3">
                      {currentEmployee.user_id && currentEmployeeLinkedProfile ? (
                        <SectionCard
                          title="פרופיל משתמש מקושר"
                          description="נתוני החשבון האישי של המשתמש נשמרים בנפרד מכרטיס העובד הארגוני"
                          action={canManage && currentEmployeeProfileDifferences.length > 0 ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={handleSyncFromLinkedProfile}
                              disabled={actionState === REQUEST.loading}
                            >
                              {actionState === REQUEST.loading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <RotateCcw className="me-2 h-4 w-4" />}
                              העתקה לכרטיס העובד
                            </Button>
                          ) : null}
                        >
                          <div className="space-y-3">
                            <div className="grid gap-x-4 gap-y-0 md:grid-cols-2">
                              <Row label="שם בחשבון" value={getLinkedProfileName(currentEmployeeLinkedProfile)} />
                              <Row label="טלפון בחשבון" value={currentEmployeeLinkedProfile.phone} />
                              <Row label="דוא״ל בחשבון" value={currentEmployeeLinkedProfile.email} />
                              <Row
                                label="סטטוס התאמה"
                                value={currentEmployeeProfileDifferences.length === 0 ? 'תואם לכרטיס העובד' : 'נמצאו הבדלים מול כרטיס העובד'}
                                muted={currentEmployeeProfileDifferences.length === 0}
                              />
                            </div>
                            {currentEmployeeProfileDifferences.length > 0 ? (
                              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-3 py-3 text-xs text-amber-900">
                                נמצאו הבדלים ב-{currentEmployeeProfileDifferences.includes('name') ? 'שם' : ''}
                                {currentEmployeeProfileDifferences.includes('name') && currentEmployeeProfileDifferences.length > 1 ? ', ' : ''}
                                {currentEmployeeProfileDifferences.includes('phone') ? 'טלפון' : ''}
                                {currentEmployeeProfileDifferences.includes('phone') && currentEmployeeProfileDifferences.includes('email') ? ', ' : ''}
                                {currentEmployeeProfileDifferences.includes('email') ? 'דוא״ל' : ''}.
                                אפשר לסנכרן ידנית את פרטי פרופיל המשתמש אל כרטיס העובד.
                              </div>
                            ) : (
                              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-3 py-3 text-xs text-emerald-900">
                                פרטי כרטיס העובד כבר תואמים לפרופיל המשתמש המקושר.
                              </div>
                            )}
                          </div>
                        </SectionCard>
                      ) : null}

                      <SectionCard title="תקשורת" description="פעולות מיידיות מול העובד">
                        <div className="grid gap-2">
                          {hasEmployeePhone ? (
                            <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900">
                                  {phoneValuesMatch && hasLinkedProfilePhone ? 'טלפון' : 'טלפון בכרטיס העובד'}
                                </div>
                                <div className="text-xs text-slate-500">{currentEmployee.phone}</div>
                              </div>
                              <Button size="sm" variant="outline" asChild>
                                <a href={`tel:${currentEmployee.phone}`}><Phone className="me-2 h-4 w-4" />חיוג</a>
                              </Button>
                            </div>
                          ) : null}
                          {hasLinkedProfilePhone && (!hasEmployeePhone || !phoneValuesMatch) ? (
                            <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900">WhatsApp של המשתמש המקושר</div>
                                <div className="text-xs text-slate-500">{currentEmployeeLinkedProfile.phone}</div>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => window.open(getWhatsAppLink({ ...currentEmployee, phone: currentEmployeeLinkedProfile.phone }), '_blank', 'noopener,noreferrer')}
                              >
                                <MessageCircle className="me-2 h-4 w-4" />
                                שליחה
                              </Button>
                            </div>
                          ) : null}
                          {hasEmployeeEmail ? (
                            <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900">
                                  {emailValuesMatch && hasLinkedProfileEmail ? 'דוא״ל' : 'דוא״ל בכרטיס העובד'}
                                </div>
                                <div className="text-xs text-slate-500">{currentEmployee.email}</div>
                              </div>
                              <Button size="sm" variant="outline" asChild>
                                <a href={`mailto:${currentEmployee.email}`}>שליחת דוא״ל</a>
                              </Button>
                            </div>
                          ) : null}
                          {hasLinkedProfileEmail && (!hasEmployeeEmail || !emailValuesMatch) ? (
                            <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900">דוא״ל של המשתמש המקושר</div>
                                <div className="text-xs text-slate-500">{currentEmployeeLinkedProfile.email}</div>
                              </div>
                              <Button size="sm" variant="outline" asChild>
                                <a href={`mailto:${currentEmployeeLinkedProfile.email}`}>שליחת דוא״ל</a>
                              </Button>
                            </div>
                          ) : null}
                          {!hasEmployeePhone && !hasEmployeeEmail && !hasLinkedProfilePhone && !hasLinkedProfileEmail ? (
                            <EmptyState title="אין פרטי קשר" body="אפשר להוסיף טלפון או דוא״ל בכרטיס העובד." />
                          ) : null}
                        </div>
                      </SectionCard>

                      <SectionCard title="הערות" description="מידע תפעולי פנימי">
                        <div className="min-h-[72px] rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-sm text-slate-700">
                          {currentEmployee.notes || 'אין הערות פנימיות.'}
                        </div>
                      </SectionCard>

                    </div>
                  </div>

                  <div className="grid gap-3 xl:grid-cols-2">
                    <SectionCard
                      title="זמינות"
                      description={getEmployeeType(currentEmployee) === 'instructor' ? 'חלונות זמינות לפי שירות' : 'ימי עבודה שבועיים של העובד'}
                      action={!canManage ? null : getEmployeeType(currentEmployee) === 'instructor' ? (
                        <Button size="sm" variant="outline" onClick={() => setShowCapabilitiesDialog(true)}>
                          <Clock className="me-2 h-4 w-4" />
                          ניהול זמינות
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => openEmployeeEditor(currentEmployee)}>
                          <Clock className="me-2 h-4 w-4" />
                          עריכת זמינות
                        </Button>
                      )}
                    >
                      {getEmployeeType(currentEmployee) === 'instructor' ? (
                        <div className="space-y-2">
                          {currentEmployeeServices.length > 0 ? currentEmployeeServices.map((capability) => (
                            <div key={capability.service_id} className="rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-3">
                              <div className="text-sm font-bold text-slate-900">{capability.name}</div>
                              <div className="mt-1 text-xs text-slate-500">
                                {capability.setup_incomplete ? 'נדרשת הגדרת זמינות' : `ימי זמינות ${capability.availabilitySummary || '—'}`}
                              </div>
                            </div>
                          )) : (
                            <EmptyState title="אין שירותים מוגדרים" body="אחרי הוספת שירות אפשר להגדיר לו זמינות." />
                          )}
                        </div>
                      ) : null}
                      {availabilityFacts(currentEmployee).length > 0 ? (
                        <div className="space-y-0" data-employee-availability-facts>
                          {availabilityFacts(currentEmployee).map((fact) => <Row key={fact.key} label={fact.label} value={fact.value} />)}
                        </div>
                      ) : null}
                    </SectionCard>

                    <SectionCard
                      title="שירותים ויכולות"
                      description="שירותים זמינים, קיבולת ואופן תשלום. התעריפים עצמם וההיסטוריה שלהם נמצאים בלשונית פיננסים"
                      action={canManage && getEmployeeType(currentEmployee) === 'instructor' ? (
                        <Button size="sm" variant="outline" onClick={() => setShowCapabilitiesDialog(true)}>
                          <Briefcase className="me-2 h-4 w-4" />
                          ניהול שירותים
                        </Button>
                      ) : null}
                    >
                      {currentEmployeeServices.length > 0 ? (
                        <div className="space-y-2">
                          {currentEmployeeServices.map((capability) => (
                            <div key={capability.service_id} className="rounded-2xl border border-slate-200 bg-slate-50/60 px-3 py-3">
                              <div className="text-sm font-bold text-slate-900">{capability.name}</div>
                              <div className="mt-1 text-xs text-slate-500">
                                קיבולת {capability.max_students || 1} • תשלום {capability.paymentBasisLabel} • {capability.setup_incomplete ? 'זמינות חסרה' : `ימי זמינות ${capability.availabilitySummary || '—'}`}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <EmptyState title="אין שירותים מוגדרים" body="אחרי הוספת שירות אפשר להגדיר לו קיבולת וזמינות." />
                      )}
                    </SectionCard>
                  </div>
                </TabsContent>

                <TabsContent value={TAB_KEYS.schedule} className="space-y-3">
                  <div className="grid gap-3 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                    <SectionCard
                      title="שיעורים קרובים"
                      description="עד סוף החודש שאחרי הבא"
                      action={canManage && getEmployeeType(currentEmployee) === 'instructor' ? (
                        <Button size="sm" variant="outline" onClick={() => setShowCapabilitiesDialog(true)}>
                          <Calendar className="me-2 h-4 w-4" />
                          זמינות
                        </Button>
                      ) : null}
                    >
                      {employeeLessons.loading ? (
                        <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />טוענים את השיעורים...</div>
                      ) : employeeLessons.failed ? (
                        <LoadFailedNotice message="לא הצלחנו לטעון את השיעורים." error={employeeLessons.error} onRetry={employeeLessons.reload} />
                      ) : getEmployeeType(currentEmployee) !== 'instructor' ? (
                        <EmptyState title="אין לו״ז למשרה משרדית" body="כרטיס זה לא משויך ללוח שיעורים של מדריך." />
                      ) : (
                        <MonthGroup groups={upcomingMonthGroups} services={services} emptyTitle="אין שיעורים מתוכננים" emptyBody="אין שיעורים בחודשיים הקרובים." />
                      )}
                    </SectionCard>

                    <SectionCard title="הגדרות תזמון" description="זמינות לפי שירות, שירותים פעילים וסטטוס ההשלמה">
                      {getEmployeeType(currentEmployee) === 'instructor' ? (
                        <div className="space-y-0">
                          <Row label="מספר שירותים" value={`${currentEmployeeServices.length}`} />
                          <Row label="שירות ראשון" value={currentEmployeeServices[0]?.name || '—'} />
                          <Row label="סטטוס זמינות" value={currentEmployeeSetupIncomplete ? 'נדרשת השלמה' : 'תקין'} />
                        </div>
                      ) : (
                        <EmptyState title="אין הגדרות מדריך" body="רק מדריכים משתמשים בשירותים וזמינות לפי שירות." />
                      )}
                    </SectionCard>
                  </div>

                  <SectionCard
                    title="היסטוריית שיעורים"
                    action={
                      <Popover>
                        <PopoverTrigger asChild>
                          <button type="button" aria-label="מה כלול בהיסטוריה" className="flex h-9 w-9 items-center justify-center rounded-full text-slate-500 hover:text-slate-700">
                            <HelpCircle className="h-4 w-4" />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent side="top" align="end" className="max-w-[220px] p-2 text-center text-xs text-slate-700">
                          כולל שיעורים שהתקיימו ושיעורים שהתלמיד לא הגיע אליהם, מחולקים לפי חודש
                        </PopoverContent>
                      </Popover>
                    }
                  >
                    {employeeLessons.loading ? (
                      <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />טוענים את ההיסטוריה...</div>
                    ) : employeeLessons.failed ? (
                        <LoadFailedNotice message="לא הצלחנו לטעון את השיעורים." error={employeeLessons.error} onRetry={employeeLessons.reload} />
                      ) : getEmployeeType(currentEmployee) !== 'instructor' ? (
                      <EmptyState title="אין היסטוריית שיעורים" body="כרטיס זה אינו משויך להיסטוריית שיעורים." />
                    ) : (
                      <MonthGroup groups={historyMonthGroups} services={services} emptyTitle="אין היסטוריית שיעורים" emptyBody="אין שיעורים מחמשת החודשים האחרונים." />
                    )}
                  </SectionCard>
                </TabsContent>

                <TabsContent value={TAB_KEYS.attendance} className="space-y-3">
                  <EmployeeAttendancePanel
                    canEdit={canManage}
                    employee={currentEmployee}
                    orgId={orgId}
                    session={session}
                    onEmployeeChanged={refetchInstructors}
                  />
                </TabsContent>

                <TabsContent value={TAB_KEYS.finance} className="space-y-3">
                  {/* A new panel per employee: an open form with a typed rate is not kept for the next one. */}
                  <EmployeeRatesPanel
                    key={currentEmployee.id}
                    employee={currentEmployee}
                    orgId={orgId}
                    session={session}
                    services={services}
                    onEmployeeChanged={refetchInstructors}
                    onRatesChanged={() => setRatesVersion((version) => version + 1)}
                  />
                  <EmployeeFinancePanel
                    ratesVersion={ratesVersion}
                    employee={currentEmployee}
                    orgId={orgId}
                    session={session}
                    onEditEmployee={() => openEmployeeEditor(currentEmployee)}
                  />
                </TabsContent>

                <TabsContent value={TAB_KEYS.documents} className="space-y-3">
                  <SectionCard title="מסמכים" description="חוזים, אישורים ומסמכי עובד מתוך מרכז המסמכים המאוחד">
                    <InstructorDocumentsSection
                      key={currentEmployee.id}
                      instructor={currentEmployee}
                      session={session}
                      orgId={orgId}
                      onRefresh={async () => {
                        await refetchInstructors();
                        await fetchOverviewInstances();
                      }}
                    />
                  </SectionCard>
                </TabsContent>

                <TabsContent value={TAB_KEYS.activity} className="space-y-3">
                  <SectionCard title="ציר פעילות" description="אירועים תפעוליים ומערכתיים שלא מוצגים במלואם בלשוניות האחרות">
                    <EmployeeActivityTimeline
                      employeeId={currentEmployee.id}
                      orgId={orgId}
                      session={authSession}
                      enabled={Boolean(canLoad && currentEmployee?.id)}
                    />
                  </SectionCard>
                </TabsContent>
              </Tabs>
            </>
          )}
        </div>
        ) : null}
      </div>

      <EmployeeWizardDialog
        open={showWizard}
        onOpenChange={setShowWizard}
        canInvite={canManageAccounts}
        orgId={orgId}
        session={session}
        onSuccess={async (newId) => {
          await refetchInstructors();
          // The next step is the new employee's services and hours, so their card is the open one.
          if (newId) {
            setSearchTerm('');
            selectEmployee(newId);
          }
          await fetchOverviewInstances();
        }}
      />
      <ConfirmDialog
        open={Boolean(pendingDeactivate)}
        onOpenChange={(open) => { if (!open) setPendingDeactivate(null); }}
        onConfirm={() => {
          const target = pendingDeactivate;
          setPendingDeactivate(null);
          if (target) void handleToggleActive(target, false);
        }}
        confirmLabel="השבתה"
        destructive={false}
        title="להשבית את העובד/ת?"
        description={pendingDeactivate
          ? `${getEmployeeName(pendingDeactivate)} לא יופיע/תופיע בשיבוץ ובחיפוש. המפגשים, הנוכחות והשכר שכבר נרשמו נשארים, ואפשר להפעיל מחדש בכל רגע.${upcomingInstances.length > 0
            ? ` שיעורים עתידיים שנשארים ביומן: ${upcomingInstances.length}. צריך להעביר אותם למדריך/ה אחר/ת או לבטל אותם.`
            : ''}`
          : ''}
      />

      <EditEmployeeDialog
        open={showEditDialog}
        onOpenChange={setShowEditDialog}
        employee={selectedEmployee}
        orgId={orgId}
        session={session}
        availableServices={services}
        onSaved={async () => {
          await refetchInstructors();
          await fetchOverviewInstances();
        }}
      />
      <EditServiceCapabilitiesDialog
        open={showCapabilitiesDialog}
        onOpenChange={setShowCapabilitiesDialog}
        instructor={currentEmployee}
        orgId={orgId}
        session={session}
        onSaved={async () => {
          await refetchInstructors();
          await fetchOverviewInstances();
        }}
      />
      <LinkEmployeeMemberDialog
        open={showLinkDialog}
        onOpenChange={setShowLinkDialog}
        employee={currentEmployee}
        members={unlinkedMembers}
        orgId={orgId}
        session={session}
        onLinked={handleLinkDialogSuccess}
      />
      <Dialog
        open={showRoleDialog}
        onOpenChange={(open) => {
          setShowRoleDialog(open);
          if (!open) {
            setTargetOrgRole(orgRoleOption(currentEmployeeOrgRole).value);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>הרשאה במערכת</DialogTitle>
            <DialogDescription>
              פעולה זו משנה את הרשאת המשתמש בארגון, לא את סוג העובד שלו. היא נשמרת בנפרד מכרטיס העובד.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="text-sm font-bold text-slate-900">{getEmployeeName(currentEmployee)}</div>
              <div className="mt-1 text-xs text-slate-500">
                מצב נוכחי: {currentEmployeeRoleLabel}
              </div>
            </div>
            <div className="space-y-2">
              <Label>הרשאה חדשה</Label>
              <div className="grid gap-2">
                {ORG_ROLES.map((option) => {
                  const selected = targetOrgRole === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTargetOrgRole(option.value)}
                      className={cn(
                        'rounded-2xl border px-4 py-3 text-start transition',
                        selected
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300',
                      )}
                    >
                      <div className="text-sm font-bold">{option.label}</div>
                      <div className={cn('mt-1 text-xs', selected ? 'text-slate-200' : 'text-slate-500')}>{option.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowRoleDialog(false)}
              disabled={actionState === REQUEST.loading}
            >
              ביטול
            </Button>
            <Button
              type="button"
              onClick={handleSaveOrgRole}
              disabled={actionState === REQUEST.loading || !canManageCurrentEmployeeRole || targetOrgRole === currentEmployeeOrgRole}
            >
              {actionState === REQUEST.loading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Shield className="me-2 h-4 w-4" />}
              שמירת ההרשאה
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={inviteUserDialogOpen}
        onOpenChange={(open) => {
          setInviteUserDialogOpen(open);
          if (!open) {
            setInviteUserEmployee(null);
            setInviteUserEmail('');
            setInviteUserPendingConflict(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>הזמנת משתמש</DialogTitle>
            <DialogDescription>
              שליחת הזמנה לקישור עובד לחשבון משתמש.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="invite-user-email">כתובת דוא"ל</Label>
            <Input
              id="invite-user-email"
              type="email"
              dir="ltr"
              value={inviteUserEmail}
              onChange={(event) => {
                setInviteUserEmail(event.target.value);
                setInviteUserPendingConflict(null);
              }}
              placeholder="user@example.com"
            />
            <p className="text-xs text-slate-500">
              הרשאה במערכת: {orgRoleOption(inviteUserEmployee?.employee_type).label}
            </p>
          </div>
          {inviteUserPendingConflict ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 text-end">
              כבר קיימת הזמנה פעילה לכתובת הזו. אפשר לשלוח הזמנה חדשה שתבטל את הקישור הקודם.
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setInviteUserDialogOpen(false);
                setInviteUserEmployee(null);
                setInviteUserEmail('');
                setInviteUserPendingConflict(null);
              }}
              disabled={actionState === REQUEST.loading}
            >
              ביטול
            </Button>
            {inviteUserPendingConflict ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleInviteUserSubmit({ resendPending: true })}
                disabled={actionState === REQUEST.loading || !inviteUserEmail.trim()}
              >
                {actionState === REQUEST.loading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <RotateCcw className="me-2 h-4 w-4" />}
                שליחה מחדש
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={() => handleInviteUserSubmit()}
              disabled={actionState === REQUEST.loading || !inviteUserEmail.trim()}
            >
              {actionState === REQUEST.loading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              שליחת ההזמנה
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
