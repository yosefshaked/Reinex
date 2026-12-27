import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.jsx';
import LoadFailedNotice from '@/components/ui/LoadFailedNotice.jsx';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Plus, LayoutTemplate, Wand2, ChevronDown, Coffee, TriangleAlert } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { DateNavigator } from '../components/CalendarHeader/DateNavigator.jsx';
import { LessonInstanceDialog } from '../components/LessonInstanceDialog';
import { AddLessonDialog } from '../components/AddLessonDialog';
import { ManualGenerationDialog } from '../components/ManualGenerationDialog';
import { useCalendarAutoRefresh } from '../hooks/useCalendarAutoRefresh.js';
import { useCalendarInstances, useCalendarInstructors, useInstructorBreaks, useOneOffOffers } from '../hooks/useCalendar';
import { authenticatedFetch } from '@/lib/api-client.js';
import OneOffOffersDialog from '../components/OneOffOffersDialog.jsx';
import { contactBody, groupOffers, offerBooking, offerKey, stopOffersChange } from '../utils/oneOffOffers.js';
import AddBreakDialog from '../components/AddBreakDialog';
import EditBreakDialog from '../components/EditBreakDialog';
import ReinexFullCalendar from '../components/ReinexFullCalendar';
import CalendarServicePalette from '../components/CalendarServicePalette.jsx';
import InstructorWhatsAppDialog from '../components/InstructorWhatsAppDialog.jsx';
import EditServiceCapabilitiesDialog from '@/components/settings/employee-management/EditServiceCapabilitiesDialog.jsx';
import { useOrg } from '@/org/OrgContext.jsx';
import { useAuth } from '@/auth/AuthContext.jsx';
import { isAdminOrOffice } from '@/features/students/utils/endpoints.js';
import { addInstructorsOfLessons, buildCalendarWorkspaceSummary } from '../utils/calendarWorkspace.js';
import {
  buildInstructorDayMessage,
  buildInstructorWeekMessage,
  getInstructorDayBreaks,
  getInstructorDayLessons,
  getInstructorWeekBreaks,
  getInstructorWeekLessons,
} from '../utils/instructor-whatsapp.js';
import { addLocalDays, getTodayLocalDateString, getWeekStartDate, parseLocalDateString, toLocalDateString } from '../utils/localDate.js';
import { clearGenerationReview, readGenerationReview } from '../utils/generationReviewStorage.js';
import { toast } from '@/lib/toast.jsx';
import { formatDateKey } from '@/lib/date-key-format.js';

const CALENDAR_DATE_KEY = 'reinex_calendar_date';
const CALENDAR_VIEW_KEY = 'reinex_calendar_view';
const CALENDAR_LAST_DAY_KEY = 'reinex_calendar_last_day';

export default function CalendarPage() {
  const calendarNavigationRef = useRef(null);
  // A link into the calendar (`/calendar?date=YYYY-MM-DD&lesson=<id>`, from the pay summary) opens
  // that day, and the lesson when it is on that day.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedDate = parseLocalDateString(searchParams.get('date') || '') ? searchParams.get('date') : '';
  const pendingLinkedLessonRef = useRef(searchParams.get('lesson') || '');
  const [currentDate, setCurrentDateState] = useState(() => {
    if (linkedDate) return linkedDate;
    const fallbackDate = getTodayLocalDateString();
    if (typeof window !== 'undefined') {
      const saved = sessionStorage.getItem(CALENDAR_DATE_KEY);
      return parseLocalDateString(saved || '') ? saved : fallbackDate;
    }
    return fallbackDate;
  });
  const [viewMode, setViewModeState] = useState(() => {
    if (linkedDate) return 'day';
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem(CALENDAR_VIEW_KEY) || 'day';
    }
    return 'day';
  });

  const navigate = useNavigate();
  const { activeOrgId, activeOrg } = useOrg();
  // What the API allows: the office runs the schedule, and an instructor sees and marks their own lessons.
  const role = activeOrg?.membership?.role;
  const canManageSchedule = isAdminOrOffice(role);
  const { session } = useAuth();
  const [selectedInstance, setSelectedInstance] = useState(null);
  const [showInstanceDialog, setShowInstanceDialog] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showGenerationDialog, setShowGenerationDialog] = useState(false);
  const [savedGenerationReview, setSavedGenerationReview] = useState(null);
  const [pendingSlotSelection, setPendingSlotSelection] = useState(null);
  const [pendingServiceId, setPendingServiceId] = useState('');
  const [pendingParticipant, setPendingParticipant] = useState(null);
  // The instructor and day whose offers are open: { instructorId, date }.
  const [openOffers, setOpenOffers] = useState(null);
  const [busyOfferEntryId, setBusyOfferEntryId] = useState('');
  const [whatsAppCompose, setWhatsAppCompose] = useState(null);
  const [availabilityFixIssue, setAvailabilityFixIssue] = useState(null);
  const [showAddBreakDialog, setShowAddBreakDialog] = useState(false);
  const [selectedBreak, setSelectedBreak] = useState(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(CALENDAR_DATE_KEY, currentDate);
    }
  }, [currentDate]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(CALENDAR_VIEW_KEY, viewMode);
    }
  }, [viewMode]);

  const refreshGenerationReview = useCallback(() => {
    if (!activeOrgId) {
      setSavedGenerationReview(null);
      return;
    }
    setSavedGenerationReview(readGenerationReview(activeOrgId));
  }, [activeOrgId]);

  useEffect(() => {
    refreshGenerationReview();
  }, [refreshGenerationReview]);

  const setCurrentDate = useCallback((newDate) => {
    const normalizedDate = typeof newDate === 'string'
      ? newDate
      : toLocalDateString(newDate);
    if (parseLocalDateString(normalizedDate || '')) {
      setCurrentDateState((current) => (current === normalizedDate ? current : normalizedDate));
    }
  }, []);

  const setViewMode = useCallback((mode) => {
    setViewModeState((current) => (current === mode ? current : mode));
  }, []);

  useEffect(() => {
    if (viewMode === 'day' && typeof window !== 'undefined') {
      sessionStorage.setItem(CALENDAR_LAST_DAY_KEY, currentDate);
    }
  }, [currentDate, viewMode]);

  const handleSwitchToDay = useCallback(() => {
    if (viewMode === 'week') {
      const weekStart = toLocalDateString(getWeekStartDate(currentDate));
      const weekEnd = toLocalDateString(addLocalDays(weekStart, 6));
      const lastDay = typeof window !== 'undefined' ? sessionStorage.getItem(CALENDAR_LAST_DAY_KEY) : null;
      if (lastDay && weekStart && weekEnd && lastDay >= weekStart && lastDay <= weekEnd) {
        setCurrentDate(lastDay);
      } else {
        const today = getTodayLocalDateString();
        if (weekStart && weekEnd && today >= weekStart && today <= weekEnd) {
          setCurrentDate(today);
        }
        // else: keep currentDate as-is (week start = first day of week)
      }
    }
    setViewMode('day');
  }, [currentDate, viewMode, setCurrentDate, setViewMode]);

  const handleCalendarNavigate = useCallback((action) => {
    if (action === 'today') {
      setCurrentDate(getTodayLocalDateString());
      return;
    }

    const days = viewMode === 'week' ? 7 : 1;
    if (action === 'next') {
      const nextDate = addLocalDays(currentDate, days);
      if (nextDate) {
        setCurrentDate(nextDate);
      }
      return;
    }

    if (action === 'prev') {
      const prevDate = addLocalDays(currentDate, -days);
      if (prevDate) {
        setCurrentDate(prevDate);
      }
    }
  }, [currentDate, viewMode, setCurrentDate]);

  const dateForQuery = viewMode === 'week'
    ? toLocalDateString(getWeekStartDate(currentDate))
    : currentDate;

  const {
    instructors: activeInstructors,
    isLoading: instructorsLoading,
    loadError: instructorsError,
    refetch: refetchInstructors,
  } = useCalendarInstructors();
  const { instances, isLoading: instancesLoading, loadError: instancesError, refetch: refetchInstances } = useCalendarInstances(dateForQuery, viewMode);
  const instructors = useMemo(
    () => (instructorsLoading ? activeInstructors : addInstructorsOfLessons(activeInstructors, instances)),
    [activeInstructors, instances, instructorsLoading],
  );
  const { breaks, isLoading: breaksLoading, loadError: breaksError, refetch: refetchBreaks } = useInstructorBreaks(dateForQuery, viewMode);
  const { offers, loadError: offersError, refetch: refetchOffers } = useOneOffOffers(dateForQuery, viewMode, canManageSchedule);
  const offerGroups = useMemo(() => groupOffers(offers), [offers]);
  const isCalendarLoading = instructorsLoading || instancesLoading;
  const calendarError = instancesError || instructorsError;

  const reloadCalendar = useCallback((options) => {
    void refetchInstructors(options);
    void refetchInstances(options);
    void refetchBreaks(options);
    void refetchOffers(options);
  }, [refetchBreaks, refetchInstances, refetchInstructors, refetchOffers]);

  useCalendarAutoRefresh({
    isLoading: isCalendarLoading || breaksLoading,
    loadedAt: instances,
    onRefresh: () => reloadCalendar({ silent: true }),
  });

  const workspaceSummary = useMemo(
    () => buildCalendarWorkspaceSummary({ currentDate, viewMode, instances, instructors, canManage: canManageSchedule }),
    [canManageSchedule, currentDate, instructors, instances, viewMode],
  );

  useEffect(() => {
    if (!selectedInstance?.id || instancesLoading || instancesError) {
      return;
    }

    const refreshedSelectedInstance = instances.find((instance) => instance.id === selectedInstance.id);
    if (refreshedSelectedInstance) {
      setSelectedInstance(refreshedSelectedInstance);
      return;
    }

    setSelectedInstance(null);
    setShowInstanceDialog(false);
  }, [instances, instancesError, instancesLoading, selectedInstance?.id]);

  useEffect(() => {
    setPendingSlotSelection(null);
    setPendingServiceId('');
    setPendingParticipant(null);
    setOpenOffers(null);
    setSelectedInstance(null);
    setShowInstanceDialog(false);
  }, [currentDate, viewMode]);

  useEffect(() => {
    if (!searchParams.has('date') && !searchParams.has('lesson')) return;
    const lessonId = pendingLinkedLessonRef.current;
    if (lessonId) {
      if (!activeOrgId || instancesLoading || instancesError) return;
      pendingLinkedLessonRef.current = '';
      const linkedInstance = instances.find((instance) => instance.id === lessonId);
      if (linkedInstance) {
        setSelectedInstance(linkedInstance);
        setShowInstanceDialog(true);
      } else {
        toast.info('המפגש לא נמצא ביום הזה ביומן. ייתכן שהוא הועבר בתיקון.');
      }
    }
    setSearchParams({}, { replace: true });
  }, [activeOrgId, instances, instancesError, instancesLoading, searchParams, setSearchParams]);

  const handleInstanceClick = (instance) => {
    setPendingSlotSelection(null);
    setSelectedInstance(instance);
    setShowInstanceDialog(true);
  };

  const handleCloseDialog = () => {
    setShowInstanceDialog(false);
  };

  const handleOpenBlankCreateLesson = useCallback(() => {
    setPendingSlotSelection(null);
    setPendingServiceId('');
    setShowAddDialog(true);
  }, []);

  const handleAddSuccess = () => {
    refetchInstances();
    void refetchOffers({ silent: true });
    setPendingSlotSelection(null);
    setPendingServiceId('');
    setPendingParticipant(null);
  };

  const recordOfferAnswer = async (offer) => {
    setBusyOfferEntryId(offer.candidate.entry_id);
    try {
      await authenticatedFetch('one-off-offers', { method: 'POST', body: { org_id: activeOrgId, ...contactBody(offer) } });
      await refetchOffers({ silent: true });
      return true;
    } catch (error) {
      toast.apiError(error, { fallback: 'שמירת התשובה נכשלה.' });
      return false;
    } finally {
      setBusyOfferEntryId('');
    }
  };

  const saveOfferEntry = async (entryId, change, before) => {
    setBusyOfferEntryId(entryId);
    try {
      await authenticatedFetch(`waiting-list/${entryId}`, { method: 'PUT', body: { org_id: activeOrgId, ...change, expected: before } });
      await refetchOffers({ silent: true });
      return true;
    } catch (error) {
      toast.apiError(error, { fallback: 'עדכון רשומת ההמתנה נכשל.' });
      return false;
    } finally {
      setBusyOfferEntryId('');
    }
  };

  // The person asked not to be called again. One press, and one to take it back.
  const handleOfferStop = async ({ candidate, person }) => {
    const change = stopOffersChange(person);
    const before = 'status' in change ? { status: person.entry_status } : { accepts_one_off: true };
    if (!(await saveOfferEntry(candidate.entry_id, change, before))) return;
    toast.success(`${person.name}: לא יוצעו עוד מפגשים מזדמנים.`, {
      duration: 10000,
      action: { label: 'ביטול', onClick: () => { void saveOfferEntry(candidate.entry_id, before, change); } },
    });
  };

  // The answer is saved first, so a colleague sees that this person is being booked.
  const handleOfferBook = async ({ slot, candidate, person, time }) => {
    if (!(await recordOfferAnswer({ slot, candidate, time, outcome: 'accepted' }))) return;
    if (slot.kind === 'free') {
      const booking = offerBooking({ slot, person, time });
      setOpenOffers(null);
      setPendingSlotSelection(booking.selection);
      setPendingServiceId(booking.serviceId);
      setPendingParticipant(booking.participant);
      setShowAddDialog(true);
      return;
    }
    setBusyOfferEntryId(candidate.entry_id);
    try {
      await authenticatedFetch('lesson-instances', {
        method: 'PATCH',
        body: { action: 'add-participant', org_id: activeOrgId, instance_id: slot.lesson_instance_id, client_profile_id: person.client_profile_id },
      });
      toast.success(`${person.name} נוסף/ה לשיעור.`);
      setOpenOffers(null);
      refetchInstances();
    } catch (error) {
      toast.apiError(error, { fallback: 'ההוספה לשיעור נכשלה.' });
    } finally {
      setBusyOfferEntryId('');
      void refetchOffers({ silent: true });
    }
  };

  const handleBreakAdded = () => {
    refetchBreaks();
    void refetchOffers({ silent: true });
  };

  const handleUpdateSuccess = () => {
    refetchInstances();
    void refetchOffers({ silent: true });
  };

  const handleRescheduleSuccess = () => {
    refetchInstances();
    void refetchOffers({ silent: true });
  };

  const handleGenerationApplied = (payload = null) => {
    refetchInstances();
    refreshGenerationReview();
    const createdCount = Number(payload?.summary?.applied_instances || 0);
    const errorCount = Number(payload?.summary?.apply_errors || 0);
    const issueCount = Number(payload?.actionable_issues?.length || 0);

    if (errorCount > 0 || issueCount > 0) {
      toast.warning('היצירה הושלמה חלקית', {
        description: `נוצרו ${createdCount} שיעורים. יש פריטים שדורשים טיפול.`,
      });
      return;
    }

    toast.success('השיעורים נוצרו בהצלחה', {
      description: createdCount > 0
        ? `נוצרו ${createdCount} שיעורים מהתבניות.`
        : 'לא נמצאו שיעורים חדשים ליצירה בטווח שנבחר.',
    });
  };

  const handleDismissGenerationReview = useCallback(() => {
    if (!activeOrgId) {
      return;
    }
    clearGenerationReview(activeOrgId);
    setSavedGenerationReview(null);
  }, [activeOrgId]);

  const handleSlotSelect = (selection) => {
    setSelectedInstance(null);
    setShowInstanceDialog(false);
    setPendingServiceId('');
    setPendingSlotSelection(selection);
  };

  const handleExternalServiceDrop = useCallback(({ serviceId, start, end, resourceId }) => {
    if (!serviceId || !(start instanceof Date) || Number.isNaN(start.getTime()) || !(end instanceof Date) || Number.isNaN(end.getTime()) || !resourceId) {
      toast.error('אי אפשר ליצור שיעור מהשירות שנגרר.');
      return;
    }

    setSelectedInstance(null);
    setShowInstanceDialog(false);
    setPendingServiceId(String(serviceId));
    setPendingSlotSelection({
      start,
      end,
      resourceId: String(resourceId),
      startStr: start.toISOString(),
      endStr: end.toISOString(),
    });
    setShowAddDialog(true);
  }, []);

  const availabilityFixInstructor = useMemo(
    () => instructors.find((instructor) => String(instructor.id) === String(availabilityFixIssue?.instructorId || '')) || null,
    [availabilityFixIssue?.instructorId, instructors],
  );

  const openInstructorWhatsApp = useCallback((instructorOverride = null) => {
    const normalizedInstructorOverride = instructorOverride && typeof instructorOverride === 'object' && 'id' in instructorOverride
      ? instructorOverride
      : null;

    const sourceInstructor = normalizedInstructorOverride
      || selectedInstance?.instructor
      || instructors.find((instructor) => String(instructor.id) === String(selectedInstance?.instructor_employee_id || ''))
      || null;

    if (!sourceInstructor?.id) {
      toast.error('לא נבחר מדריך/ה לשליחת סיכום.');
      return;
    }

    const mode = viewMode === 'week' ? 'week' : 'day';
    const lessons = mode === 'week'
      ? getInstructorWeekLessons(instances, sourceInstructor.id, currentDate)
      : getInstructorDayLessons(instances, sourceInstructor.id, currentDate);
    const instructorBreaks = mode === 'week'
      ? getInstructorWeekBreaks(breaks, sourceInstructor.id, currentDate)
      : getInstructorDayBreaks(breaks, sourceInstructor.id, currentDate);

    if (!lessons.length && !instructorBreaks.length) {
      toast.error(mode === 'week' ? 'אין שיעורים מתוכננים או שהושלמו למדריך/ה השבוע.' : 'אין שיעורים מתוכננים או שהושלמו למדריך/ה ביום הזה.');
      return;
    }

    const message = mode === 'week'
      ? buildInstructorWeekMessage({ instructorName: sourceInstructor.full_name || 'מדריך', dateString: currentDate, lessons, breaks: instructorBreaks })
      : buildInstructorDayMessage({ instructorName: sourceInstructor.full_name || 'מדריך', dateString: currentDate, lessons, breaks: instructorBreaks });

    setWhatsAppCompose({
      mode,
      title: mode === 'week' ? `שליחת סיכום שבועי ל-${sourceInstructor.full_name}` : `שליחת סיכום יומי ל-${sourceInstructor.full_name}`,
      description: sourceInstructor.phone
        ? 'ההודעה מוכנה לשליחה. ניתן לערוך לפני הפתיחה בוואטסאפ.'
        : 'למדריך/ה אין מספר טלפון שמור. יש להזין מספר טלפון כדי להמשיך.',
      phone: sourceInstructor.phone || '',
      message,
    });
  }, [breaks, currentDate, instructors, instances, selectedInstance, viewMode]);
  const handleFixAvailabilityIssue = useCallback((issue) => {
    if (!issue?.instructorId || !issue?.focusServiceId) {
      toast.error('לא נמצא שירות מתאים לתיקון הזמינות.');
      return;
    }

    setAvailabilityFixIssue(issue);
  }, []);
  const handleAvailabilityFixSaved = useCallback(() => {
    setAvailabilityFixIssue(null);
    refetchInstructors();
  }, [refetchInstructors]);

  const handleCalendarEmptyStateAction = useCallback((action, payload = null) => {
    if (action === 'fix_availability') {
      const issue = payload?.availabilityIssue || workspaceSummary.emptyState?.availabilityIssue || workspaceSummary.availabilityIssues?.[0];
      if (issue) {
        handleFixAvailabilityIssue(issue);
      }
      return;
    }

    if (action === 'create_lesson') {
      handleOpenBlankCreateLesson();
      return;
    }

    if (action === 'templates') {
      setShowGenerationDialog(true);
      return;
    }

    if (action === 'employees') {
      navigate('/employees');
      return;
    }

    if (action === 'services') {
      navigate('/services');
    }
  }, [handleFixAvailabilityIssue, handleOpenBlankCreateLesson, navigate, workspaceSummary.availabilityIssues, workspaceSummary.emptyState]);

  return (
    <div className="flex h-full flex-col overflow-y-auto lg:overflow-hidden">
      {/* Compact top bar: page title + action buttons + date navigator + view toggle */}
      <div className="flex-shrink-0 border-b border-slate-100 bg-background px-2 py-1.5 lg:px-4 lg:py-3">
        <div className="mx-auto lg:max-w-[min(1680px,calc(100vw-1.5rem))]">
          <div className="flex flex-wrap items-center justify-between gap-1.5 lg:gap-3 2xl:flex-nowrap">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="sr-only shrink-0 text-lg lg:not-sr-only font-semibold text-neutral-900">יומן</h1>
              {canManageSchedule ? <>
              {/* Split button: primary = new lesson, dropdown = new break */}
              <div className="flex">
                <Button onClick={handleOpenBlankCreateLesson} className="gap-2 rounded-e-none border-e-0">
                  <Plus className="h-4 w-4" />
                  שיעור חדש
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button className="rounded-s-none px-2" data-testid="calendar-add-break-trigger" aria-label="פעולות יצירה נוספות">
                      <ChevronDown className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setShowAddBreakDialog(true)}>
                      <Coffee className="me-2 h-4 w-4" />
                      הוספת הפסקה
                    </DropdownMenuItem>
                    {/* On a wide screen these two have buttons of their own */}
                    <DropdownMenuItem className="lg:hidden" onClick={() => setShowGenerationDialog(true)}>
                      <Wand2 className="me-2 h-4 w-4" />
                      יצירה מתבניות
                    </DropdownMenuItem>
                    <DropdownMenuItem className="lg:hidden" onClick={() => navigate('/calendar/templates')}>
                      <LayoutTemplate className="me-2 h-4 w-4" />
                      תבניות
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <Button variant="outline" onClick={() => setShowGenerationDialog(true)} className="hidden gap-2 lg:inline-flex">
                <Wand2 className="h-4 w-4" />
                יצירה מתבניות
              </Button>
              <Button variant="outline" onClick={() => navigate('/calendar/templates')} className="hidden gap-2 lg:inline-flex">
                <LayoutTemplate className="h-4 w-4" />
                תבניות
              </Button>
              {/* Dragging a service onto the grid needs a wide screen */}
              <CalendarServicePalette triggerClassName="hidden gap-2 lg:inline-flex" />
              </> : null}
            </div>

            {/* Below 2xl the date takes a row of its own: beside the buttons it wraps over several lines. */}
            <div className="order-first flex basis-full justify-center lg:order-last 2xl:order-none 2xl:flex-1 2xl:basis-auto">
              <DateNavigator currentDate={currentDate} onDateChange={setCurrentDate} onNavigate={handleCalendarNavigate} viewMode={viewMode} />
            </div>

            <div className="flex items-center justify-end gap-1.5 lg:gap-2">
              <Button
                variant={viewMode === 'day' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={viewMode === 'day'}
                onClick={handleSwitchToDay}
              >
                יום
              </Button>
              <Button
                variant={viewMode === 'week' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={viewMode === 'week'}
                onClick={() => setViewMode('week')}
              >
                שבוע
              </Button>
              {workspaceSummary.attentionCount > 0 ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="rounded-full border-slate-200 bg-slate-50 text-xs text-slate-700">
                      <TriangleAlert className="text-amber-600 lg:hidden" aria-hidden="true" />
                      <span className="sr-only lg:not-sr-only">דורש תשומת לב:</span> {workspaceSummary.attentionCount}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-[min(20rem,calc(100vw-1rem))] p-3">
                    <ul className="space-y-2 text-sm">
                      {workspaceSummary.attentionQueues.map((queue) => (
                        <li key={queue.id} className="flex items-start justify-between gap-3">
                          <span>
                            <span className="block font-medium text-slate-900">{queue.label}</span>
                            <span className="block text-xs text-slate-600">{queue.description}</span>
                          </span>
                          <span className="font-semibold tabular-nums">{queue.count}</span>
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {breaksError && !calendarError ? (
        <LoadFailedNotice
          className="mx-4 mt-3 flex-shrink-0 flex-row flex-wrap justify-center rounded-lg border border-amber-200 bg-amber-50 py-2"
          message="טעינת ההפסקות נכשלה, ולכן הן לא מוצגות ביומן."
          error={breaksError}
          onRetry={() => refetchBreaks()}
        />
      ) : null}

      {offersError && !calendarError ? (
        <LoadFailedNotice
          className="mx-4 mt-3 flex-shrink-0 flex-row flex-wrap justify-center rounded-lg border border-amber-200 bg-amber-50 py-2"
          message="טעינת ההצעות למפגש מזדמן נכשלה, ולכן הן לא מוצגות ביומן."
          error={offersError}
          onRetry={() => refetchOffers()}
        />
      ) : null}

      {canManageSchedule && savedGenerationReview?.issues?.length > 0 ? (
        <div className="mx-4 mt-3 flex-shrink-0">
          <Alert className="border-amber-300 bg-amber-50 text-amber-950">
            <AlertTitle className="flex items-center gap-2">
              קיימת רשימת טיפול ליצירה מתבניות
              <Badge variant="outline">{savedGenerationReview.issues.length} פריטים</Badge>
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span>
                הרשימה נשמרה: אפשר לתקן תלמידים או תבניות ולחזור אליה.
              </span>
              <Button size="sm" variant="outline" onClick={() => setShowGenerationDialog(true)}>
                לסקירה
              </Button>
              <Button size="sm" variant="ghost" onClick={handleDismissGenerationReview}>
                ניקוי הרשימה
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {/* Calendar workspace — fills remaining viewport height */}
      {calendarError ? (
        <LoadFailedNotice
          className="flex-1 justify-center"
          message="טעינת היומן נכשלה."
          error={calendarError}
          retrying={isCalendarLoading}
          onRetry={() => reloadCalendar()}
        />
      ) : (
        <div className="min-h-0 flex-1 lg:overflow-hidden lg:px-4 lg:pb-4 lg:pt-3">
          <div className="mx-auto h-full lg:max-w-[min(1680px,calc(100vw-1.5rem))]">
            <div className="h-full">
              {/* Calendar card — full width now the operations dock is gone */}
              <div className="flex h-full min-h-0 flex-col bg-white lg:rounded-3xl lg:border lg:border-slate-200 lg:p-4 lg:shadow-sm">
                <ReinexFullCalendar
                  currentDate={currentDate}
                  viewMode={viewMode}
                  instances={instances}
                  breaks={breaks}
                  instructors={instructors}
                  isLoading={isCalendarLoading}
                  calendarNavigationRef={calendarNavigationRef}
                  selectedSlot={pendingSlotSelection}
                  onDateChange={setCurrentDate}
                  onSlotSelect={handleSlotSelect}
                  onEventClick={handleInstanceClick}
                  onEventRescheduled={handleRescheduleSuccess}
                  onExternalServiceDrop={handleExternalServiceDrop}
                  onOpenInstructorWhatsApp={openInstructorWhatsApp}
                  offerGroups={offerGroups}
                  onOpenOffers={setOpenOffers}
                  emptyState={workspaceSummary.emptyState}
                  onEmptyStateAction={handleCalendarEmptyStateAction}
                  onBreakUpdated={refetchBreaks}
                  onBreakClick={setSelectedBreak}
                  canMoveLessons={canManageSchedule}
                  canManageBreaks={canManageSchedule}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      <LessonInstanceDialog
        instance={selectedInstance}
        open={showInstanceDialog && !!selectedInstance}
        onClose={handleCloseDialog}
        onUpdate={handleUpdateSuccess}
      />

      <AddLessonDialog
        open={showAddDialog}
        onClose={() => {
          setShowAddDialog(false);
          setPendingServiceId('');
          setPendingParticipant(null);
        }}
        onSuccess={handleAddSuccess}
        defaultDate={currentDate}
        defaultSelection={pendingSlotSelection}
        defaultServiceId={pendingServiceId}
        defaultParticipant={pendingParticipant}
      />

      <OneOffOffersDialog
        open={Boolean(openOffers)}
        onClose={() => setOpenOffers(null)}
        instructorName={instructors.find((instructor) => instructor.id === openOffers?.instructorId)?.full_name || ''}
        dateLabel={openOffers ? formatDateKey(openOffers.date) : ''}
        slots={(openOffers && offerGroups.get(offerKey(openOffers.instructorId, openOffers.date))?.slots) || []}
        people={offers?.people || {}}
        busyEntryId={busyOfferEntryId}
        onContact={recordOfferAnswer}
        onBook={handleOfferBook}
        onStop={handleOfferStop}
      />

      <ManualGenerationDialog
        open={showGenerationDialog}
        onClose={() => setShowGenerationDialog(false)}
        onApplied={handleGenerationApplied}
        onReviewStateChange={setSavedGenerationReview}
      />

      <InstructorWhatsAppDialog
        open={!!whatsAppCompose}
        onOpenChange={(open) => {
          if (!open) {
            setWhatsAppCompose(null);
          }
        }}
        mode={whatsAppCompose?.mode || 'day'}
        title={whatsAppCompose?.title || ''}
        description={whatsAppCompose?.description || ''}
        phone={whatsAppCompose?.phone || ''}
        onPhoneChange={(value) => setWhatsAppCompose((current) => (current ? { ...current, phone: value } : current))}
        message={whatsAppCompose?.message || ''}
        onMessageChange={(value) => setWhatsAppCompose((current) => (current ? { ...current, message: value } : current))}
      />

      <EditServiceCapabilitiesDialog
        open={!!availabilityFixIssue && !!availabilityFixInstructor}
        onOpenChange={(open) => {
          if (!open) {
            setAvailabilityFixIssue(null);
          }
        }}
        instructor={availabilityFixInstructor}
        orgId={activeOrgId}
        session={session}
        onSaved={handleAvailabilityFixSaved}
        focusServiceId={availabilityFixIssue?.focusServiceId || ''}
        introMessage={availabilityFixIssue?.blocksVisibility
          ? 'למדריך/ה אין חלונות זמינות מוגדרים לשירות זה, ולכן הוא/היא לא מופיעים כרגע ביומן.'
          : 'לשירות זה חסרה זמינות מוגדרת. אפשר לעדכן כאן ולהמשיך ביומן.'}
      />

      <AddBreakDialog
        open={showAddBreakDialog}
        onClose={() => setShowAddBreakDialog(false)}
        onSuccess={handleBreakAdded}
        instructors={activeInstructors}
        defaultDate={currentDate}
      />

      <EditBreakDialog
        open={selectedBreak !== null}
        breakItem={selectedBreak}
        instructorName={instructors.find((i) => String(i.id) === String(selectedBreak?.instructor_employee_id))?.full_name || ''}
        onClose={() => setSelectedBreak(null)}
        onSuccess={() => { setSelectedBreak(null); refetchBreaks(); }}
      />
    </div>
  );
}
