import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import LoadFailedNotice from '@/components/ui/LoadFailedNotice.jsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Loader2, Pencil, X, User, FileWarning, AlertCircle } from 'lucide-react';
import { toast } from '@/lib/toast.jsx';
import { useOrg } from '@/org/OrgContext.jsx';
import { useSupabase } from '@/context/SupabaseContext.jsx';
import { authenticatedFetch } from '@/lib/api-client.js';
import { resolveUserErrorMessage } from '@/lib/error-support.js';
import { cn } from '@/lib/utils.js';
import { useDiscardGuard } from '@/hooks/useDiscardGuard.jsx';
import { useLatestRequest } from '@/hooks/useLatestRequest.js';
import { useInstructors, useStudents } from '@/hooks/useOrgData.js';
import AddStudentForm, { AddStudentFormFooter } from '@/features/admin/components/AddStudentForm.jsx';
import EditStudentModal from '@/features/admin/components/EditStudentModal.jsx';
import DataMaintenanceModal from '@/features/admin/components/DataMaintenanceModal.jsx';
import { DataMaintenanceMenu } from '@/features/admin/components/DataMaintenanceMenu.jsx';
import BulkCreateModal from '@/features/admin/components/BulkCreateModal.jsx';
import { StudentFilterSection } from '@/features/students/components/StudentFilterSection.jsx';
import PageLayout from '@/components/ui/PageLayout.jsx';
import { DAY_NAMES, formatDefaultTime } from '@/features/students/utils/schedule.js';
import { fetchStudentById, updateStudentFromForm } from '@/features/students/api/students.js';
import { personalPriceToAgorot, studentSaveErrorMessage } from '@/features/students/utils/student-update.js';
import { useStudentTags } from '@/features/students/hooks/useStudentTags.js';
import { STUDENT_SORT_OPTIONS } from '@/features/students/utils/sorting.js';
import { saveFilterState, loadFilterState } from '@/features/students/utils/filter-state.js';
import { normalizeMembershipRole, isAdminOrOffice, isAdminRole } from '@/features/students/utils/endpoints.js';
import ReturnFollowUpDialog from '@/features/students/components/ReturnFollowUpDialog.jsx';
import MyPendingReportsCard from '@/features/sessions/components/MyPendingReportsCard.jsx';
import { formatStudentName } from '@/features/students/utils/name-utils.js';
import { useSessionReportsEnabled } from '@/features/sessions/config/session-reports-permission.js';

// How long the typing rests before the list is asked again.
const SEARCH_DELAY_MS = 300;
const OFFLINE_MESSAGE = 'אין חיבור לשרת. יש לבדוק את החיבור לאינטרנט ולנסות שוב.';

/** How many reports wait; "—" when the count could not be loaded, nothing when there are none. */
function PendingReportsBadge({ count, className }) {
  if (count === 0) return null;
  return (
    <Badge variant="secondary" className={className} title={count === null ? 'טעינת מספר הדיווחים נכשלה' : undefined}>
      {count ?? '—'}
    </Badge>
  );
}

function getPaymentSourceBadge(source) {
  const type = String(source?.type || '').toLowerCase();
  if (type === 'hmo') {
    return {
      label: source?.provider_name || source?.label || 'גורם מממן',
      className: 'w-fit border-blue-200 bg-blue-50 text-blue-800',
      title: 'יש אישור פעיל של גורם מממן.',
    };
  }

  return {
    label: 'תשלום רגיל',
    // The usual case takes no line of its own on a phone.
    className: 'w-fit max-sm:hidden border-neutral-200 bg-neutral-50 text-neutral-700',
    title: 'אין אישור פעיל של גורם מממן. השיעורים מחויבים במחיר הרגיל.',
  };
}

export default function StudentsPage() {
  const { activeOrg, activeOrgId } = useOrg();
  const { session, loading: supabaseLoading } = useSupabase();
  const navigate = useNavigate();

  // All hooks must be called before any conditional returns
  const { tagOptions, loadTags } = useStudentTags();
  const [complianceSummary, setComplianceSummary] = useState({}); // Map of student_id -> { expiredDocuments: number }
  const [complianceFailed, setComplianceFailed] = useState(false);
  const latestCompliance = useLatestRequest();
  const latestPendingCount = useLatestRequest();
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isCreatingStudent, setIsCreatingStudent] = useState(false);
  const [createError, setCreateError] = useState('');
  // One id for each opened form, so a retry after a lost answer cannot add the student twice.
  const addRequestIdRef = useRef('');
  const [isAddDirty, setIsAddDirty] = useState(false);
  const [studentForEdit, setStudentForEdit] = useState(null);
  const [isLoadingStudentForEdit, setIsLoadingStudentForEdit] = useState(false);
  const [isUpdatingStudent, setIsUpdatingStudent] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const [statusChange, setStatusChange] = useState(null); // What a status change did to the calendar
  const [addSubmitDisabled, setAddSubmitDisabled] = useState(false);
  const [isMaintenanceOpen, setIsMaintenanceOpen] = useState(false);
  const [isBulkCreateOpen, setIsBulkCreateOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(''); // What is typed
  const [appliedSearch, setAppliedSearch] = useState(''); // What the list was asked for
  const [dayFilter, setDayFilter] = useState(null);
  const [tagFilter, setTagFilter] = useState('');
  const [sortBy, setSortBy] = useState(STUDENT_SORT_OPTIONS.SCHEDULE); // Default sort by schedule
  const [statusFilter, setStatusFilter] = useState('active'); // 'active' | 'inactive' | 'all'
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);
  const [filtersRestored, setFiltersRestored] = useState(false); // Track when filters have been restored from sessionStorage
  const [pendingReportsCount, setPendingReportsCount] = useState(0); // null when the count failed to load
  const [pendingReportsDialogOpen, setPendingReportsDialogOpen] = useState(false); // For instructor's pending reports dialog
  const [canViewInactive, setCanViewInactive] = useState(false); // For instructors - permission to view inactive students
  const sessionReportsEnabled = useSessionReportsEnabled();

  // Mobile fix: prevent Dialog close when Select is open/closing
  const openSelectCountRef = useRef(0);
  const isClosingSelectRef = useRef(false);

  // Determine user role
  const membershipRole = activeOrg?.membership?.role;
  const normalizedRole = useMemo(() => normalizeMembershipRole(membershipRole), [membershipRole]);
  const canManage = isAdminOrOffice(normalizedRole);
  const isAdmin = isAdminRole(normalizedRole);

  // Filter mode for state persistence
  const filterMode = canManage ? 'admin' : 'instructor';

  const canFetch = Boolean(
    session &&
      activeOrgId,
  );

  // Instructors need to load visibility permission
  const canFetchVisibility = canFetch && !canManage;

  const { instructors } = useInstructors({
    enabled: canFetch && canManage,
    orgId: activeOrgId,
  });

  // Determine effective status for API call
  const effectiveStatus = canManage 
    ? (statusFilter === 'all' ? 'all' : statusFilter)
    : (canViewInactive ? statusFilter : 'active');

  const pageOffset = useMemo(() => (Math.max(currentPage, 1) - 1) * pageSize, [currentPage, pageSize]);

  const { students, studentsPagination, loadingStudents, studentsError, refetchStudents } = useStudents({
    status: effectiveStatus,
    enabled: canFetch && filtersRestored,
    orgId: activeOrgId,
    session,
    pagination: true,
    limit: pageSize,
    offset: pageOffset,
    search: appliedSearch,
    tag: tagFilter,
    day: dayFilter ?? '',
    sortBy,
  });

  const fetchComplianceSummary = useCallback(async () => {
    if (!canFetch || !canManage) {
      return;
    }

    const isCurrent = latestCompliance.begin();
    try {
      const searchParams = new URLSearchParams({ org_id: activeOrgId });
      const payload = await authenticatedFetch(`students/compliance-summary?${searchParams.toString()}`, { session });
      if (!isCurrent()) return;
      setComplianceSummary(payload || {});
      setComplianceFailed(false);
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Failed to load compliance summary', error);
      setComplianceSummary({});
      setComplianceFailed(true);
    }
  }, [canFetch, canManage, activeOrgId, latestCompliance, session]);

  const fetchPendingReportsCount = useCallback(async () => {
    const isCurrent = latestPendingCount.begin();
    if (!canFetch || !sessionReportsEnabled) {
      setPendingReportsCount(0);
      return;
    }

    try {
      const payload = await authenticatedFetch('session-reports', {
        session,
        params: { org_id: activeOrgId, mode: 'pending', scope: canManage ? 'all' : 'mine', page: 1 },
      });
      if (!isCurrent()) return;
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const total = Number(payload?.total);
      setPendingReportsCount(Number.isFinite(total) && total >= 0 ? total : items.length);
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Failed to load pending reports count', error);
      setPendingReportsCount(null);
    }
  }, [canFetch, activeOrgId, latestPendingCount, session, sessionReportsEnabled, canManage]);

  const refreshRoster = useCallback(async () => {
    await Promise.all([refetchStudents(), fetchComplianceSummary()]);
  }, [refetchStudents, fetchComplianceSummary]);

  const handleMaintenanceCompleted = useCallback(async () => {
    await refreshRoster();
  }, [refreshRoster]);

  // Load saved filter state on mount FIRST, before any fetching happens
  useEffect(() => {
    if (!activeOrgId) {
      setFiltersRestored(false);
      return;
    }
    
    const savedFilters = loadFilterState(activeOrgId, filterMode);
    if (savedFilters) {
      if (savedFilters.searchQuery !== undefined) {
        setSearchQuery(savedFilters.searchQuery);
        setAppliedSearch(String(savedFilters.searchQuery).trim());
      }
      if (savedFilters.dayFilter !== undefined) setDayFilter(savedFilters.dayFilter);
      if (savedFilters.tagFilter !== undefined) setTagFilter(savedFilters.tagFilter);
      if (savedFilters.sortBy !== undefined) setSortBy(savedFilters.sortBy);
      if (savedFilters.pageSize !== undefined) setPageSize(savedFilters.pageSize);
      if (savedFilters.currentPage !== undefined) setCurrentPage(savedFilters.currentPage);
      
      // Admin-only filters
      if (canManage && savedFilters.statusFilter !== undefined) {
        setStatusFilter(savedFilters.statusFilter);
      }
      // Instructor statusFilter will be restored after permission check
    }
    
    // Mark filters as restored so fetching can proceed
    setFiltersRestored(true);
  }, [activeOrgId, filterMode, canManage]);

  // Load visibility setting for instructors and handle statusFilter restoration
  useEffect(() => {
    if (!canFetchVisibility || !filtersRestored) {
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();

    const loadVisibilitySetting = async () => {
      try {
        const searchParams = new URLSearchParams({ org_id: activeOrgId, keys: 'instructors_can_view_inactive_students' });
        const payload = await authenticatedFetch(`settings?${searchParams.toString()}`, {
          signal: abortController.signal,
        });
        const entry = payload?.settings?.instructors_can_view_inactive_students;
        const value = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'value')
          ? entry.value
          : entry;
        const allowed = value === true;
        if (!cancelled) {
          setCanViewInactive(allowed);
          
          // If permission is not available, force to 'active'
          if (!allowed) {
            setStatusFilter('active');
          } else {
            // Permission is available - restore saved filter if exists
            const savedFilters = loadFilterState(activeOrgId, filterMode);
            if (savedFilters?.statusFilter && savedFilters.statusFilter !== 'active') {
              setStatusFilter(savedFilters.statusFilter);
            }
          }
        }
      } catch (error) {
        if (error?.name === 'AbortError') {
          return;
        }
        console.error('Failed to load instructor visibility setting', error);
        if (!cancelled) {
          setCanViewInactive(false);
          setStatusFilter('active');
        }
      }
    };

    void loadVisibilitySetting();

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [canFetchVisibility, activeOrgId, filterMode, filtersRestored]);

  // Separate effect: force statusFilter to 'active' when permission is revoked (instructors only)
  useEffect(() => {
    if (!canManage && !canViewInactive && statusFilter !== 'active') {
      setStatusFilter('active');
    }
  }, [canManage, canViewInactive, statusFilter]);

  // The list itself is loaded by useStudents on every change of its filters. What stands beside it
  // does not depend on the filters and is loaded once.
  useEffect(() => { void loadTags(); }, [loadTags]);
  useEffect(() => { void fetchComplianceSummary(); }, [fetchComplianceSummary]);
  useEffect(() => { void fetchPendingReportsCount(); }, [fetchPendingReportsCount]);

  // A saved session report is one report less to wait for.
  useEffect(() => {
    const handleReportCreated = () => { void fetchPendingReportsCount(); };
    window.addEventListener('session-report-created', handleReportCreated);
    return () => window.removeEventListener('session-report-created', handleReportCreated);
  }, [fetchPendingReportsCount]);

  // The list is asked again when the typing rests, from its first page.
  useEffect(() => {
    const nextSearch = searchQuery.trim();
    if (nextSearch === appliedSearch) return undefined;
    const timer = window.setTimeout(() => {
      setAppliedSearch(nextSearch);
      setCurrentPage(1);
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchQuery, appliedSearch]);

  // Save filter state whenever it changes
  useEffect(() => {
    if (activeOrgId) {
      const filterState = {
        searchQuery,
        dayFilter,
        tagFilter,
        sortBy,
        statusFilter,
        pageSize,
        currentPage,
      };

      saveFilterState(activeOrgId, filterMode, filterState);
    }
  }, [activeOrgId, filterMode, canManage, searchQuery, dayFilter, tagFilter, sortBy, statusFilter, pageSize, currentPage]);

  const handleResetFilters = () => {
    setSearchQuery('');
    setAppliedSearch('');
    setDayFilter(null);
    setTagFilter('');
    setSortBy(STUDENT_SORT_OPTIONS.SCHEDULE);
    setStatusFilter('active');
    setCurrentPage(1);
  };

  const handleDayFilterChange = (value) => {
    setDayFilter(value);
    setCurrentPage(1);
  };

  const handleTagFilterChange = (value) => {
    setTagFilter(value);
    setCurrentPage(1);
  };

  const handleStatusFilterChange = (value) => {
    setStatusFilter(value);
    setCurrentPage(1);
  };

  const handlePageSizeChange = (value) => {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return;
    }
    setPageSize(parsed);
    setCurrentPage(1);
  };

  const totalStudents = Number.isFinite(studentsPagination?.total) ? studentsPagination.total : students.length;
  const totalPages = Math.max(1, Math.ceil(totalStudents / Math.max(pageSize, 1)));

  // Only a loaded list says how many pages there are.
  const listIsKnown = Boolean(studentsPagination) && !loadingStudents && !studentsError;
  useEffect(() => {
    if (listIsKnown && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, listIsKnown, totalPages]);

  // Check if any filters are active
  const hasActiveFilters = useMemo(() => {
    const commonFilters = (
      searchQuery.trim() !== '' ||
      dayFilter !== null ||
      tagFilter !== ''
    );
    
    if (canManage) {
      return commonFilters || statusFilter !== 'active';
    }
    return commonFilters || (canViewInactive && statusFilter !== 'active');
  }, [canManage, searchQuery, dayFilter, tagFilter, statusFilter, canViewInactive]);

  const handleOpenAddDialog = () => {
    setCreateError('');
    addRequestIdRef.current = crypto.randomUUID();
    setIsAddDialogOpen(true);
  };

  const closeAddDialog = useCallback(() => {
    openSelectCountRef.current = 0;
    isClosingSelectRef.current = false;
    setIsAddDialogOpen(false);
    setCreateError('');
  }, []);
  const { requestClose: requestCloseAdd, discardDialog: addDiscardDialog } = useDiscardGuard({
    isDirty: isAddDirty,
    busy: isCreatingStudent,
    onClose: closeAddDialog,
  });

  const handleAddSubmit = async (formData) => {
    if (!session || !activeOrgId) {
      setCreateError(OFFLINE_MESSAGE);
      return;
    }

    setIsCreatingStudent(true);
    setCreateError('');

    // AddStudentForm submits Reinex camelCase structure
    const body = {
      org_id: activeOrgId,
      // Reinex structure: separate name fields
      first_name: formData.firstName,
      middle_name: formData.middleName,
      last_name: formData.lastName,
      identity_number: formData.identityNumber,
      date_of_birth: formData.dateOfBirth,
      guardian_id: formData.guardianId,
      guardian_relationship: formData.guardianRelationship,
      phone: formData.phone,
      email: formData.email,
      safety_note: formData.safetyNote,
      medical_provider: formData.medicalProvider,
      default_notification_method: formData.notificationMethod,
      special_rate: personalPriceToAgorot(formData.specialRate),
      medical_flags: formData.medicalFlags,
      onboarding_status: formData.onboardingStatus,
      notes_internal: formData.notesInternal,
      tags: formData.tags,
      is_active: formData.isActive,
      idempotency_key: addRequestIdRef.current,
    };

    try {
      const created = await authenticatedFetch('students-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        session,
      });
      if (created?.already_created) {
        toast.info('התלמיד כבר נוסף בניסיון הקודם. כדאי לבדוק שהפרטים נכונים.');
      } else {
        toast.success('התלמיד נוסף');
      }
      closeAddDialog();
      await refreshRoster();
    } catch (error) {
      console.error('Failed to create student', error);
      const message = studentSaveErrorMessage(error) || resolveUserErrorMessage(error, 'הוספת התלמיד נכשלה.');
      setCreateError(message);
      toast.error(message);
    } finally {
      setIsCreatingStudent(false);
    }
  };

  const handleEditStudent = async (student) => {
    setUpdateError('');
    setIsLoadingStudentForEdit(true);

    // The list row does not hold every field, so without the full student there is nothing to edit.
    try {
      setStudentForEdit(await fetchStudentById(student.id, { orgId: activeOrgId, session }));
    } catch (error) {
      console.error('Failed to load student for edit', error);
      toast.apiError(error, { action: 'פתיחת עריכת תלמיד', fallback: 'טעינת פרטי התלמיד נכשלה. אפשר לנסות שוב.' });
    } finally {
      setIsLoadingStudentForEdit(false);
    }
  };

  const handleEditModalClose = () => {
    setStudentForEdit(null);
    setUpdateError('');
  };

  const handleEditSubmit = async (payload) => {
    if (!payload?.id || !session || !activeOrgId) {
      setUpdateError(OFFLINE_MESSAGE);
      return;
    }

    setIsUpdatingStudent(true);
    setUpdateError('');

    try {
      const saved = await updateStudentFromForm(payload, { orgId: activeOrgId, session });
      handleEditModalClose();
      if (!saved) return;
      toast.success('פרטי התלמיד עודכנו');
      setStatusChange(saved.status_change || null);
      await refreshRoster();
    } catch (error) {
      console.error('Failed to update student', error);
      const message = studentSaveErrorMessage(error) || resolveUserErrorMessage(error, 'עדכון פרטי התלמיד נכשל.');
      setUpdateError(message);
      toast.error(message);
    } finally {
      setIsUpdatingStudent(false);
    }
  };

  const hasNoResults = listIsKnown && students.length === 0;

  // Page title and description based on role
  const pageTitle = canManage ? 'ניהול תלמידים' : 'התלמידים שלי';
  const pageDescription = canManage 
    ? 'ניהול רשימת התלמידים, הוספת תלמידים חדשים, ושיוך תלמידים למדריכים.'
    : 'רשימת התלמידים שהוקצו לך בארגון הנוכחי.';

  return (
    <PageLayout
      title={pageTitle}
      description={pageDescription}
      fullHeight={false}
    >
      {supabaseLoading ? (
        <div className="flex items-center justify-center gap-sm rounded-xl bg-neutral-50 p-lg text-neutral-600" role="status">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          <span>טוען חיבור מאובטח...</span>
        </div>
      ) : !activeOrg ? (
        <div className="rounded-xl bg-neutral-50 p-lg text-center text-neutral-600" role="status">
          יש לבחור ארגון כדי להציג את רשימת התלמידים.
        </div>
      ) : (canFetch && filtersRestored) ? (
        <Card className="w-full">
          <CardHeader className="space-y-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base font-semibold text-foreground">
                {canManage ? 'רשימת תלמידים' : 'רשימת התלמידים שלי'}
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {canManage && sessionReportsEnabled && (
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2 border-amber-500 text-amber-700 hover:bg-amber-50"
                    onClick={() => navigate('/pending-reports')}
                  >
                    <AlertCircle className="h-4 w-4" aria-hidden="true" />
                    <span>דיווחים ממתינים</span>
                    <PendingReportsBadge count={pendingReportsCount} className="bg-amber-500 text-white hover:bg-amber-600" />
                  </Button>
                )}
                {!canManage && sessionReportsEnabled && (
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2 border-amber-500 text-amber-700 hover:bg-amber-50"
                    onClick={() => setPendingReportsDialogOpen(true)}
                  >
                    <FileWarning className="h-4 w-4" />
                    <span>דיווחים ממתינים</span>
                    <PendingReportsBadge count={pendingReportsCount} className="bg-amber-100 text-amber-800" />
                  </Button>
                )}
                {canManage && (
                  <>
                    {isAdmin ? (
                      <DataMaintenanceMenu
                        instructors={instructors}
                        tags={tagOptions}
                        onImportClick={() => setIsMaintenanceOpen(true)}
                        onBulkCreateClick={() => setIsBulkCreateOpen(true)}
                        onImportCompleted={handleMaintenanceCompleted}
                      />
                    ) : null}
                    <Button onClick={handleOpenAddDialog} className="gap-2">
                      <Plus className="h-4 w-4" />
                      <span>הוספת תלמיד</span>
                    </Button>
                  </>
                )}
              </div>
            </div>

            <StudentFilterSection
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              dayFilter={dayFilter}
              onDayFilterChange={handleDayFilterChange}
              tagFilter={tagFilter}
              onTagFilterChange={handleTagFilterChange}
              statusFilter={statusFilter}
              onStatusFilterChange={handleStatusFilterChange}
              sortBy={sortBy}
              onSortChange={setSortBy}
              hasActiveFilters={hasActiveFilters}
              onResetFilters={handleResetFilters}
              tags={tagOptions}
              showInstructorFilter={false}
              showStatusFilter={canManage || canViewInactive}
            />
          </CardHeader>

          <CardContent className="p-0">
            {complianceFailed ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b bg-amber-50 px-4 py-2 text-sm text-amber-800">
                <span>לא הצלחנו לבדוק למי יש מסמכים שפג תוקפם.</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void fetchComplianceSummary()}>ניסיון חוזר</Button>
              </div>
            ) : null}
            {studentsError ? (
              <LoadFailedNotice message="טעינת רשימת התלמידים נכשלה." onRetry={refetchStudents} />
            ) : students.length === 0 && !listIsKnown ? (
              <div className="flex items-center justify-center gap-sm p-lg text-neutral-600" role="status">
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                <span>טוענים את רשימת התלמידים...</span>
              </div>
            ) : hasNoResults ? (
              <div className="p-lg text-center text-neutral-600">
                {appliedSearch || tagFilter || dayFilter != null || (canManage && statusFilter !== 'active')
                  ? 'לא נמצאו תלמידים שמתאימים לחיפוש או לסינון.'
                  : 'אין כאן תלמידים פעילים.'}
              </div>
            ) : (
              <div className={cn('transition-opacity', loadingStudents && 'opacity-50')} aria-busy={loadingStudents}>
                <div className="overflow-x-auto">
                  <Table className="max-sm:[&_td]:px-3 max-sm:[&_td]:py-1.5 max-sm:[&_th]:h-9 max-sm:[&_th]:px-3">
                    <TableHeader>
                      <TableRow>
                        <TableHead>שם</TableHead>
                        <TableHead>יום מפגש</TableHead>
                        <TableHead className="hidden sm:table-cell">שעת מפגש</TableHead>
                        <TableHead className="hidden sm:table-cell">סטטוס</TableHead>
                        <TableHead><span className="max-sm:sr-only">פעולות</span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {students.map((student) => {
                        const isInactive = student.is_active === false;
                        const missingIdentityNumber = !(student.identity_number || student.national_id)?.trim();
                        const summary = complianceSummary[student.id] || {};
                        const hasExpiredDocs = summary.expiredDocuments > 0;
                        const additionalTemplates = Array.isArray(student?.additional_templates)
                          ? student.additional_templates
                          : [];
                        const activeTemplateCount = Number.parseInt(student?.active_template_count, 10);
                        const extraTemplateCount = Number.isInteger(activeTemplateCount) && activeTemplateCount > 1
                          ? activeTemplateCount - 1
                          : 0;
                        const paymentSourceBadge = getPaymentSourceBadge(student.finance_payment_source);
                        const additionalTemplatesTitle = additionalTemplates.length
                          ? additionalTemplates
                            .map((template) => {
                              const dayLabel = DAY_NAMES[template?.day_of_week] || 'יום לא מוגדר';
                              const timeLabel = template?.time_of_day ? formatDefaultTime(template.time_of_day) : 'שעה לא מוגדרת';
                              return `${dayLabel} • ${timeLabel}`;
                            })
                            .join('\n')
                          : '';

                        return (
                          <TableRow key={student.id}>
                            <TableCell>
                              <div className="flex flex-col gap-1 max-sm:gap-0">
                                <Link
                                  to={`/students/${student.id}`}
                                  className="font-medium text-primary hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center"
                                >
                                  {formatStudentName(student)}
                                </Link>
                                {isInactive && (
                                  <Badge variant="secondary" className="w-fit bg-neutral-200 text-neutral-700">
                                    לא פעיל
                                  </Badge>
                                )}
                                {missingIdentityNumber && (
                                  <Badge variant="destructive" className="w-fit gap-1">
                                    <AlertCircle className="h-3 w-3" />
                                    <span>חסרה תעודת זהות</span>
                                  </Badge>
                                )}
                                {hasExpiredDocs && (
                                  <Badge variant="destructive" className="w-fit gap-1">
                                    <FileWarning className="h-3 w-3" />
                                    <span>{summary.expiredDocuments} מסמכים שפג תוקפם</span>
                                  </Badge>
                                )}
                                <Badge
                                  variant="outline"
                                  className={paymentSourceBadge.className}
                                  title={paymentSourceBadge.title}
                                >
                                  {paymentSourceBadge.label}
                                </Badge>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-start gap-2">
                                <span>
                                  {student.default_day_of_week
                                    ? DAY_NAMES[student.default_day_of_week] || '—'
                                    : '—'}
                                  {student.default_session_time ? (
                                    <span className="block text-neutral-600 sm:hidden">{formatDefaultTime(student.default_session_time)}</span>
                                  ) : null}
                                </span>
                                {extraTemplateCount > 0 ? (
                                  <Popover>
                                    <PopoverTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-6 min-w-6 rounded-full px-2 text-xs"
                                        title={additionalTemplatesTitle || 'שיעורים קבועים נוספים'}
                                        aria-label={`עוד ${extraTemplateCount} שיעורים קבועים`}
                                      >
                                        +{extraTemplateCount}
                                      </Button>
                                    </PopoverTrigger>
                                    <PopoverContent align="end" className="w-64">
                                      <div className="space-y-2">
                                        <p className="text-xs font-semibold text-neutral-700">
                                          שיעורים קבועים נוספים
                                        </p>
                                        {additionalTemplates.length ? (
                                          <ul className="space-y-1 text-xs text-neutral-600">
                                            {additionalTemplates.map((template, index) => {
                                              const dayLabel = DAY_NAMES[template?.day_of_week] || 'יום לא מוגדר';
                                              const timeLabel = template?.time_of_day
                                                ? formatDefaultTime(template.time_of_day)
                                                : 'שעה לא מוגדרת';

                                              return (
                                                <li key={`${student.id}-additional-template-${index}`} className="rounded border px-2 py-1">
                                                  {dayLabel}
                                                  {' '}
                                                  •
                                                  {' '}
                                                  {timeLabel}
                                                </li>
                                              );
                                            })}
                                          </ul>
                                        ) : (
                                          <p className="text-xs text-neutral-500">אין שיעורים קבועים נוספים.</p>
                                        )}
                                      </div>
                                    </PopoverContent>
                                  </Popover>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="hidden sm:table-cell">
                              {student.default_session_time
                                ? formatDefaultTime(student.default_session_time)
                                : '—'}
                            </TableCell>
                            <TableCell className="hidden sm:table-cell">
                              {isInactive ? (
                                <Badge variant="secondary">לא פעיל</Badge>
                              ) : (
                                <Badge variant="success">פעיל</Badge>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <Button asChild variant="ghost" size="icon" className="max-sm:hidden">
                                  <Link to={`/students/${student.id}`} aria-label={`פתיחת הכרטיס של ${formatStudentName(student)}`}>
                                    <User className="h-4 w-4" aria-hidden="true" />
                                  </Link>
                                </Button>
                                {canManage && (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    disabled={isLoadingStudentForEdit || isUpdatingStudent}
                                    onClick={() => handleEditStudent(student)}
                                    aria-label={`עריכת ${formatStudentName(student)}`}
                                  >
                                    <Pencil className="h-4 w-4" aria-hidden="true" />
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm text-muted-foreground">
                    מציג
                    {' '}
                    {totalStudents === 0 ? 0 : pageOffset + 1}
                    {' '}
                    -
                    {' '}
                    {Math.min(pageOffset + students.length, totalStudents)}
                    {' '}
                    מתוך
                    {' '}
                    {totalStudents}
                  </div>

                  <div className="flex items-center gap-2">
                    <Select value={String(pageSize)} onValueChange={handlePageSizeChange}>
                      <SelectTrigger className="w-[110px]" aria-label="מספר תלמידים בעמוד">
                        <SelectValue placeholder="כמות" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="25">25</SelectItem>
                        <SelectItem value="50">50</SelectItem>
                        <SelectItem value="100">100</SelectItem>
                      </SelectContent>
                    </Select>

                    <Button
                      type="button"
                      variant="outline"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                    >
                      הקודם
                    </Button>
                    <span className="text-sm text-muted-foreground">
                      עמוד {currentPage} מתוך {totalPages}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!studentsPagination?.hasMore}
                      onClick={() => setCurrentPage((prev) => prev + 1)}
                    >
                      הבא
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Admin and office: Add Student Dialog */}
      {canManage && (
        <Dialog open={isAddDialogOpen} onOpenChange={(next) => { if (!next) requestCloseAdd(); }}>
          <DialogContent
            className="sm:max-w-2xl"
            onInteractOutside={(e) => {
              if (openSelectCountRef.current > 0 || isClosingSelectRef.current) {
                e.preventDefault();
              }
            }}
            footer={
              <AddStudentFormFooter
                isSubmitting={isCreatingStudent}
                disableSubmit={addSubmitDisabled}
                onCancel={requestCloseAdd}
                onSubmit={() => {
                  document.getElementById('add-student-form')?.requestSubmit();
                }}
              />
            }
          >
            <DialogHeader>
              <DialogTitle>הוספת תלמיד חדש</DialogTitle>
              <DialogDescription>
                פרטי התלמיד. חובה למלא מספר זהות, וטלפון או אפוטרופוס.
              </DialogDescription>
            </DialogHeader>
            <AddStudentForm
              onSubmit={handleAddSubmit}
              onCancel={requestCloseAdd}
              isSubmitting={isCreatingStudent}
              error={createError}
              onSubmitDisabledChange={setAddSubmitDisabled}
              onDirtyChange={setIsAddDirty}
              renderFooterOutside
              onSelectOpenChange={(open) => {
                if (open) {
                  openSelectCountRef.current++;
                } else {
                  isClosingSelectRef.current = true;
                  setTimeout(() => {
                    openSelectCountRef.current = Math.max(0, openSelectCountRef.current - 1);
                    isClosingSelectRef.current = false;
                  }, 100);
                }
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {addDiscardDialog}

      {/* Admin and office: Edit Student Modal */}
      {canManage && studentForEdit && (
        <EditStudentModal
          open={Boolean(studentForEdit)}
          student={studentForEdit}
          isSubmitting={isUpdatingStudent}
          error={updateError}
          onClose={handleEditModalClose}
          onSubmit={handleEditSubmit}
          orgId={activeOrgId}
          session={session}
          onSuspendSuccess={async (change) => {
            setStatusChange(change);
            await refreshRoster();
          }}
        />
      )}
      <ReturnFollowUpDialog statusChange={statusChange} onClose={() => setStatusChange(null)} />

      {/* Admin-only: Data Maintenance Modal */}
      {isAdmin && (
        <DataMaintenanceModal
          open={isMaintenanceOpen}
          onClose={() => setIsMaintenanceOpen(false)}
          orgId={activeOrgId}
          onRefresh={handleMaintenanceCompleted}
        />
      )}

      {/* Admin-only: Bulk Create Modal */}
      {isAdmin && (
        <BulkCreateModal
          open={isBulkCreateOpen}
          onClose={() => setIsBulkCreateOpen(false)}
          orgId={activeOrgId}
          onRefresh={handleMaintenanceCompleted}
        />
      )}

      {/* Instructor-only: Pending Reports Dialog */}
      {!canManage && sessionReportsEnabled && (
        <Dialog open={pendingReportsDialogOpen} onOpenChange={setPendingReportsDialogOpen}>
          <DialogContent className="sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>דיווחים ממתינים</DialogTitle>
            </DialogHeader>
            <MyPendingReportsCard onCountChange={(count) => setPendingReportsCount(count)} />
          </DialogContent>
        </Dialog>
      )}
    </PageLayout>
  );
}
