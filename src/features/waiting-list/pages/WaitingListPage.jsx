import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Pencil,
  Send,
  ExternalLink,
  Mail,
  MessageCircle,
  Clock3,
  UserRound,
  Sparkles,
  CalendarPlus2,
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Search,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import PageLayout from '@/components/ui/PageLayout.jsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ComboBoxField, SelectField, TextAreaField, TextField } from '@/components/ui/forms-ui';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { useOrg } from '@/org/OrgContext.jsx';
import { useSupabase } from '@/context/SupabaseContext.jsx';
import { authenticatedFetch } from '@/lib/api-client.js';
import { extractSupportCode, resolveApiErrorMessage } from '@/lib/error-support.js';
import { buildWaitingListInviteWhatsAppMessage } from '@/lib/whatsapp-message-templates.js';
import { normalizeMembershipRole, isAdminOrOffice, isAdminRole } from '@/features/students/utils/endpoints.js';
import AddStudentForm, { AddStudentFormFooter } from '@/features/admin/components/AddStudentForm.jsx';
import ReadOnlyFormAnswersPreview from '@/features/forms/components/ReadOnlyFormAnswersPreview.jsx';
import { toast } from '@/lib/toast.jsx';
import { personalPriceToAgorot } from '@/features/students/utils/student-update.js';
import { ceilClockTimeToGrid } from '@/lib/time-grid.js';
import { formatInstant } from '@/lib/local-time.js';
import { rebaseForm, sameValue } from '@/lib/changed-fields.js';
import ConfirmDialog from '@/components/ui/ConfirmDialog.jsx';
import ErrorMessageText from '@/components/ui/ErrorMessageText.jsx';
import LoadFailedNotice from '@/components/ui/LoadFailedNotice.jsx';
import { useDiscardGuard } from '@/hooks/useDiscardGuard.jsx';
import { useLatestRequest } from '@/hooks/useLatestRequest.js';
import { useListDetail } from '@/hooks/useListDetail.js';
import BackToListButton from '@/components/ui/BackToListButton.jsx';
import {
  buildEntryForm,
  buildStudentName,
  buildStudentOption,
  entryFormChanges,
  entryFormToBody,
  resolveEntryPerson,
} from '@/features/waiting-list/lib/entry-form.js';

const DAYS_OF_WEEK = [
  { value: 0, label: 'ראשון', labelShort: 'א' },
  { value: 1, label: 'שני', labelShort: 'ב' },
  { value: 2, label: 'שלישי', labelShort: 'ג' },
  { value: 3, label: 'רביעי', labelShort: 'ד' },
  { value: 4, label: 'חמישי', labelShort: 'ה' },
  { value: 5, label: 'שישי', labelShort: 'ו' },
  { value: 6, label: 'שבת', labelShort: 'ש' },
];

const STATUS_OPTIONS = [
  { value: 'new', label: 'חדש - טרם נבדק' },
  { value: 'open', label: 'נבדק - בטיפול' },
  { value: 'matched', label: 'שובץ' },
  { value: 'closed', label: 'סגור' },
];

const STATUS_FILTER_OPTIONS = [
  { value: 'active', label: 'חדשים ופתוחים' },
  { value: 'pending_form', label: 'ממתין למילוי' },
  { value: 'new', label: 'חדשים בלבד' },
  { value: 'open', label: 'פתוחים בלבד' },
  { value: 'matched', label: 'שובצו בלבד' },
  { value: 'closed', label: 'סגורים בלבד' },
  { value: 'all', label: 'כולל שובצו וסגורים' },
];

const STATUS_BADGE_VARIANTS = {
  pending_form: 'outline',
  new: 'default',
  open: 'secondary',
  matched: 'default',
  closed: 'outline',
};
const SUGGESTION_MODE_OPTIONS = [
  { value: 'capacity', label: 'מקום פנוי בתבניות' },
  { value: 'empty_slots', label: 'חלונות פנויים ביומן' },
];

const EMPTY_RANGE = { start: '', end: '' };
const FORM_USAGE_WAITING_LIST = 'waiting_list_intake';
const AUTO_REVIEW_DELAY_MS = 3000;

function buildInitialInviteForm() {
  return {
    formId: '',
    studentFirstName: '',
    studentLastName: '',
    identityNumber: '',
    phone: '',
    email: '',
    deliveryMethod: 'whatsapp',
    serviceId: '',
    allowAdditionalServices: false,
    internalNote: '',
  };
}

function formatInviteExpiry(expiresAt) {
  if (!expiresAt) return '';
  return formatInstant(expiresAt, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }) || String(expiresAt);
}

function buildInviteWhatsappMessage({ inviteUrl, expiresAt, serviceName, studentName, organizationName }) {
  const formattedExpiry = formatInviteExpiry(expiresAt);
  return buildWaitingListInviteWhatsAppMessage({
    inviteUrl,
    expiresText: formattedExpiry,
    serviceName,
    studentName,
    organizationName,
  });
}

function mapWaitingListInviteErrorMessage(code) {
  if (extractSupportCode(code)) {
    return code;
  }
  switch (String(code || '').trim()) {
    case 'missing_form_id':
    case 'missing_student_first_name':
    case 'missing_student_last_name':
    case 'missing_identity_number':
    case 'missing_delivery_destination':
    case 'missing_desired_service_id':
      return 'יש להשלים את כל שדות החובה לפני שליחת הטופס.';
    case 'form_not_found':
      return 'טופס ההמתנה שנבחר אינו זמין כרגע. אפשר לרענן את הרשימה ולנסות שוב.';
    case 'form_requires_publish_migration':
      return 'הטופס פורסם בגרסה ישנה. יש ללחוץ על "עדכון הפרסום" ולנסות שוב.';
    case 'form_not_published':
      return 'טופס ההמתנה קיים אך לא פורסם למילוי. יש לפרסם אותו במסך הטפסים ואז לנסות שוב.';
    case 'form_unavailable':
      return 'טופס ההמתנה אינו זמין כרגע (רכיב משותף חסר). יש להשלים את הרכיב החסר ולנסות שוב.';
    case 'form_usage_not_waiting_list':
      return 'הטופס שנבחר אינו מוגדר כטופס רשימת המתנה.';
    case 'failed_to_create_student':
    case 'failed_to_update_student':
    case 'failed_to_prepare_submission':
    case 'failed_to_create_routing':
    case 'failed_to_send_email':
      return 'לא הצלחנו להכין את קישור ההצטרפות כרגע. אפשר לנסות שוב בעוד כמה דקות.';
    default:
      return 'שליחת טופס ההמתנה נכשלה. אפשר לנסות שוב בעוד כמה דקות.';
  }
}

function formatPreferredDays(days = []) {
  if (!Array.isArray(days) || days.length === 0) {
    return '—';
  }
  return days
    .map((day) => DAYS_OF_WEEK.find((entry) => entry.value === day)?.labelShort)
    .filter(Boolean)
    .join(', ');
}

function formatPreferredTimes(preferredTimes = []) {
  if (!Array.isArray(preferredTimes) || preferredTimes.length === 0) {
    return '—';
  }
  return preferredTimes
    .map((entry) => {
      const dayLabel = DAYS_OF_WEEK.find((day) => day.value === entry.day)?.labelShort;
      if (!dayLabel || !Array.isArray(entry.ranges) || entry.ranges.length === 0) {
        return null;
      }
      const ranges = entry.ranges
        .map((range) => `${range.start}-${range.end}`)
        .filter(Boolean)
        .join(', ');
      return ranges ? `${dayLabel}: ${ranges}` : null;
    })
    .filter(Boolean)
    .join(' · ');
}

function formatEntryCreatedAt(value) {
  if (!value) return '—';
  return formatInstant(value, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }) || '—';
}

function getWaitingDays(value) {
  const createdAt = new Date(value || 0).getTime();
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    return 0;
  }
  const diffMs = Date.now() - createdAt;
  return Math.max(0, Math.floor(diffMs / 86400000));
}

function getWaitingAgeTone(days) {
  if (days >= 30) return 'border-red-200 bg-red-50 text-red-800';
  if (days >= 14) return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-border bg-muted/40 text-muted-foreground';
}

function formatWaitingAge(value) {
  const days = getWaitingDays(value);
  if (days <= 0) return 'נוסף היום';
  if (days === 1) return 'ממתין יום אחד';
  return `ממתין ${days} ימים`;
}

function compareWaitingListEntries(left, right) {
  const leftPriority = Number(Boolean(left?.priority_flag));
  const rightPriority = Number(Boolean(right?.priority_flag));
  if (leftPriority !== rightPriority) {
    return rightPriority - leftPriority;
  }

  const leftCreated = new Date(left?.created_at || 0).getTime();
  const rightCreated = new Date(right?.created_at || 0).getTime();
  return leftCreated - rightCreated;
}

function normalizeSearchText(value) {
  return String(value || '').trim().toLowerCase();
}

function entryMatchesSearch(entry, query) {
  if (!query) return true;
  const person = resolveEntryPerson(entry);
  const intakeMeta = getEntryIntakeMeta(entry);
  const intakeSubmission = getEntryIntakeSubmission(entry);
  const haystack = [
    buildStudentName(person),
    person?.phone,
    person?.email,
    person?.identity_number,
    entry?.service?.name,
    entry?.notes,
    intakeMeta.contact_name,
    intakeMeta.hmo_provider_name,
    intakeSubmission.form_name,
    intakeSubmission.answer_search_text,
  ].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(query);
}

function getStatusLabel(status) {
  if (status === 'pending_form') return 'ממתין למילוי';
  return STATUS_OPTIONS.find((option) => option.value === status)?.label || '—';
}

function getEntryIntakeMeta(entry) {
  return entry?.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
}

function getEntryIntakeSubmission(entry) {
  return entry?.intake_submission && typeof entry.intake_submission === 'object' ? entry.intake_submission : {};
}

function getEntryAdditionalAnswerCount(entry) {
  const value = Number(getEntryIntakeSubmission(entry).answer_count);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function getEntryAlertAnswerCount(entry) {
  const value = Number(getEntryIntakeSubmission(entry).alert_count);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function getPaymentPathLabel(meta) {
  if (meta.payment_path_intent === 'hmo') return 'קופת חולים';
  if (meta.payment_path_intent === 'private') return 'פרטי';
  if (meta.payment_path_intent === 'unsure') return 'צריך עזרה';
  return '';
}

function getContactRelationshipLabel(meta) {
  switch (meta.contact_relationship) {
    case 'mother':
      return 'אם';
    case 'father':
      return 'אב';
    case 'caretaker':
      return 'מטפל/ת';
    case 'other':
      return 'אחר';
    case 'self':
      return 'התלמיד/ה עצמו/ה';
    default:
      return '';
  }
}

function getHmoApprovalLabel(meta) {
  if (meta.payment_path_intent !== 'hmo') return '';
  if (meta.hmo_approval_status === 'send_separately') return 'יישלח בנפרד';
  if (meta.hmo_approval_status === 'no_approval_yet') return 'ללא אישור';
  return '';
}

function mapWaitingListSuggestionsErrorMessage(code) {
  if (extractSupportCode(code)) {
    return code;
  }
  switch (String(code || '').trim()) {
    case 'waiting_list_entry_not_found':
      return 'רשומת ההמתנה כבר אינה זמינה. אפשר לרענן את התור ולבחור רשומה אחרת.';
    case 'failed_to_load_instructors':
    case 'failed_to_load_instructor_capabilities':
    case 'failed_to_load_instructor_profiles':
    case 'failed_to_load_lesson_templates':
    case 'failed_to_load_waiting_list_entry':
      return 'לא הצלחנו לחשב הצעות שיבוץ כרגע. אפשר לנסות שוב בעוד כמה רגעים.';
    default:
      return 'טעינת הצעות השיבוץ נכשלה. אפשר לנסות שוב.';
  }
}

function mapWaitingListSuggestionsBlockingReason(code) {
  switch (String(code || '').trim()) {
    case 'missing_service_availability':
      return 'לא נמצאה זמינות שירות מוגדרת עבור המדריכים/ות שיכולים לספק את השירות הזה.';
    case 'missing_service_capability':
      return 'כרגע אין מדריך/ה עם יכולת שירות פעילה עבור השירות המבוקש.';
    case 'no_matching_slots':
      return 'כרגע אין חלונות פנויים שתואמים לרשומת ההמתנה במצב ההצעות הנוכחי.';
    default:
      return 'לא נמצאו כרגע הצעות מתאימות במצב זה.';
  }
}

export default function WaitingListPage() {
  const navigate = useNavigate();
  const { activeOrg, activeOrgId } = useOrg();
  const { session } = useSupabase();

  const membershipRole = normalizeMembershipRole(activeOrg?.membership?.role || null);
  const canManage = isAdminOrOffice(membershipRole);

  const [entries, setEntries] = useState([]);
  const [clientProfiles, setClientProfiles] = useState([]);
  const [services, setServices] = useState([]);
  const [waitingListForms, setWaitingListForms] = useState([]);
  const [loadingWaitingListForms, setLoadingWaitingListForms] = useState(false);
  const [statusFilter, setStatusFilter] = useState('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMeta, setLoadingMeta] = useState(false);
  // Kept as the caught errors: a failed load is shown as unknown, never as an empty list.
  const [listError, setListError] = useState(null);
  const [referenceError, setReferenceError] = useState(null);
  const [formsError, setFormsError] = useState(null);
  const latestEntries = useLatestRequest();
  const [formError, setFormError] = useState(null);
  const [formConflict, setFormConflict] = useState(false);
  // The entry the edit form was opened with, and the form as it opened.
  const [editedEntry, setEditedEntry] = useState(null);
  const [openedForm, setOpenedForm] = useState(() => buildEntryForm());
  const [entryToClose, setEntryToClose] = useState(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formValues, setFormValues] = useState(() => buildEntryForm());
  const [touched, setTouched] = useState({});
  const [timeEditorDay, setTimeEditorDay] = useState(null);
  const [timeEditorOpen, setTimeEditorOpen] = useState(false);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [inviteFormValues, setInviteFormValues] = useState(buildInitialInviteForm());
  const [inviteError, setInviteError] = useState('');
  const [foundStudentByIdNumber, setFoundStudentByIdNumber] = useState(null);
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteMigrating, setInviteMigrating] = useState(false);
  const [inviteResult, setInviteResult] = useState(null);
  const detail = useListDetail('entry', '(max-width: 1279px)');
  const { openId: openEntryId } = detail;
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [autoReviewEligibleEntryId, setAutoReviewEligibleEntryId] = useState('');
  const [autoReviewPendingEntryId, setAutoReviewPendingEntryId] = useState('');
  const [suggestionMode, setSuggestionMode] = useState('capacity');
  const [suggestions, setSuggestions] = useState([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState('');
  const [suggestionsMeta, setSuggestionsMeta] = useState({
    blockingReason: '',
    fixTargets: [],
  });
  const [isAddStudentOpen, setIsAddStudentOpen] = useState(false);
  const [isCreatingStudent, setIsCreatingStudent] = useState(false);
  const [createError, setCreateError] = useState('');
  const [addSubmitDisabled, setAddSubmitDisabled] = useState(false);
  const [pendingAnswersScrollEntryId, setPendingAnswersScrollEntryId] = useState('');
  const [highlightAnswersSection, setHighlightAnswersSection] = useState(false);

  const openSelectCountRef = useRef(0);
  const isClosingSelectRef = useRef(false);
  const answersSectionRef = useRef(null);

  const canFetch = Boolean(session && activeOrgId && canManage);
  const canCreateStudent = isAdminRole(membershipRole);

  const studentOptionMap = useMemo(() => {
    const map = new Map();
    clientProfiles.forEach((profile) => {
      map.set(profile.id, buildStudentOption(profile));
    });
    return map;
  }, [clientProfiles]);

  const studentLabelToId = useMemo(() => {
    const map = new Map();
    clientProfiles.forEach((profile) => {
      const label = buildStudentOption(profile);
      map.set(label.toLowerCase(), {
        clientProfileId: profile.id,
        studentId: profile.student_id || '',
      });
    });
    return map;
  }, [clientProfiles]);

  const studentOptions = useMemo(() => clientProfiles.map(buildStudentOption), [clientProfiles]);

  const serviceOptions = useMemo(
    () => (services || []).map((service) => ({ value: service.id, label: service.name })),
    [services]
  );
  const waitingListFormOptions = useMemo(
    () => (waitingListForms || []).map((form) => ({ value: form.id, label: form.name })),
    [waitingListForms]
  );
  const selectedInviteForm = useMemo(
    () => (waitingListForms || []).find((form) => form.id === inviteFormValues.formId) || null,
    [waitingListForms, inviteFormValues.formId]
  );
  const normalizedSearchQuery = useMemo(() => normalizeSearchText(searchQuery), [searchQuery]);
  const sortedEntries = useMemo(
    () => [...entries]
      .filter((entry) => entryMatchesSearch(entry, normalizedSearchQuery))
      .sort(compareWaitingListEntries),
    [entries, normalizedSearchQuery]
  );
  const selectedEntry = useMemo(
    () => sortedEntries.find((entry) => entry.id === selectedEntryId) || null,
    [sortedEntries, selectedEntryId]
  );

  const loadWaitingListForms = useCallback(async () => {
    if (!canFetch) return;

    setLoadingWaitingListForms(true);
    try {
      const formsPayload = await authenticatedFetch('forms', {
        session,
        params: { org_id: activeOrgId, usage: FORM_USAGE_WAITING_LIST, selection_mode: 'waiting_list_invite' },
      });
      setWaitingListForms(Array.isArray(formsPayload) ? formsPayload : []);
      setFormsError(null);
    } catch (err) {
      setFormsError(err);
    } finally {
      setLoadingWaitingListForms(false);
    }
  }, [canFetch, session, activeOrgId]);

  const loadReferenceData = useCallback(async () => {
    if (!canFetch) return;

    setLoadingMeta(true);
    setReferenceError(null);

    try {
      const [servicesPayload, clientProfilesPayload] = await Promise.all([
        authenticatedFetch('services', {
          session,
          params: { org_id: activeOrgId },
        }),
        authenticatedFetch('client-profiles', {
          session,
          params: { org_id: activeOrgId, status: 'all' },
        }),
      ]);

      setServices(Array.isArray(servicesPayload) ? servicesPayload : []);
      setClientProfiles(Array.isArray(clientProfilesPayload) ? clientProfilesPayload : []);
    } catch (err) {
      setReferenceError(err);
    } finally {
      setLoadingMeta(false);
    }
  }, [canFetch, session, activeOrgId]);

  const loadEntries = useCallback(async () => {
    if (!canFetch) return;

    // Only the answer of the newest filter is shown.
    const isCurrent = latestEntries.begin();
    setLoading(true);
    setListError(null);

    try {
      const payload = await authenticatedFetch('waiting-list', {
        session,
        params: { org_id: activeOrgId, status: statusFilter },
      });
      if (!isCurrent()) return;
      setEntries(Array.isArray(payload) ? payload : []);
    } catch (err) {
      if (!isCurrent()) return;
      setEntries([]);
      setListError(err);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [canFetch, session, activeOrgId, statusFilter, latestEntries]);

  const selectedPreferredDaysKey = selectedEntry?.preferred_days?.join(',') ?? '';
  const selectedPreferredTimesKey = JSON.stringify(selectedEntry?.preferred_times ?? []);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    void loadWaitingListForms();
  }, [loadWaitingListForms]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  useEffect(() => {
    if (!pendingAnswersScrollEntryId || selectedEntryId !== pendingAnswersScrollEntryId) {
      return undefined;
    }

    let highlightTimer = 0;
    const timer = window.setTimeout(() => {
      answersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setHighlightAnswersSection(true);
      highlightTimer = window.setTimeout(() => setHighlightAnswersSection(false), 1400);
      setPendingAnswersScrollEntryId('');
    }, 80);

    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(highlightTimer);
    };
  }, [pendingAnswersScrollEntryId, selectedEntryId]);

  useEffect(() => {
    if (!sortedEntries.length) {
      setSelectedEntryId('');
      return;
    }

    // The entry in the address is chosen first, so a reload stays on it.
    setSelectedEntryId((current) => (
      [current, openEntryId].find((id) => id && sortedEntries.some((entry) => entry.id === id))
        ?? sortedEntries[0].id
    ));
  }, [sortedEntries, openEntryId]);

  useEffect(() => {
    if (!canFetch || !selectedEntry?.id) {
      setSuggestions([]);
      setSuggestionsError('');
      setSuggestionsMeta({ blockingReason: '', fixTargets: [] });
      setLoadingSuggestions(false);
      return;
    }

    if (!['new', 'open'].includes(String(selectedEntry.status || '').toLowerCase())) {
      setSuggestions([]);
      setSuggestionsError('');
      setSuggestionsMeta({ blockingReason: '', fixTargets: [] });
      setLoadingSuggestions(false);
      return;
    }

    let cancelled = false;

    async function fetchSuggestions() {
      setLoadingSuggestions(true);
      setSuggestionsError('');
      try {
        const payload = await authenticatedFetch('waiting-list-suggestions', {
          session,
          params: {
            org_id: activeOrgId,
            entry_id: selectedEntry.id,
            mode: suggestionMode,
          },
        });

        if (!cancelled) {
          setSuggestions(Array.isArray(payload?.suggestions) ? payload.suggestions : []);
          setSuggestionsMeta({
            blockingReason: String(payload?.blocking_reason || ''),
            fixTargets: Array.isArray(payload?.fix_availability_targets) ? payload.fix_availability_targets : [],
          });
        }
      } catch (error) {
        if (!cancelled) {
          setSuggestions([]);
          setSuggestionsError(mapWaitingListSuggestionsErrorMessage(resolveApiErrorMessage(error)));
          setSuggestionsMeta({ blockingReason: '', fixTargets: [] });
        }
      } finally {
        if (!cancelled) {
          setLoadingSuggestions(false);
        }
      }
    }

    void fetchSuggestions();
    return () => {
      cancelled = true;
    };
  }, [canFetch, selectedEntry?.id, selectedEntry?.status, selectedEntry?.desired_service_id, selectedPreferredDaysKey, selectedPreferredTimesKey, suggestionMode, session, activeOrgId]);

  const openEntryDialog = (entry) => {
    const form = buildEntryForm(entry, studentOptionMap);
    setEditedEntry(entry);
    setOpenedForm(form);
    setFormValues(form);
    setTouched({});
    setFormError(null);
    setFormConflict(false);
    setDialogOpen(true);
  };

  const openCreateDialog = () => openEntryDialog(null);
  const openEditDialog = openEntryDialog;

  const { requestClose: requestCloseEntryDialog, discardDialog: entryDiscardDialog } = useDiscardGuard({
    isDirty: dialogOpen && !sameValue(openedForm, formValues),
    busy: isSubmitting,
    onClose: () => setDialogOpen(false),
  });

  // Below the wide layout the list and the details of an entry take turns. An entry that left the
  // list (closed, or filtered out) returns to it.
  const shown = detail.shown(selectedEntryId === detail.openId);
  const { open: openDetails } = detail;

  const selectEntry = (entry) => {
    setSelectedEntryId(entry.id);
    setAutoReviewEligibleEntryId(entry.status === 'pending_form' ? '' : entry.id);
    openDetails(entry.id);
  };

  const jumpToAdditionalAnswers = useCallback((entry) => {
    if (!entry?.id) return;
    setSelectedEntryId(entry.id);
    setAutoReviewEligibleEntryId(entry.id);
    setPendingAnswersScrollEntryId(entry.id);
    openDetails(entry.id);
  }, [openDetails]);

  const handleStudentChange = (value) => {
    const normalized = String(value || '').trim();
    const match = studentLabelToId.get(normalized.toLowerCase()) || null;
    setFormValues((prev) => ({
      ...prev,
      studentSearch: normalized,
      clientProfileId: match?.clientProfileId || '',
      studentId: match?.studentId || '',
    }));
  };

  const handleServiceChange = (value) => {
    setFormValues((prev) => ({ ...prev, serviceId: value }));
  };

  const togglePreferredDay = (dayValue) => {
    setFormValues((prev) => {
      const isSelected = prev.preferredDays.includes(dayValue);
      const nextDays = isSelected
        ? prev.preferredDays.filter((day) => day !== dayValue)
        : [...prev.preferredDays, dayValue].sort((a, b) => a - b);
      const nextPreferredTimes = { ...prev.preferredTimesByDay };
      if (isSelected) {
        delete nextPreferredTimes[dayValue];
      }
      return { ...prev, preferredDays: nextDays, preferredTimesByDay: nextPreferredTimes };
    });

    const currentlySelected = formValues.preferredDays.includes(dayValue);
    if (!currentlySelected) {
      const ranges = formValues.preferredTimesByDay?.[dayValue] || [];
      if (ranges.length === 0) {
        setTimeEditorDay(dayValue);
        setTimeEditorOpen(true);
      }
    }
  };

  const openTimeEditor = (dayValue) => {
    setTimeEditorDay(dayValue);
    setTimeEditorOpen(true);
  };

  const closeTimeEditor = () => {
    setTimeEditorOpen(false);
    setTimeEditorDay(null);
  };

  const handleOpenAddStudentDialog = () => {
    setCreateError('');
    setIsAddStudentOpen(true);
  };

  const resetInviteComposer = useCallback(() => {
    const defaultFormId = waitingListForms.length === 1 ? waitingListForms[0].id : '';
    setInviteFormValues({
      ...buildInitialInviteForm(),
      formId: defaultFormId,
    });
    setInviteError('');
    setFoundStudentByIdNumber(null);
    setInviteResult(null);
  }, [waitingListForms]);

  const { requestClose: requestCloseInviteDialog, discardDialog: inviteDiscardDialog } = useDiscardGuard({
    isDirty: inviteDialogOpen && !inviteResult
      && !sameValue({ ...inviteFormValues, formId: '' }, buildInitialInviteForm()),
    busy: inviteSubmitting || inviteMigrating,
    onClose: () => setInviteDialogOpen(false),
  });

  const openInviteDialog = () => {
    resetInviteComposer();
    setInviteDialogOpen(true);
    if (!waitingListForms.length) {
      void loadWaitingListForms();
    }
  };

  useEffect(() => {
    if (!inviteDialogOpen) return;
    if (waitingListForms.length !== 1) return;
    setInviteFormValues((prev) => (
      prev.formId ? prev : { ...prev, formId: waitingListForms[0].id }
    ));
  }, [inviteDialogOpen, waitingListForms]);

  const handleInviteSubmit = async (event) => {
    event.preventDefault();

    if (selectedInviteForm?.requires_publish_migration) {
      setInviteError('הטופס פורסם בגרסה ישנה. יש לעדכן את הפרסום לפני השליחה.');
      return;
    }

    if (!inviteFormValues.formId || !inviteFormValues.studentFirstName.trim() || !inviteFormValues.studentLastName.trim() || !inviteFormValues.identityNumber.trim() || !inviteFormValues.serviceId) {
      setInviteError('יש לבחור טופס, למלא שם פרטי, שם משפחה ומספר זהות של התלמיד/ה ולבחור שירות.');
      return;
    }

    if (inviteFormValues.deliveryMethod === 'whatsapp' && !inviteFormValues.phone.trim()) {
      setInviteError('יש להזין מספר טלפון לשליחת WhatsApp.');
      return;
    }

    if (inviteFormValues.deliveryMethod === 'email' && !inviteFormValues.email.trim()) {
      setInviteError('יש להזין כתובת אימייל לשליחה.');
      return;
    }

    setInviteSubmitting(true);
    setInviteError('');
    setInviteResult(null);

    try {
      const payload = await authenticatedFetch('waiting-list-intake/send', {
        method: 'POST',
        session,
        body: {
          org_id: activeOrgId,
          form_id: inviteFormValues.formId,
          student_first_name: inviteFormValues.studentFirstName,
          student_last_name: inviteFormValues.studentLastName,
          identity_number: inviteFormValues.identityNumber || null,
          phone: inviteFormValues.phone || null,
          email: inviteFormValues.email || null,
          delivery_method: inviteFormValues.deliveryMethod,
          desired_service_id: inviteFormValues.serviceId,
          allow_additional_services: inviteFormValues.allowAdditionalServices,
          internal_note: inviteFormValues.internalNote || null,
        },
      });

      setInviteResult(payload);
      if (payload?.delivery_status === 'email_failed') {
        toast.warning('שליחת האימייל נכשלה. אפשר להשתמש בקישור הידני.');
      } else if (inviteFormValues.deliveryMethod === 'email') {
        toast.success('קישור הטופס נשלח באימייל.');
      } else {
        toast.success('קישור הטופס מוכן לשליחה בוואטסאפ.');
      }
      await loadEntries();
    } catch (error) {
      const errorCode = resolveApiErrorMessage(error);
      setInviteError(mapWaitingListInviteErrorMessage(errorCode));
    } finally {
      setInviteSubmitting(false);
    }
  };

  const handleMigrateInviteForm = useCallback(async () => {
    const formId = inviteFormValues.formId;
    if (!formId || !activeOrgId || !session) {
      setInviteError('יש לבחור טופס.');
      return;
    }

    setInviteMigrating(true);
    setInviteError('');
    try {
      await authenticatedFetch(`forms/${formId}`, {
        method: 'PUT',
        session,
        body: {
          org_id: activeOrgId,
          action: 'migrate_publish_structure',
        },
      });
      toast.success('הפרסום של הטופס עודכן.');
      await loadWaitingListForms();
    } catch (error) {
      const errorCode = resolveApiErrorMessage(error);
      setInviteError(mapWaitingListInviteErrorMessage(errorCode));
    } finally {
      setInviteMigrating(false);
    }
  }, [activeOrgId, inviteFormValues.formId, loadWaitingListForms, session]);

  const handlePrepareAdditionalInvite = () => {
    resetInviteComposer();
  };

  const handleOpenSuggestionInTemplateManager = useCallback((suggestion) => {
    if (!selectedEntry) return;
    const selectedService = services.find((service) => service.id === selectedEntry.desired_service_id);

    const params = new URLSearchParams({
      waiting_list_entry_id: selectedEntry.id,
      suggestion_mode: suggestion.mode || suggestionMode,
      student_id: selectedEntry.student_id || '',
      client_profile_id: selectedEntry.client_profile_id || '',
      student_name: buildStudentName(resolveEntryPerson(selectedEntry)),
      service_id: selectedEntry.desired_service_id || '',
      service_name: selectedEntry.service?.name || '',
      instructor_id: suggestion.instructor_id || '',
      day_of_week: String(suggestion.day_of_week ?? ''),
      time_of_day: suggestion.time_of_day || '',
      duration_minutes: String(suggestion.duration_minutes || selectedService?.duration_minutes || 60),
    });

    if (suggestion.source_template_id) {
      params.set('source_template_id', suggestion.source_template_id);
    }

    navigate(`/calendar/templates?${params.toString()}`);
  }, [navigate, selectedEntry, suggestionMode, services]);

  const handleFixAvailabilityTarget = useCallback((target) => {
    if (!selectedEntry || !target?.instructor_id || !target?.service_id) return;

    const params = new URLSearchParams({
      fix_availability: '1',
      fix_type: target.fix_type || suggestionsMeta.blockingReason || '',
      waiting_list_entry_id: selectedEntry.id,
      student_id: selectedEntry.student_id || '',
      client_profile_id: selectedEntry.client_profile_id || '',
      student_name: buildStudentName(resolveEntryPerson(selectedEntry)),
      service_id: target.service_id || selectedEntry.desired_service_id || '',
      service_name: selectedEntry.service?.name || '',
      instructor_id: target.instructor_id,
    });

    navigate(`/calendar/templates?${params.toString()}`);
  }, [navigate, selectedEntry, suggestionsMeta.blockingReason]);

  const inviteWhatsappLink = useMemo(() => {
    if (!inviteResult?.invite_url || !inviteResult?.phone) return '';
    const digits = String(inviteResult.phone).replace(/[^\d]/g, '');
    const normalizedPhone = digits.startsWith('972')
      ? digits
      : digits.startsWith('0')
        ? `972${digits.slice(1)}`
        : digits;
    const serviceName = inviteResult?.desired_service?.name || '';
    const studentName = [inviteResult?.student_first_name, inviteResult?.student_last_name].filter(Boolean).join(' ').trim();
    const message = buildInviteWhatsappMessage({
      inviteUrl: inviteResult.invite_url,
      expiresAt: inviteResult?.expires_at,
      serviceName,
      studentName,
      organizationName: activeOrg?.name,
    });
    return `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`;
  }, [activeOrg?.name, inviteResult]);

  const handleAddStudentDialogOpenChange = (open) => {
    if (!open) {
      openSelectCountRef.current = 0;
      isClosingSelectRef.current = false;
      setIsAddStudentOpen(false);
      setCreateError('');
    } else {
      setIsAddStudentOpen(true);
    }
  };

  const handleAddStudentSubmit = async (formData) => {
    if (!session || !activeOrgId) {
      setCreateError('אין חיבור לשרת. יש לבדוק את החיבור לאינטרנט ולנסות שוב.');
      return;
    }

    setIsCreatingStudent(true);
    setCreateError('');

    const body = {
      org_id: activeOrgId,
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
    };

    try {
      const createdStudent = await authenticatedFetch('students-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        session,
      });
      toast.success('התלמיד נוסף בהצלחה');
      setClientProfiles((prev) => prev.map((profile) => (
        profile.id === createdStudent?.client_profile_id
          ? { ...profile, student_id: createdStudent.id, is_student: true }
          : profile
      )));
      if (createdStudent?.id) {
        setFormValues((prev) => ({
          ...prev,
          clientProfileId: createdStudent.client_profile_id || prev.clientProfileId,
          studentId: createdStudent.id,
          studentSearch: buildStudentOption(createdStudent),
        }));
      }
      setIsAddStudentOpen(false);
    } catch (error) {
      const apiMessage = resolveApiErrorMessage(error);
      const apiCode = error?.data?.error || error?.data?.code || error?.code;
      let message = 'הוספת תלמיד נכשלה.';
      if (apiCode === 'identity_number_duplicate' || apiMessage === 'duplicate_identity_number') {
        message = 'תעודת זהות קיימת כבר במערכת.';
      } else if (apiMessage === 'missing national id') {
        message = 'יש להזין מספר זהות.';
      } else if (apiMessage === 'invalid national id') {
        message = 'מספר זהות לא תקין. יש להזין 5–12 ספרות.';
      } else if (apiCode === 'schema_upgrade_required') {
        message = 'המערכת בעדכון כרגע. אפשר לנסות שוב בעוד כמה דקות.';
      }
      setCreateError(message);
      toast.error(message);
    } finally {
      setIsCreatingStudent(false);
    }
  };

  const addPreferredTime = (dayValue) => {
    setFormValues((prev) => {
      const currentRanges = prev.preferredTimesByDay?.[dayValue] || [];
      const nextRanges = [...currentRanges, { ...EMPTY_RANGE }];
      return {
        ...prev,
        preferredTimesByDay: {
          ...prev.preferredTimesByDay,
          [dayValue]: nextRanges,
        },
      };
    });
  };

  const updatePreferredTime = (dayValue, index, field, value) => {
    setFormValues((prev) => {
      const currentRanges = prev.preferredTimesByDay?.[dayValue] || [];
      const nextRanges = currentRanges.map((range, idx) => (
        idx === index ? { ...range, [field]: value } : range
      ));
      return {
        ...prev,
        preferredTimesByDay: {
          ...prev.preferredTimesByDay,
          [dayValue]: nextRanges,
        },
      };
    });
  };

  const removePreferredTime = (dayValue, index) => {
    setFormValues((prev) => {
      const currentRanges = prev.preferredTimesByDay?.[dayValue] || [];
      const nextRanges = currentRanges.filter((_, idx) => idx !== index);
      const nextPreferredTimes = { ...prev.preferredTimesByDay };
      if (nextRanges.length) {
        nextPreferredTimes[dayValue] = nextRanges;
      } else {
        delete nextPreferredTimes[dayValue];
      }
      return {
        ...prev,
        preferredTimesByDay: nextPreferredTimes,
      };
    });
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    const nextTouched = {
      studentId: true,
      serviceId: true,
    };
    setTouched(nextTouched);

    if (!formValues.clientProfileId || !formValues.serviceId) {
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    setFormConflict(false);

    try {
      if (formValues.id) {
        const { changes, expected, isEmpty } = entryFormChanges(formValues, editedEntry);
        if (!isEmpty) {
          await authenticatedFetch(`waiting-list/${formValues.id}`, {
            method: 'PUT',
            session,
            body: { org_id: activeOrgId, ...changes, expected },
          });
        }
      } else {
        await authenticatedFetch('waiting-list', {
          method: 'POST',
          session,
          body: { org_id: activeOrgId, ...entryFormToBody(formValues) },
        });
      }
      setDialogOpen(false);
      await loadEntries();
    } catch (err) {
      const current = err?.data?.message === 'record_changed' ? err.data.current : null;
      if (current) {
        // What was typed stays; every other field takes the current value, so the next save changes
        // only what was typed.
        const currentForm = buildEntryForm(current, studentOptionMap);
        setFormValues((form) => rebaseForm(openedForm, form, currentForm));
        setOpenedForm(currentForm);
        setEditedEntry(current);
        setFormConflict(true);
        void loadEntries();
      } else {
        setFormError(err);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const snapPreferredTimeToGrid = (dayValue, index, field) => {
    setFormValues((prev) => {
      const currentRanges = prev.preferredTimesByDay?.[dayValue] || [];
      const nextRanges = currentRanges.map((range, idx) => (
        idx === index ? { ...range, [field]: ceilClockTimeToGrid(range?.[field]) } : range
      ));
      return {
        ...prev,
        preferredTimesByDay: {
          ...prev.preferredTimesByDay,
          [dayValue]: nextRanges,
        },
      };
    });
  };

  const updateWaitingListEntry = useCallback(async (entry, updates, successMessage, options = {}) => {
    if (!entry?.id) return;
    const showLoadingToast = options.showLoadingToast !== false;
    const toastId = showLoadingToast ? toast.loading(options.loadingMessage || 'מעדכנים את הרשומה...') : null;
    try {
      const updatedEntry = await authenticatedFetch(`waiting-list/${entry.id}`, {
        method: 'PUT',
        session,
        body: {
          org_id: activeOrgId,
          ...updates,
          expected: Object.fromEntries(Object.keys(updates).map((key) => [key, entry[key] ?? null])),
        },
      });
      // The answer of a save has no intake form, so the one already loaded stays.
      setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, ...updatedEntry } : item)));
      if (showLoadingToast) {
        toast.success(successMessage, { id: toastId });
      } else if (successMessage) {
        toast.success(successMessage);
      }
    } catch (error) {
      if (showLoadingToast) {
        toast.apiError(error, { id: toastId, action: 'עדכון רשומת ההמתנה', fallback: 'עדכון רשומת ההמתנה נכשל.' });
      } else {
        toast.apiError(error, { action: 'עדכון רשומת ההמתנה', fallback: 'עדכון רשומת ההמתנה נכשל.' });
      }
      if (error?.data?.message === 'record_changed') void loadEntries();
    }
  }, [activeOrgId, loadEntries, session]);

  const handleMarkChecked = useCallback((entry) => {
    setAutoReviewEligibleEntryId('');
    setAutoReviewPendingEntryId('');
    void updateWaitingListEntry(entry, { status: 'open' }, 'הרשומה סומנה כנבדקה.');
  }, [updateWaitingListEntry]);

  const handleMarkUnchecked = useCallback((entry) => {
    setAutoReviewEligibleEntryId('');
    setAutoReviewPendingEntryId('');
    void updateWaitingListEntry(entry, { status: 'new' }, 'הרשומה סומנה כלא נבדקה.');
  }, [updateWaitingListEntry]);

  const handleCloseEntry = useCallback((entry) => {
    void updateWaitingListEntry(entry, { status: 'closed' }, 'הרשומה נסגרה.');
  }, [updateWaitingListEntry]);

  const handleTogglePriority = useCallback((entry) => {
    const nextPriority = !entry?.priority_flag;
    void updateWaitingListEntry(
      entry,
      { priority_flag: nextPriority },
      nextPriority ? 'הרשומה סומנה כדחופה.' : 'סימון הדחיפות הוסר.'
    );
  }, [updateWaitingListEntry]);

  useEffect(() => {
    if (
      !canFetch ||
      !selectedEntry?.id ||
      selectedEntry.id !== autoReviewEligibleEntryId ||
      selectedEntry.status !== 'new' ||
      dialogOpen
    ) {
      setAutoReviewPendingEntryId('');
      return undefined;
    }

    const entryToReview = selectedEntry;
    setAutoReviewPendingEntryId(entryToReview.id);

    const timeoutId = window.setTimeout(() => {
      void updateWaitingListEntry(
        entryToReview,
        { status: 'open' },
        'הרשומה סומנה כנבדקה.',
        { showLoadingToast: false }
      );
      setAutoReviewEligibleEntryId((current) => (current === entryToReview.id ? '' : current));
      setAutoReviewPendingEntryId((current) => (current === entryToReview.id ? '' : current));
    }, AUTO_REVIEW_DELAY_MS);

    return () => {
      window.clearTimeout(timeoutId);
      setAutoReviewPendingEntryId((current) => (current === entryToReview.id ? '' : current));
    };
  }, [canFetch, selectedEntry, autoReviewEligibleEntryId, dialogOpen, updateWaitingListEntry]);

  const studentError = touched.studentId && !formValues.clientProfileId ? 'בחרו לקוח/ה מהרשימה.' : '';
  const serviceError = touched.serviceId && !formValues.serviceId ? 'בחרו שירות.' : '';

  const pageActions = canManage ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={openInviteDialog} className="gap-2" size="sm" variant="outline">
        <Send className="h-4 w-4" />
        {inviteResult ? 'שליחת טופס נוסף' : 'שליחת טופס המתנה'}
      </Button>
      <Button onClick={openCreateDialog} className="gap-2" size="sm">
        <Plus className="h-4 w-4" />
        רשומה חדשה
      </Button>
    </div>
  ) : null;

  if (!activeOrgId) {
    return (
      <PageLayout title="רשימת המתנה">
        <Card>
          <CardContent className="p-4 text-sm text-neutral-600">
            בחרו ארגון כדי לצפות ברשימת ההמתנה.
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

  if (!canManage) {
    return (
      <PageLayout title="רשימת המתנה">
        <Card>
          <CardContent className="p-4 text-sm text-neutral-600">
            אין הרשאה לניהול רשימת ההמתנה.
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

  return (
    <PageLayout title="רשימת המתנה" description="מרחב עבודה לשיבוץ וניהול מתעניינים" actions={shown.back ? null : pageActions}>
      {shown.list ? <Card className="mb-4">
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-col gap-2 sm:gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="grid w-full gap-2 sm:gap-3 md:grid-cols-[minmax(220px,280px)_minmax(240px,360px)]">
              <SelectField
                id="waiting-list-status-filter"
                label="תצוגת תור"
                value={statusFilter}
                onChange={setStatusFilter}
                options={STATUS_FILTER_OPTIONS}
              />
              <div className="space-y-2">
                <Label htmlFor="waiting-list-search" className="max-md:sr-only">חיפוש בתור</Label>
                <div className="relative">
                  <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    id="waiting-list-search"
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-9 py-2 text-base sm:text-sm"
                    placeholder="שם, טלפון, שירות או הערה"
                  />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>מוצגות: {sortedEntries.length}</span>
              {statusFilter === 'pending_form' ? (
                <span>טפסים ממתינים: {entries.length}</span>
              ) : (
                <>
                  <span>חדשות: {entries.filter((entry) => entry.status === 'new').length}</span>
                  <span>נבדקו: {entries.filter((entry) => entry.status === 'open').length}</span>
                  <span>דחופות: {entries.filter((entry) => entry.priority_flag).length}</span>
                  <span>מעל 14 יום: {entries.filter((entry) => ['new', 'open'].includes(entry.status) && getWaitingDays(entry.created_at) >= 14).length}</span>
                </>
              )}
              {loadingMeta ? <span>טוענים שירותים ולקוחות...</span> : null}
            </div>
          </div>
        </CardContent>
      </Card> : null}

      {referenceError || formsError ? (
        <LoadFailedNotice
          className="mb-4 rounded-md border border-red-200 bg-red-50 py-3"
          message={referenceError ? 'לא הצלחנו לטעון את השירותים והלקוחות.' : 'לא הצלחנו לטעון את טפסי ההמתנה.'}
          error={referenceError || formsError}
          retrying={loadingMeta || loadingWaitingListForms}
          onRetry={() => {
            if (referenceError) void loadReferenceData();
            if (formsError) void loadWaitingListForms();
          }}
        />
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)_380px]">
        {shown.list ? <Card className="max-sm:[--card-space:0.625rem] xl:sticky xl:top-4 xl:max-h-[calc(100vh-6rem)] xl:min-h-[70vh] xl:self-start xl:overflow-y-auto">
          <CardHeader className="pb-3 max-sm:sr-only">
            <CardTitle className="text-base">{statusFilter === 'pending_form' ? 'טפסים ממתינים למילוי' : 'תור טיפול'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 max-sm:pt-[--card-space] sm:space-y-3">
            {loading ? (
              <div role="status" className="text-sm text-neutral-500">טוענים את הרשימה...</div>
            ) : listError ? (
              <LoadFailedNotice message="לא הצלחנו לטעון את רשימת ההמתנה." error={listError} onRetry={loadEntries} />
            ) : sortedEntries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-6 text-sm text-neutral-500">
                לא נמצאו רשומות בתצוגה הנוכחית.
              </div>
            ) : (
              sortedEntries.map((entry) => {
                const intakeMeta = getEntryIntakeMeta(entry);
                const isSelected = selectedEntryId === entry.id;
                const person = resolveEntryPerson(entry);
                const waitingDays = getWaitingDays(entry.created_at);
                const additionalAnswerCount = getEntryAdditionalAnswerCount(entry);
                const alertAnswerCount = getEntryAlertAnswerCount(entry);

                return (
                  <div
                    key={entry.id}
                    data-testid="waiting-list-entry"
                    className={cn(
                      'w-full rounded-2xl border p-3 text-start transition-colors sm:p-4',
                      isSelected
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border/70 bg-background hover:border-primary/30 hover:bg-muted/30',
                      entry.priority_flag && 'border-red-300',
                    )}
                  >
                    <button
                      type="button"
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => selectEntry(entry)}
                      className="block w-full rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                    <span className="flex items-start justify-between gap-3 sm:mb-2">
                      <span className="block space-y-1">
                        <span className="block font-medium text-foreground">{buildStudentName(person)}</span>
                        <span className="block text-sm text-muted-foreground">{entry.service?.name || 'ללא שירות'}</span>
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        <Badge variant={STATUS_BADGE_VARIANTS[entry.status] || 'outline'}>
                          {getStatusLabel(entry.status)}
                        </Badge>
                        {entry.priority_flag ? <Badge variant="destructive">דחוף</Badge> : null}
                        {entry.accepts_one_off ? <Badge variant="secondary">מפגש מזדמן</Badge> : null}
                        <span className={cn('rounded-full border px-2 py-0.5 text-xs', getWaitingAgeTone(waitingDays))}>
                          {formatWaitingAge(entry.created_at)}
                        </span>
                      </span>
                    </span>

                    <span className="hidden space-y-1 text-xs text-muted-foreground sm:block">
                      <span className="block">{entry.status === 'pending_form' ? 'נשלח' : 'נוצר'}: {formatEntryCreatedAt(entry.created_at)}</span>
                      <span className="block">ימי זמינות: {formatPreferredDays(entry.preferred_days)}</span>
                      <span className="block">טווחים: {formatPreferredTimes(entry.preferred_times)}</span>
                    </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-2 [&>*]:mt-2 sm:[&>*]:mt-3">
                      {!entry?.student_id ? (
                        <Badge variant="outline" className="max-sm:hidden">
                          {entry.status === 'pending_form' ? 'לקוח/ה חד-פעמי/ת' : 'טרם הומר/ה לתלמיד/ה'}
                        </Badge>
                      ) : null}
                      {intakeMeta.source === 'waiting_list_intake' ? <Badge variant="secondary">נוצר מטופס</Badge> : null}
                      {entry.status === 'pending_form' ? <Badge variant="secondary">נשלח וממתין למילוי</Badge> : null}
                      {additionalAnswerCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => jumpToAdditionalAnswers(entry)}
                          className={cn(
                            'inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium hover:bg-muted',
                            alertAnswerCount > 0
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : 'border-border bg-background text-foreground',
                          )}
                        >
                          {additionalAnswerCount} תשובות נוספות
                        </button>
                      ) : null}
                      {alertAnswerCount > 0 ? <Badge variant="destructive">דורש תשומת לב</Badge> : null}
                    </div>
                    {entry.status !== 'pending_form' ? <div className="mt-3 hidden flex-wrap gap-2 sm:flex">
                      {entry.status === 'new' ? (
                        <button
                          type="button"
                          onClick={() => handleMarkChecked(entry)}
                          className="inline-flex h-10 items-center sm:h-9 gap-1 rounded-md border border-border px-3 text-xs text-foreground hover:bg-muted"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          סימון כנבדק
                        </button>
                      ) : entry.status === 'open' ? (
                        <button
                          type="button"
                          onClick={() => handleMarkUnchecked(entry)}
                          className="inline-flex h-10 items-center sm:h-9 rounded-md border border-border px-3 text-xs text-foreground hover:bg-muted"
                        >
                          סימון כלא נבדק
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => handleTogglePriority(entry)}
                        className="inline-flex h-10 items-center sm:h-9 rounded-md border border-border px-3 text-xs text-foreground hover:bg-muted"
                      >
                        {entry.priority_flag ? 'הסרת דחיפות' : 'סימון כדחוף'}
                      </button>
                    </div> : null}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card> : null}

        {shown.back ? <BackToListButton onClick={detail.close}>חזרה לרשימה</BackToListButton> : null}
        {shown.details ? <Card className="xl:min-h-[70vh]">
          <CardHeader className="pb-3 max-xl:sr-only">
            <CardTitle className="text-base">פרטי רשומה</CardTitle>
          </CardHeader>
          <CardContent>
            {!selectedEntry ? (
              <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
                בחרו רשומה מהתור כדי לראות את הפרטים ואת הצעות השיבוץ.
              </div>
            ) : (
              (() => {
                const intakeMeta = getEntryIntakeMeta(selectedEntry);
                const person = resolveEntryPerson(selectedEntry);
                const paymentPathLabel = getPaymentPathLabel(intakeMeta);
                const contactRelationshipLabel = getContactRelationshipLabel(intakeMeta);
                const hmoApprovalLabel = getHmoApprovalLabel(intakeMeta);
                const intakeSubmission = getEntryIntakeSubmission(selectedEntry);
                const additionalAnswerCount = getEntryAdditionalAnswerCount(selectedEntry);
                const alertAnswerCount = getEntryAlertAnswerCount(selectedEntry);

                return (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <UserRound className="h-4 w-4 text-muted-foreground" />
                          <h2 className="text-lg font-semibold text-foreground">{buildStudentName(person)}</h2>
                        </div>
                        <div className="text-sm text-muted-foreground">{selectedEntry.service?.name || 'ללא שירות מוגדר'}</div>
                        {selectedEntry.status === 'pending_form' ? (
                          <div className="text-sm text-muted-foreground">
                            טופס: {intakeSubmission.form_name || 'טופס רשימת המתנה'}
                          </div>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={STATUS_BADGE_VARIANTS[selectedEntry.status] || 'outline'}>
                            {getStatusLabel(selectedEntry.status)}
                          </Badge>
                          {selectedEntry.priority_flag ? <Badge variant="destructive">דחוף</Badge> : null}
                          {selectedEntry.accepts_one_off ? <Badge variant="secondary">מפגש מזדמן</Badge> : null}
                          {!selectedEntry?.student_id ? (
                            <Badge variant="outline">
                              {selectedEntry.status === 'pending_form' ? 'לקוח/ה חד-פעמי/ת' : 'טרם הומר/ה לתלמיד/ה'}
                            </Badge>
                          ) : null}
                          {intakeMeta.source === 'waiting_list_intake' ? <Badge variant="secondary">נוצר מטופס</Badge> : null}
                          {additionalAnswerCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => jumpToAdditionalAnswers(selectedEntry)}
                              className={cn(
                                'inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium hover:bg-muted',
                                alertAnswerCount > 0
                                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                                  : 'border-border bg-background text-foreground',
                              )}
                            >
                              {additionalAnswerCount} תשובות נוספות
                            </button>
                          ) : null}
                          {alertAnswerCount > 0 ? <Badge variant="destructive">דורש תשומת לב</Badge> : null}
                          {autoReviewPendingEntryId === selectedEntry.id ? (
                            <span className="text-xs text-muted-foreground">יסומן כנבדק בעוד רגע</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {selectedEntry.status === 'new' ? (
                          <Button variant="outline" size="sm" onClick={() => handleMarkChecked(selectedEntry)} className="gap-2">
                            <CheckCircle2 className="h-4 w-4" />
                            סימון כנבדק
                          </Button>
                        ) : selectedEntry.status === 'open' ? (
                          <Button variant="outline" size="sm" onClick={() => handleMarkUnchecked(selectedEntry)} className="gap-2">
                            <CheckCircle2 className="h-4 w-4" />
                            סימון כלא נבדק
                          </Button>
                        ) : null}
                        {['new', 'open'].includes(String(selectedEntry.status || '').toLowerCase())
                          || (selectedEntry.status === 'matched' && selectedEntry.accepts_one_off && !selectedEntry.seeks_regular_slot) ? (
                          <Button variant="outline" size="sm" onClick={() => setEntryToClose(selectedEntry)} className="gap-2">
                            <XCircle className="h-4 w-4" />
                            סגירת הרשומה
                          </Button>
                        ) : null}
                        {selectedEntry.accepts_one_off && selectedEntry.seeks_regular_slot && selectedEntry.status !== 'closed' ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => updateWaitingListEntry(selectedEntry, { accepts_one_off: false }, 'לא יוצעו עוד מפגשים מזדמנים.')}
                          >
                            הפסקת הצעות מזדמנות
                          </Button>
                        ) : null}
                        {selectedEntry.status !== 'pending_form' ? (
                          <>
                            <Button variant="outline" size="sm" onClick={() => handleTogglePriority(selectedEntry)} className="gap-2">
                              <AlertTriangle className="h-4 w-4" />
                              {selectedEntry.priority_flag ? 'הסרת דחיפות' : 'סימון כדחוף'}
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => openEditDialog(selectedEntry)} className="gap-2">
                              <Pencil className="h-4 w-4" />
                              עריכת רשומה
                            </Button>
                          </>
                        ) : null}
                        <Button asChild variant="outline" size="sm" className="gap-2">
                      <Link to={selectedEntry.student_id
                        ? `/students/${selectedEntry.student_id}${selectedEntry.status === 'pending_form' ? '/forms' : ''}`
                        : `/one-time-customers/${selectedEntry.client_profile_id}${selectedEntry.status === 'pending_form' ? '/forms' : ''}`}>
                        <ArrowLeft className="h-4 w-4" />
                        {selectedEntry.status === 'pending_form'
                          ? 'פתיחת הטפסים'
                          : selectedEntry.student_id ? 'פתיחת כרטיס התלמיד' : 'פתיחת כרטיס הלקוח'}
                      </Link>
                        </Button>
                      </div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="rounded-2xl border border-border/70 bg-background p-4">
                        <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                          <Clock3 className="h-4 w-4 text-muted-foreground" />
                          זמינות והעדפות
                        </div>
                        <div className="space-y-2 text-sm text-muted-foreground">
                          <div>ימי זמינות: <span className="font-medium text-foreground">{selectedEntry.status === 'pending_form' ? 'טרם מולא' : formatPreferredDays(selectedEntry.preferred_days)}</span></div>
                          <div>טווחי זמן: <span className="font-medium text-foreground">{selectedEntry.status === 'pending_form' ? 'טרם מולא' : formatPreferredTimes(selectedEntry.preferred_times)}</span></div>
                          <div>נוצר: <span className="font-medium text-foreground">{formatEntryCreatedAt(selectedEntry.created_at)}</span></div>
                          <div>זמן המתנה: <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', getWaitingAgeTone(getWaitingDays(selectedEntry.created_at)))}>{formatWaitingAge(selectedEntry.created_at)}</span></div>
                        </div>
                      </div>

                      <div className="rounded-2xl border border-border/70 bg-background p-4">
                        <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                          <Sparkles className="h-4 w-4 text-muted-foreground" />
                          פרטי קליטה
                        </div>
                        <div className="space-y-2 text-sm text-muted-foreground">
                          <div>טלפון: <span className="font-medium text-foreground">{person?.phone || '—'}</span></div>
                          <div>אימייל: <span className="font-medium text-foreground">{person?.email || '—'}</span></div>
                          {intakeMeta.identity_number_conflict_client_profile_id ? (
                            <div className="text-amber-800">
                              תעודת הזהות שמולאה בטופס שייכת ללקוח אחר ולא נשמרה כאן.{' '}
                              <Link className="font-medium underline" to={`/one-time-customers/${intakeMeta.identity_number_conflict_client_profile_id}`}>
                                לכרטיס הלקוח
                              </Link>
                            </div>
                          ) : null}
                          {intakeMeta.contact_relationship && intakeMeta.contact_relationship !== 'self' && intakeMeta.contact_name ? (
                            <div>איש קשר: <span className="font-medium text-foreground">{intakeMeta.contact_name}</span></div>
                          ) : null}
                          {intakeMeta.contact_relationship && intakeMeta.contact_relationship !== 'self' && contactRelationshipLabel ? (
                            <div>קשר למתעניין/ת: <span className="font-medium text-foreground">{contactRelationshipLabel}</span></div>
                          ) : null}
                          {paymentPathLabel ? (
                            <div>מסלול תשלום: <span className="font-medium text-foreground">{paymentPathLabel}</span></div>
                          ) : null}
                          {intakeMeta.hmo_provider_name ? (
                            <div>גורם מממן: <span className="font-medium text-foreground">{intakeMeta.hmo_provider_name}</span></div>
                          ) : null}
                          {hmoApprovalLabel ? (
                            <div>סטטוס אישור: <span className="font-medium text-foreground">{hmoApprovalLabel}</span></div>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-border/70 bg-background p-4">
                      <div className="mb-2 text-sm font-medium text-foreground">הערות ודגשים</div>
                      <div className="text-sm text-muted-foreground">
                        {selectedEntry.notes?.trim() ? selectedEntry.notes : 'אין הערות נוספות ברשומה זו.'}
                      </div>
                    </div>

                    {additionalAnswerCount > 0 ? (
                      <div
                        ref={answersSectionRef}
                        className={cn(
                          'rounded-2xl border border-border/70 bg-background p-4 transition-colors',
                          highlightAnswersSection && 'border-primary bg-primary/5',
                        )}
                      >
                        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-medium text-foreground">תשובות נוספות מהטופס</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {intakeSubmission.form_name || 'טופס רשימת המתנה'}
                              {intakeSubmission.published_version ? ` · גרסה ${intakeSubmission.published_version}` : ''}
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Badge variant="outline">{additionalAnswerCount} תשובות</Badge>
                            {alertAnswerCount > 0 ? <Badge variant="destructive">{alertAnswerCount} דגלים</Badge> : null}
                          </div>
                        </div>
                        <ReadOnlyFormAnswersPreview
                          schema={intakeSubmission.schema_snapshot}
                          visibilityRules={intakeSubmission.visibility_rules_snapshot}
                          answers={intakeSubmission.custom_answers}
                          alertFlags={intakeSubmission.alert_flags}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })()
            )}
          </CardContent>
        </Card> : null}

        {shown.details ? <Card className="xl:min-h-[70vh]">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">הצעות שיבוץ</CardTitle>
              <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-muted p-1">
                {SUGGESTION_MODE_OPTIONS.map((option) => (
                  <Button
                    key={option.value}
                    type="button"
                    size="sm"
                    variant={suggestionMode === option.value ? 'default' : 'ghost'}
                    className="h-8 rounded-full px-3 text-xs"
                    aria-pressed={suggestionMode === option.value}
                    onClick={() => setSuggestionMode(option.value)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {!selectedEntry ? (
              <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
                בחרו רשומה מהתור כדי לראות הצעות שיבוץ.
              </div>
            ) : selectedEntry.status === 'pending_form' ? (
              <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
                הצעות שיבוץ יהיו זמינות לאחר מילוי טופס רשימת ההמתנה.
              </div>
            ) : !['new', 'open'].includes(String(selectedEntry.status || '').toLowerCase()) ? (
              <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
                הצעות שיבוץ מוצגות רק לרשומות חדשות או פתוחות.
              </div>
            ) : loadingSuggestions ? (
              <div role="status" className="text-sm text-muted-foreground">מחפשים הצעות שיבוץ...</div>
            ) : suggestionsError ? (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{suggestionsError}</div>
            ) : suggestions.length === 0 ? (
              <div className="space-y-3 rounded-xl border border-dashed border-border p-6">
                <div className="text-sm text-muted-foreground">
                  {mapWaitingListSuggestionsBlockingReason(suggestionsMeta.blockingReason)}
                </div>
                {suggestionsMeta.fixTargets.length > 0 ? (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-foreground">מדריכים/ות שדורשים השלמת זמינות לשירות:</div>
                    {suggestionsMeta.fixTargets.map((target) => (
                      <div
                        key={`${target.instructor_id}-${target.service_id}`}
                        className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background p-3 md:flex-row md:items-center md:justify-between"
                      >
                        <div className="text-sm text-muted-foreground">
                          <span className="font-medium text-foreground">{target.instructor_name || 'מדריך/ה'}</span>
                          {' '}
                          {target.fix_type === 'missing_service_capability'
                            ? 'עדיין ללא יכולת שירות וזמינות עבור השירות הזה.'
                            : 'עדיין ללא חלונות זמינות לשירות הזה.'}
                        </div>
                        <Button type="button" variant="outline" className="gap-2" onClick={() => handleFixAvailabilityTarget(target)}>
                          <CalendarPlus2 className="h-4 w-4" />
                          {target.fix_type === 'missing_service_capability' ? 'הגדרת שירות וזמינות' : 'עדכון זמינות'}
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              suggestions.map((suggestion, index) => (
                <div key={`${suggestion.mode}-${suggestion.instructor_id}-${suggestion.day_of_week}-${suggestion.time_of_day}-${index}`} className="rounded-2xl border border-border/70 bg-background p-4">
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="font-medium text-foreground">{suggestion.instructor_name || 'ללא מדריך/ה'}</div>
                      <div className="text-sm text-muted-foreground">
                        {suggestion.day_label} · {suggestion.time_of_day} · {suggestion.duration_minutes} דק׳
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge variant={suggestion.mode === 'capacity' ? 'default' : 'secondary'}>
                        {suggestion.mode === 'capacity' ? 'מקום פנוי' : 'חלון פנוי'}
                      </Badge>
                      {suggestion.mode === 'capacity' ? (
                        <span className="text-xs text-muted-foreground">
                          {suggestion.current_students}/{suggestion.capacity} תלמידים
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mb-4 flex items-start gap-2 rounded-xl bg-muted/40 p-3 text-sm text-muted-foreground">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <span>{suggestion.match_reason}</span>
                  </div>

                  <Button type="button" className="w-full gap-2" onClick={() => handleOpenSuggestionInTemplateManager(suggestion)}>
                    <CalendarPlus2 className="h-4 w-4" />
                    פתיחה בניהול התבניות
                  </Button>
                </div>
              ))
            )}
          </CardContent>
        </Card> : null}
      </div>

      <Dialog open={inviteDialogOpen} onOpenChange={(open) => { if (!open) requestCloseInviteDialog(); }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>שליחת טופס הצטרפות לרשימת המתנה</DialogTitle>
            <DialogDescription>
              יוצרים או מקשרים מתעניין קיים, ושולחים קישור ציבורי קצר וברור למילוי הפרטים הראשוניים.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleInviteSubmit}>
            <div className="space-y-5 py-4">
              <div className="rounded-2xl border border-border/70 bg-gradient-to-br from-primary/5 via-background to-background p-4">
                <div className="mb-4 space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">פרטי שליחה בסיסיים</h3>
                  <p className="text-xs text-muted-foreground">מספיקים כמה פרטים כדי ליצור מתעניין ולהכין עבורו קישור מסודר.</p>
                </div>

                <div className="space-y-4">
                  <SelectField
                    id="waiting-list-intake-form"
                    label="טופס"
                    value={inviteFormValues.formId}
                    onChange={(value) => setInviteFormValues((prev) => ({ ...prev, formId: value }))}
                    options={waitingListFormOptions}
                    placeholder="בחרו טופס רשימת המתנה"
                    required
                    disabled={loadingWaitingListForms || inviteSubmitting || inviteMigrating}
                  />
                  {loadingWaitingListForms ? (
                    <p className="text-xs text-neutral-500">טוענים את הטפסים...</p>
                  ) : null}
                  {selectedInviteForm?.requires_publish_migration ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
                      <p>הטופס פורסם בגרסה ישנה. יש לעדכן את הפרסום לפני השליחה.</p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleMigrateInviteForm}
                        disabled={inviteSubmitting || inviteMigrating}
                      >
                        {inviteMigrating ? 'מעדכנים...' : 'עדכון הפרסום'}
                      </Button>
                    </div>
                  ) : null}

                  {foundStudentByIdNumber && (
                    <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
                      <span className="font-medium">הפרטים כבר קיימים במערכת: </span>
                      {[foundStudentByIdNumber.first_name, foundStudentByIdNumber.last_name].filter(Boolean).join(' ')}
                      {' — '}השדות מולאו אוטומטית, ואפשר לשנות אותם.
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <TextField
                      id="waiting-list-student-first-name"
                      name="studentFirstName"
                      label="שם פרטי של התלמיד/ה"
                      value={inviteFormValues.studentFirstName}
                      onChange={(event) => setInviteFormValues((prev) => ({ ...prev, studentFirstName: event.target.value }))}
                      required
                    />
                    <TextField
                      id="waiting-list-student-last-name"
                      name="studentLastName"
                      label="שם משפחה של התלמיד/ה"
                      value={inviteFormValues.studentLastName}
                      onChange={(event) => setInviteFormValues((prev) => ({ ...prev, studentLastName: event.target.value }))}
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <TextField
                      id="waiting-list-identity"
                      name="identityNumber"
                      label="מספר זהות"
                      value={inviteFormValues.identityNumber}
                      onChange={(event) => {
                        const id = event.target.value.replace(/\D/g, '');
                        const match = id ? clientProfiles.find((p) => p.identity_number === id) : null;
                        setFoundStudentByIdNumber(match || null);
                        if (match) {
                          setInviteFormValues((prev) => ({
                            ...prev,
                            identityNumber: id,
                            studentFirstName: match.first_name || '',
                            studentLastName: match.last_name || '',
                            phone: match.phone || '',
                            email: match.email || '',
                          }));
                        } else {
                          setInviteFormValues((prev) => ({ ...prev, identityNumber: id }));
                        }
                      }}
                      required
                    />
                    <SelectField
                      id="waiting-list-primary-service"
                      label="שירות ראשי"
                      value={inviteFormValues.serviceId}
                      onChange={(value) => setInviteFormValues((prev) => ({ ...prev, serviceId: value }))}
                      options={serviceOptions}
                      placeholder="בחרו שירות"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border/70 bg-background p-4">
                <div className="mb-4 space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">פרטי מסירה</h3>
                  <p className="text-xs text-muted-foreground">הקישור יכול להישלח בוואטסאפ או באימייל, בהתאם לפרטי הקשר הזמינים.</p>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <SelectField
                    id="waiting-list-delivery-method"
                    label="אופן שליחה"
                    value={inviteFormValues.deliveryMethod}
                    onChange={(value) => setInviteFormValues((prev) => ({ ...prev, deliveryMethod: value }))}
                    options={[
                      { value: 'whatsapp', label: 'וואטסאפ' },
                      { value: 'email', label: 'אימייל' },
                    ]}
                  />
                  <TextField
                    id="waiting-list-phone"
                    name="phone"
                    type="tel"
                    dir="ltr"
                    label="טלפון"
                    value={inviteFormValues.phone}
                    onChange={(event) => setInviteFormValues((prev) => ({ ...prev, phone: event.target.value }))}
                    required={inviteFormValues.deliveryMethod === 'whatsapp'}
                  />
                </div>

                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                  <TextField
                    id="waiting-list-email"
                    name="email"
                    type="email"
                    dir="ltr"
                    label="אימייל"
                    value={inviteFormValues.email}
                    onChange={(event) => setInviteFormValues((prev) => ({ ...prev, email: event.target.value }))}
                    required={inviteFormValues.deliveryMethod === 'email'}
                  />
                  <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 px-3 py-3">
                    <div>
                      <Label htmlFor="waiting-list-allow-services" className="block">בקשה לשירותים נוספים</Label>
                      <p className="text-xs text-neutral-500">אפשר יהיה לציין בטופס שירותים נוספים.</p>
                    </div>
                    <Switch
                      id="waiting-list-allow-services"
                      checked={inviteFormValues.allowAdditionalServices}
                      onCheckedChange={(checked) => setInviteFormValues((prev) => ({ ...prev, allowAdditionalServices: checked }))}
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border/70 bg-background p-4">
                <TextAreaField
                  id="waiting-list-internal-note"
                  name="internalNote"
                  label="הערה פנימית"
                  value={inviteFormValues.internalNote}
                  onChange={(event) => setInviteFormValues((prev) => ({ ...prev, internalNote: event.target.value }))}
                  rows={3}
                  placeholder="מידע פנימי לצוות: רגישות בשעות, פרטי פנייה קודמים, דגשים לשיחה ראשונה"
                />
              </div>

              {inviteError ? (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
                  {inviteError}
                </div>
              ) : null}

              {inviteResult ? (
                <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                  <div className="space-y-1">
                    <div className="font-semibold">הקישור נוצר בהצלחה</div>
                    <p className="text-emerald-800/90">
                      הקישור מוכן לשיתוף ויישאר זמין
                      {inviteResult?.expires_at ? ` עד ${formatInviteExpiry(inviteResult.expires_at)}` : ''}.
                    </p>
                  </div>
                  <a
                    href={inviteResult.invite_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 text-primary underline"
                  >
                    <ExternalLink className="h-4 w-4" />
                    פתיחת הקישור
                  </a>
                  {inviteWhatsappLink ? (
                    <a
                      href={inviteWhatsappLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-primary underline"
                    >
                      <MessageCircle className="h-4 w-4" />
                      שליחה בוואטסאפ
                    </a>
                  ) : null}
                  {inviteResult?.email ? (
                    <div className="flex items-center gap-2 text-neutral-700">
                      <Mail className="h-4 w-4" />
                      <span>{inviteResult.email}</span>
                    </div>
                  ) : null}
                  {inviteResult?.reused_existing_invite ? (
                    <p className="text-xs text-emerald-800/80">כבר היה קישור פעיל לבקשה הזאת, ולכן נעשה שימוש בקישור הקיים.</p>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex justify-end gap-2 pt-4">
              <Button
                type={inviteResult ? 'button' : 'submit'}
                onClick={inviteResult ? handlePrepareAdditionalInvite : undefined}
                disabled={inviteSubmitting || inviteMigrating || waitingListFormOptions.length === 0 || Boolean(selectedInviteForm?.requires_publish_migration)}
              >
                {inviteSubmitting ? 'שולחים...' : inviteResult ? 'שליחת טופס נוסף' : 'שליחת הטופס'}
              </Button>
              <Button type="button" variant="outline" onClick={requestCloseInviteDialog} disabled={inviteSubmitting || inviteMigrating}>
                {inviteResult ? 'סגירה' : 'ביטול'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) requestCloseEntryDialog(); }}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{formValues.id ? 'עריכת רשומה' : 'רשומה חדשה'}</DialogTitle>
            <DialogDescription>
              השירות המבוקש והזמנים שמתאימים.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit}>
            <div className="space-y-4 py-4">
              <ComboBoxField
                id="waiting-student"
                name="student"
                label="לקוח/ה / תלמיד/ה"
                value={formValues.studentSearch}
                onChange={handleStudentChange}
                options={studentOptions}
                placeholder="בחרו לקוח/ה מהרשימה"
                required
                error={studentError}
              />
              {canCreateStudent ? (
                <div className="flex justify-end">
                  <Button type="button" variant="ghost" size="sm" onClick={handleOpenAddStudentDialog}>
                    + תלמיד חדש
                  </Button>
                </div>
              ) : null}

              <SelectField
                id="waiting-service"
                label="שירות מבוקש"
                value={formValues.serviceId}
                onChange={handleServiceChange}
                options={serviceOptions}
                placeholder="בחרו שירות"
                required
                error={serviceError}
              />

              <div className="space-y-3">
                <span id="waiting-days-label" className="block text-sm font-medium">ימי זמינות</span>
                <div role="group" aria-labelledby="waiting-days-label" className="grid grid-cols-7 items-start gap-1 pb-2 sm:gap-2">
                  {DAYS_OF_WEEK.map((day) => {
                    const ranges = formValues.preferredTimesByDay?.[day.value] || [];
                    const isSelected = formValues.preferredDays.includes(day.value);
                    return (
                      <div key={day.value} className="flex min-w-0 flex-col items-center gap-2">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          aria-label={`יום ${day.label}`}
                          onClick={() => togglePreferredDay(day.value)}
                          className={cn(
                            'flex flex-col items-center justify-center w-full max-w-[4rem] h-[3rem] rounded-lg border-2 transition-colors',
                            isSelected
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-background hover:bg-muted border-muted-foreground/20'
                          )}
                        >
                          <span className="text-xs font-medium">{day.labelShort}</span>
                          <span className="text-[0.65rem] opacity-80">{day.label}</span>
                        </button>
                        {isSelected ? (
                          <button
                            type="button"
                            onClick={() => openTimeEditor(day.value)}
                            aria-label={`עריכת השעות ביום ${day.label}`}
                            className="inline-flex h-10 w-full items-center justify-center gap-1 rounded-md text-xs text-primary hover:bg-primary/10 sm:h-9"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">עריכה</span>
                          </button>
                        ) : null}
                        {ranges.length > 0 ? (
                          <span className="text-center text-[0.65rem] text-neutral-500">טווחים: {ranges.length}</span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-neutral-600">
                  {formValues.preferredDays.length === 0
                    ? 'לא נבחרו ימים.'
                    : `${formValues.preferredDays.length === 1 ? 'נבחר יום אחד' : `נבחרו ${formValues.preferredDays.length} ימים`}: ${formatPreferredDays(formValues.preferredDays)}`}
                </p>
                <p className="text-xs text-neutral-500">אפשר להוסיף כמה טווחים לכל יום (לדוגמה: 14:00-16:00, 17:00-18:00).</p>
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="waiting-regular">מקום קבוע</Label>
                  <Switch
                    id="waiting-regular"
                    checked={formValues.seeksRegularSlot}
                    onCheckedChange={(checked) => setFormValues((prev) => ({ ...prev, seeksRegularSlot: checked }))}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="waiting-one-off" className="block">הצעות למפגש מזדמן</Label>
                    <p className="text-xs text-neutral-500">כשמתפנה זמן ביומן בימים ובשעות שנבחרו. יום בלי שעות: כל שעה ביום הזה.</p>
                  </div>
                  <Switch
                    id="waiting-one-off"
                    checked={formValues.acceptsOneOff}
                    onCheckedChange={(checked) => setFormValues((prev) => ({ ...prev, acceptsOneOff: checked }))}
                  />
                </div>
                {formValues.acceptsOneOff && formValues.preferredDays.length === 0 ? (
                  <p className="text-xs text-amber-700">לא נבחרו ימים, ולכן לא יוצגו הצעות.</p>
                ) : null}
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2">
                <div>
                  <Label htmlFor="waiting-priority" className="block">דחוף</Label>
                  <p className="text-xs text-neutral-500">רשומה דחופה מופיעה בראש התור.</p>
                </div>
                <Switch
                  id="waiting-priority"
                  checked={formValues.priorityFlag}
                  onCheckedChange={(checked) => setFormValues((prev) => ({ ...prev, priorityFlag: checked }))}
                />
              </div>

              <SelectField
                id="waiting-status"
                label="סטטוס"
                value={formValues.status}
                onChange={(value) => setFormValues((prev) => ({ ...prev, status: value }))}
                options={STATUS_OPTIONS}
              />

              <TextAreaField
                id="waiting-notes"
                name="notes"
                label="הערות"
                value={formValues.notes}
                onChange={(event) => setFormValues((prev) => ({ ...prev, notes: event.target.value }))}
                placeholder="לדוגמה: רק בשעות הבוקר, 30 דקות"
                rows={3}
              />
            </div>

            {formConflict ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert" data-testid="waiting-list-conflict">
                הרשומה עודכנה בינתיים במקום אחר, ולכן השינוי עוד לא נשמר. מה שהוקלד כאן נשאר, ושאר השדות התעדכנו. אפשר לבדוק ולשמור שוב.
              </div>
            ) : null}
            {formError ? (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
                <ErrorMessageText error={formError} fallback="שמירת רשומת ההמתנה נכשלה." showDetails />
              </div>
            ) : null}

            <div className="flex justify-end gap-2 pt-4">
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'שומרים...' : 'שמירה'}
              </Button>
              <Button type="button" variant="outline" onClick={requestCloseEntryDialog} disabled={isSubmitting}>
                ביטול
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={timeEditorOpen}
        onOpenChange={(open) => {
          if (!open) {
            closeTimeEditor();
            return;
          }
          setTimeEditorOpen(true);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>עריכת זמינות</DialogTitle>
            <DialogDescription>
              {timeEditorDay !== null
                ? `הגדירו טווחי זמן ליום ${DAYS_OF_WEEK.find((day) => day.value === timeEditorDay)?.label || ''}`
                : 'בחרו יום כדי לערוך זמינות.'}
            </DialogDescription>
          </DialogHeader>

          {timeEditorDay !== null ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">טווחים זמינים</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => addPreferredTime(timeEditorDay)}>
                  הוספת טווח
                </Button>
              </div>
              {(formValues.preferredTimesByDay?.[timeEditorDay] || []).length === 0 ? (
                <p className="text-xs text-neutral-500">לא הוגדרו טווחים.</p>
              ) : (
                <div className="space-y-2">
                  {(formValues.preferredTimesByDay?.[timeEditorDay] || []).map((range, index) => (
                    <div key={`${timeEditorDay}-${index}`} className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-neutral-500">התחלה</span>
                      <input
                        type="time"
                        step="900"
                        aria-label="שעת התחלה"
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={range.start}
                        onChange={(event) => updatePreferredTime(timeEditorDay, index, 'start', event.target.value)}
                        onBlur={() => snapPreferredTimeToGrid(timeEditorDay, index, 'start')}
                      />
                      <span className="text-sm text-neutral-500">–</span>
                      <span className="text-xs text-neutral-500">סיום</span>
                      <input
                        type="time"
                        step="900"
                        aria-label="שעת סיום"
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={range.end}
                        onChange={(event) => updatePreferredTime(timeEditorDay, index, 'end', event.target.value)}
                        onBlur={() => snapPreferredTimeToGrid(timeEditorDay, index, 'end')}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removePreferredTime(timeEditorDay, index)}
                      >
                        הסרה
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-4">
            <Button type="button" onClick={closeTimeEditor}>
              שמירה
            </Button>
            <Button type="button" variant="outline" onClick={closeTimeEditor}>
              ללא שעות
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(entryToClose)}
        onOpenChange={(open) => { if (!open) setEntryToClose(null); }}
        onConfirm={() => {
          const entry = entryToClose;
          setEntryToClose(null);
          handleCloseEntry(entry);
        }}
        title="לסגור את הרשומה?"
        description="הרשומה תעבור לרשומות הסגורות ולא תוצע לשיבוץ."
        confirmLabel="סגירת הרשומה"
      />
      {entryDiscardDialog}
      {inviteDiscardDialog}

      {canCreateStudent && (
        <Dialog open={isAddStudentOpen} onOpenChange={handleAddStudentDialogOpenChange}>
          <DialogContent
            className="sm:max-w-2xl"
            onInteractOutside={(event) => {
              if (openSelectCountRef.current > 0 || isClosingSelectRef.current) {
                event.preventDefault();
              }
            }}
            footer={
              <AddStudentFormFooter
                isSubmitting={isCreatingStudent}
                disableSubmit={addSubmitDisabled}
                onCancel={() => setIsAddStudentOpen(false)}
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
              onSubmit={handleAddStudentSubmit}
              onCancel={() => setIsAddStudentOpen(false)}
              isSubmitting={isCreatingStudent}
              error={createError}
              onSubmitDisabledChange={setAddSubmitDisabled}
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
    </PageLayout>
  );
}
