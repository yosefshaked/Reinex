import { formatCurrency } from './currency.js';

const ACTION_LABELS_HE = {
  'money.payment_recorded': 'נרשם תשלום או זיכוי',
  'money.manual_charge_recorded': 'נרשם חיוב ידני',
  'money.transaction_cancelled': 'תנועת כסף בוטלה',
  'money.hmo_lines_submitted': 'שיעורים סומנו כהוגשו לקופה',
  'money.hmo_submission_voided': 'סימון הגשה לקופה בוטל',
  'money.hmo_line_rejected': 'נרשמה דחייה של קופה',
  'money.hmo_rejection_charge_changed': 'שונה החיוב של שיעור שנדחה',
  'money.hmo_line_resubmitted': 'שיעור הוגש לקופה מחדש',
  'money.hmo_rejection_closed': 'דחייה של קופה נסגרה',
  'money.hmo_month_closed': 'חודש של קופה נסגר עם פער',
  'money.hmo_month_reopened': 'חודש של קופה נפתח מחדש',
  'money.hmo_payment_recorded': 'נרשם תשלום מקופה',
  'money.rate_saved': 'נשמר תעריף שכר',
  'money.rate_cancelled': 'תעריף שכר עתידי בוטל',
  'money.pay_correction_added': 'נוסף תיקון שכר',
  'money.pay_correction_changed': 'תיקון שכר עודכן',
  'money.pay_correction_removed': 'תיקון שכר הוסר',
  'money.office_hours_saved': 'נשמרו שעות עבודה',
  'money.office_hours_removed': 'שעות עבודה הוסרו',
  'calendar.instance.created': 'נוצר שיעור',
  'calendar.instance.updated': 'שיעור עודכן',
  'calendar.lesson_instance.created': 'נוצר שיעור',
  'calendar.instance_created': 'נוצר שיעור ביומן',
  'calendar.instance_updated': 'שיעור עודכן ביומן',
  'calendar.instance_cancelled': 'שיעור בוטל ביומן',
  'calendar.lesson_participant.added': 'נוסף משתתף לשיעור',
  'calendar.lesson_participant.removed': 'משתתף הוסר מהשיעור',
  'calendar.lesson_participant.attendance_updated': 'נוכחות עודכנה',
  'calendar.lesson_participant.attended_by_instance_completion': 'סומנה הגעה עם סיום השיעור',
  'calendar.lesson_participant.cancelled_by_instance': 'ההשתתפות בוטלה עם השיעור',
  'calendar.lesson_participant.reminder_updated': 'תזכורת לשיעור עודכנה',
  'calendar.lesson_participant.restored_to_scheduled': 'סימון הנוכחות בוטל',
  'calendar.lesson_participant.status_transition_applied': 'סטטוס ההשתתפות השתנה',
  'client_profile.created': 'נוצר לקוח',
  'client_profile.updated': 'פרטי לקוח עודכנו',
  'client_profile.left': 'נרשמה עזיבה של לקוח',
  'client_profile.returned': 'לקוח חזר לפעילות',
  'client_profile.required_form_field_update': 'פרטי לקוח עודכנו מטופס',
  'client_profile.guardian_linked_from_waiting_list_intake': 'שויך אפוטרופוס מטופס קליטה',
  'client_profile.waiting_list_intake_profile_updated': 'פרטי לקוח עודכנו מטופס קליטה',
  'form.template_created': 'נוצר טופס',
  'form.template_updated': 'טופס עודכן',
  'form.template_published': 'טופס פורסם',
  'form.template_deactivated': 'טופס הושבת',
  'form.template_publish_structure_migrated': 'מבנה הטופס הועבר לגרסה החדשה',
  'form_template.published': 'טופס פורסם',
  'form_template.reactivated': 'טופס הופעל מחדש',
  'form_block.created': 'נוצר חלק משותף לטפסים',
  'form_block.updated': 'חלק משותף לטפסים עודכן',
  'form_block.deactivated': 'חלק משותף לטפסים הושבת',
  'form_submission.initiated': 'טופס נשלח למילוי',
  'form_submission.resent': 'טופס נשלח שוב',
  'form_submission.completed': 'טופס הוגש',
  'form_submission.required_form.prepared': 'טופס חובה הוכן לשליחה',
  'form_submission.required_form.submitted': 'טופס חובה הוגש',
  'form_submission.waiting_list_intake.prepared': 'טופס קליטה הוכן לשליחה',
  'form_submission.waiting_list_intake.completed': 'טופס קליטה הוגש',
  'required_form.invite_sent': 'נשלח טופס חובה',
  'waiting_list_intake.invite_sent': 'נשלח טופס קליטה',
  'client_profile.waiting_list_prospect.created': 'נוצר מתעניין לרשימת ההמתנה',
  'client_profile.waiting_list_prospect.updated': 'פרטי מתעניין ברשימת ההמתנה עודכנו',
  'client_profile.reused_for_one_time_customer': 'לקוח קיים נבחר כלקוח חד־פעמי',
  'instructor.service_capabilities.updated': 'השירותים של העובד עודכנו',
  'invitation.accepted': 'הזמנה התקבלה',
  'invitation.declined': 'הזמנה נדחתה',
  'invitation.expired': 'תוקף ההזמנה פג',
  'invitation.resent': 'הזמנה נשלחה שוב',
  'invitation.send_failed': 'שליחת הזמנה נכשלה',
  'session_report.created': 'נשמר דיווח מפגש',
  'session_report.updated': 'דיווח מפגש עודכן',
  'session_report.voided': 'דיווח מפגש בוטל',
  'session_report.reviewed': 'דיווח מפגש אושר',
  'student.pseudonymized': 'פרטי תלמיד נאטמו',
  'student.reactivated_from_waiting_list_match': 'תלמיד הוחזר לפעילות מרשימת ההמתנה',
  'waiting_list.entry.created': 'נוספה רשומה לרשימת ההמתנה',
  'waiting_list.entry.created_from_intake': 'נוספה רשומה לרשימת ההמתנה מטופס קליטה',
  'waiting_list.entry.matched': 'רשומה ברשימת ההמתנה שובצה',
  'waiting_list.entry.updated_from_intake': 'רשומה ברשימת ההמתנה עודכנה מטופס קליטה',

  // Calendar
  'template.created': 'נוצרה תבנית חדשה',
  'template.updated': 'עודכנה תבנית קיימת',
  'template.deactivated': 'תבנית הושבתה',
  'template.reactivated': 'תבנית הופעלה מחדש',
  'template.override_created': 'נוצרה החרגת תבנית',
  'template.override_deleted': 'החרגת תבנית בוטלה',
  'calendar.generation_dry_run': 'בוצעה בדיקת יצירת מופעים',
  'calendar.generation_applied': 'נוצרו מופעים ביומן',
  'student.lessons_bulk_cancelled': 'בוטלו שיעורים לתלמיד',

  // Who opened a record
  'access.student.viewed': 'צפייה בפרטי תלמיד',
  'access.client_profile.viewed': 'צפייה בפרטי לקוח',
  'access.document.viewed': 'צפייה במסמך',
  'access.document.downloaded': 'הורדת מסמך',
  'access.students.exported': 'ייצוא רשימת התלמידים',
  'access.student.viewed.refused': 'נדחה ניסיון לצפות בפרטי תלמיד',
  'access.client_profile.viewed.refused': 'נדחה ניסיון לצפות בפרטי לקוח',
  'access.document.viewed.refused': 'נדחה ניסיון לצפות במסמך',
  'access.document.downloaded.refused': 'נדחה ניסיון להוריד מסמך',
  'access.students.exported.refused': 'נדחה ניסיון לייצא את רשימת התלמידים',

  // Students
  'student.created': 'נוצר תלמיד חדש',
  'student.updated': 'פרטי תלמיד עודכנו',
  'student.deleted': 'תלמיד נמחק',
  'student.lesson_attendance_restored': 'שוחזרה נוכחות תלמיד',
  'student.lesson_attendance_changed': 'עודכן סטטוס נוכחות תלמיד',
  'students.bulk_update': 'בוצע עדכון מרובה לתלמידים',
  'status.changed': 'שינוי סטטוס תלמיד',

  // Instructors
  'instructor.created': 'נוצר מדריך חדש',
  'instructor.updated': 'פרטי מדריך עודכנו',
  'instructor.deleted': 'מדריך נמחק',

  // Membership / Invitations
  'member.invited': 'נשלחה הזמנה לחבר צוות',
  'member.linked_to_employee': 'חבר ארגון שויך לעובד קיים',
  'member.removed': 'חבר צוות הוסר מהארגון',
  'member.role_changed': 'תפקיד חבר צוות שונה',
  'invitation.revoked': 'הזמנה בוטלה',

  // Storage
  'storage.configured': 'אחסון הארגון הוגדר',
  'storage.updated': 'הגדרות האחסון עודכנו',
  'storage.disconnected': 'האחסון נותק',
  'storage.reconnected': 'האחסון חובר מחדש',
  'storage.grace_period_started': 'החל מצב חסד לאחסון',
  'storage.files_deleted': 'נמחקו קבצים עקב סיום תקופת חסד',
  'storage.bulk_download': 'בוצעה הורדה מרוכזת של קבצים',
  'storage.migrated_to_byos': 'האחסון הוסב ל-BYOS',

  // Files / Documents
  'file.uploaded': 'הועלה קובץ חדש',
  'file.deleted': 'קובץ נמחק',
  'files.bulk_downloaded': 'בוצעה הורדה מרוכזת של קבצים',
  'document.updated': 'פרטי מסמך עודכנו',

  // Sessions
  'session.created': 'נוצר דיווח חדש',
  'session.resolved': 'דיווח טופל',
  'session.deleted': 'דיווח נמחק',

  // Backup
  'backup.created': 'נוצר גיבוי חדש',
  'backup.restored': 'בוצע שחזור מגיבוי',

  // Settings / Permissions
  'settings.updated': 'הגדרות הארגון עודכנו',
  'logo.updated': 'לוגו הארגון עודכן',
  'permission.enabled': 'הרשאה הופעלה',
  'permission.disabled': 'הרשאה הושבתה',
  'permission.updated': 'הגדרת הרשאה עודכנה',

  // Legacy uppercase variants
  STUDENT_CREATED: 'נוצר תלמיד חדש',
  STUDENT_UPDATED: 'פרטי תלמיד עודכנו',
  STUDENT_DELETED: 'תלמיד נמחק',
  STATUS_CHANGED: 'שינוי סטטוס תלמיד',
  GUARDIAN_CREATED: 'נוסף אפוטרופוס',
  GUARDIAN_UPDATED: 'פרטי אפוטרופוס עודכנו',
  GUARDIAN_DELETED: 'אפוטרופוס נמחק',
  DOCUMENT_UPLOADED: 'הועלה מסמך',
  DOCUMENT_DELETED: 'מסמך נמחק',
  LESSON_ASSIGNED: 'שיעור שובץ',
  LESSON_CANCELLED: 'שיעור בוטל',
  ENROLLMENT_CREATED: 'נוצרה הרשמה',
  ENROLLMENT_DELETED: 'הרשמה בוטלה',
  TEMPLATE_CREATED: 'נוצרה תבנית חדשה',
  TEMPLATE_UPDATED: 'עודכנה תבנית קיימת',

  // Forms
  'form_template.created': 'נוצר טופס חדש',
  'form_template.updated': 'טופס עודכן',
  'form_template.deleted': 'טופס הושבת',
};

const CATEGORY_LABELS_HE = {
  calendar: 'לוח שנה',
  storage: 'אחסון',
  backup: 'גיבוי',
  settings: 'הגדרות',
  students: 'תלמידים',
  files: 'מסמכים',
  sessions: 'מפגשים',
  session: 'מפגשים',
  membership: 'חברות בארגון',
  permissions: 'הרשאות',
  instructors: 'מדריכים',
  forms: 'טפסים',
  finance: 'כספים',
  account: 'חשבון אישי',
  local_data_portability: 'ייצוא וייבוא מקומי',
  system_admin: 'ניהול מערכת',
};

const DETAIL_LABELS_HE = {
  effective_date: 'מתאריך',
  rate_before: 'תעריף קודם',
  rate_after: 'תעריף חדש',
  pay_basis: 'סוג התעריף',
  attendance_date: 'יום',
  other_minutes: 'דקות עבודה',
  correction_type: 'סוג התיקון',
  month: 'חודש',
  line_count: 'מספר השיעורים',
  gap_amount: 'פער',
  client_charge: 'תשלום הלקוח',
  transaction_id: 'מזהה התנועה',
  student_id: 'תלמיד',
  student_name: 'שם תלמיד',
  guardian_id: 'מזהה אפוטרופוס',
  guardian: 'אפוטרופוס',
  instructor_employee_id: 'מדריך',
  service_id: 'שירות',
  form_template_id: 'טופס',
  new_version: 'גרסה חדשה',
  template_version: 'גרסת טופס',
  valid_from: 'מתאריך',
  valid_until: 'עד תאריך',
  duration_minutes: 'משך',
  day_of_week: 'יום בשבוע',
  time_of_day: 'שעה',
  grace_period_days: 'ימי חסד',
  grace_ends_at: 'סיום תקופת חסד',
  storage_mode: 'מצב אחסון',
  role: 'תפקיד',
  status: 'סטטוס',
  participant_status: 'סטטוס השתתפות',
  lesson_status: 'סטטוס שיעור',
  previous: 'לפני',
  next: 'אחרי',
  requested: 'התבקש',
  success: 'הצליח',
  action: 'פעולה',
  error: 'שגיאה',
  mode: 'מצב',
  default_notification_method: 'שיטת התראה ברירת מחדל',
  notification_method: 'שיטת התראה',
  updated_fields: 'שדות שעודכנו',
  changed_fields: 'שדות שעודכנו',
  removed_fields: 'שדות שערכם לא נשמר',
  first_name: 'שם פרטי',
  last_name: 'שם משפחה',
  identity_number: 'מספר זהות',
  phone: 'טלפון',
  email: 'אימייל',
  notes: 'הערות',
  metadata: 'פרטים נוספים',
  service_ids: 'שירותים',
  previous_service_ids: 'שירותים קודמים',
  reason: 'סיבה',
  amount: 'סכום',
  decision: 'החלטה',
  guardian_change: 'שינוי אפוטרופוס',
  relationship: 'מערכת יחסים',
  reject_reason: 'סיבת דחייה',
  cancelled_count: 'כמות שבוטלה',
  instance_count: 'כמות מופעים',
  from_date: 'מתאריך',
  billing_amount_reversed: 'סכום שהוחזר לתלמיד',
  billing_amount_added: 'סכום שחויב לתלמיד',
  instructor_earning_removed: 'סכום שהוסר משכר מדריך',
  instructor_earning_added: 'סכום שהתווסף לשכר מדריך',
  instructor_attendance_worked_minutes: 'דקות המפגשים של המדריך באותו יום',
  hmo_task_resolved: 'משימת תביעה טופלה',
  previous_status: 'סטטוס קודם',
  next_status: 'סטטוס חדש',
  impacts: 'השפעות',
  projected: 'חיזוי',
  requested_instructor_compensation_decision: 'החלטת פיצוי למדריך',
  action_label_he: 'כותרת פעולה',
  message: 'פירוט',
  type: 'סוג השפעה',
  amount_before: 'סכום קודם',
  amount_after: 'סכום חדש',
  billing_amount_before: 'חיוב תלמיד קודם',
  billing_amount_after: 'חיוב תלמיד חדש',
  hmo_task_id_to_resolve: 'משימת תביעה לטיפול',
  instructor_compensation_decision: 'החלטת פיצוי למדריך',
  settled_claim_batch_ids: 'אצוות תביעה שסגרו את השיעור',
};

/** Agorot in the entry; shown in shekels. */
const MONEY_KEY = /(^|_)amount(_|$)|^rate_(before|after)$|^instructor_earning_/;

const VALUE_LABELS_BY_KEY = {
  pay_basis: {
    lesson_hourly: 'לשעת הדרכה', lesson_flat: 'למפגש', attendance_hourly: 'לשעת עבודה', monthly_salary: 'לחודש', leave_day: 'ליום חופשה',
  },
  correction_type: { bonus: 'בונוס', deduction: 'ניכוי', adjustment: 'התאמה', correction: 'תיקון' },
  client_charge: { copay: 'השתתפות עצמית', full: 'מחיר מלא' },
  relationship: {
    father: 'אב',
    mother: 'אם',
    guardian: 'אפוטרופוס',
    grandparent: 'סב/סבתא',
    other: 'אחר',
  },
  default_notification_method: {
    whatsapp: 'וואטסאפ',
    email: 'אימייל',
    sms: 'SMS',
    phone: 'טלפון',
    none: 'ללא',
  },
  notification_method: {
    whatsapp: 'וואטסאפ',
    email: 'אימייל',
    sms: 'SMS',
    phone: 'טלפון',
    none: 'ללא',
  },
  action: {
    unchanged: 'ללא שינוי',
    updated: 'עודכן',
    linked: 'שויך',
    cleared: 'הוסר',
    update_failed: 'כשל בעדכון',
    insert_failed: 'כשל בשיוך',
    delete_failed: 'כשל בהסרה',
    created: 'נוצר',
    deleted: 'נמחק',
    resolved: 'טופל',
  },
  mode: {
    assign_existing: 'שיוך לתלמיד קיים',
    create_and_assign: 'יצירה ושיוך לתלמיד',
    reject_loose_report: 'דחיית דיווח',
  },
  status: {
    scheduled: 'מתוכנן',
    completed: 'הושלם',
    cancelled: 'בוטל',
    cancelled_student: 'בוטל על ידי תלמיד',
    cancelled_clinic: 'בוטל על ידי קליניקה',
    no_show: 'לא הגיע',
    active: 'פעיל',
    inactive: 'לא פעיל',
    pending: 'ממתין',
    revoked: 'בוטל',
  },
  requested_instructor_compensation_decision: {
    compensated: 'לפצות את המדריך',
    not_compensated: 'לא לפצות את המדריך',
  },
  instructor_compensation_decision: {
    compensated: 'לפצות את המדריך',
    not_compensated: 'לא לפצות את המדריך',
  },
  type: {
    participant_status: 'שינוי סטטוס תלמיד',
    lesson_status: 'שינוי סטטוס שיעור',
    billing_reversal: 'החזר חיוב תלמיד',
    billing_charge: 'חיוב תלמיד',
    billing_update: 'עדכון חיוב תלמיד',
    instructor_earning_reversal: 'הסרת שכר מדריך',
    instructor_earning_add: 'הוספת שכר מדריך',
    instructor_earning_update: 'עדכון שכר מדריך',
    instructor_attendance_update: 'עדכון שעות המפגשים של המדריך',
    hmo_task_resolve: 'סגירת משימת גורם מממן',
    hmo_split_detail: 'חלוקת התשלום עם הגורם המממן',
    post_coverage_charge: 'חיוב לאחר ניצול הזכאות',
    billing_blocked: 'החיוב נעצר',
    submitted_to_fund: 'השיעור כבר הוגש לקופה',
    instructor_compensation_decision: 'החלטת פיצוי למדריך',
  },
  role: {
    owner: 'בעלים',
    admin: 'מנהל',
    office: 'משרד',
    member: 'חבר צוות',
    system_admin: 'מנהל מערכת',
  },
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeActionToken(actionType) {
  return String(actionType || '').trim();
}

function humanizeToken(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return '';
  return normalized
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDateLikeString(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';

  // yyyy-mm-dd
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsedDate = new Date(`${trimmed}T00:00:00`);
    if (!Number.isNaN(parsedDate.getTime())) {
      return parsedDate.toLocaleDateString('he-IL');
    }
  }

  // ISO-ish datetime
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString('he-IL');
    }
  }

  return '';
}

function shortId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length <= 18) return raw;
  return `${raw.slice(0, 8)}...${raw.slice(-6)}`;
}

function tryParseStructuredString(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  // Convert pseudo-json fragments like: next::{...},previous::{...}
  const pseudoJson = trimmed.replace(/([A-Za-z_][\w]*)::/g, '"$1":');
  if (pseudoJson !== trimmed) {
    const wrapped = pseudoJson.trim().startsWith('{') ? pseudoJson : `{${pseudoJson}}`;
    try {
      return JSON.parse(wrapped);
    } catch {
      return null;
    }
  }

  return null;
}

function translateEnumValue(rawValue, key) {
  const normalizedKey = String(key || '').trim().toLowerCase();
  const normalizedValue = String(rawValue || '').trim().toLowerCase();
  if (!normalizedValue) return '';

  const byKey = VALUE_LABELS_BY_KEY[normalizedKey];
  if (byKey && byKey[normalizedValue]) {
    return byKey[normalizedValue];
  }

  return '';
}

function formatValueInternal(value, key, depth, seen, resolvers) {
  if (value === null || typeof value === 'undefined') {
    return '—';
  }

  if (typeof value === 'boolean') {
    return value ? 'כן' : 'לא';
  }

  if (typeof value === 'number') {
    return MONEY_KEY.test(String(key || '')) ? formatCurrency(value) : String(value);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '—';

    const translatedEnum = translateEnumValue(trimmed, key);
    if (translatedEnum) return translatedEnum;

    const parsedFromString = tryParseStructuredString(trimmed);
    if (parsedFromString && depth < 3) {
      return formatValueInternal(parsedFromString, key, depth + 1, seen, resolvers);
    }

    const dateLike = formatDateLikeString(trimmed);
    if (dateLike) return dateLike;

    if ((String(key || '').endsWith('_id') || String(key || '').toLowerCase() === 'id') && UUID_PATTERN.test(trimmed)) {
      const resolver = resolvers?.[String(key || '')];
      if (resolver) {
        const resolved = resolver(trimmed);
        if (resolved) return resolved;
      }
      return shortId(trimmed);
    }

    return trimmed;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return '—';

    if (['updated_fields', 'changed_fields', 'removed_fields'].includes(String(key || ''))) {
      return value.map((item) => getAuditDetailLabel(item)).join(', ');
    }

    if (value.every((item) => item === null || ['string', 'number', 'boolean'].includes(typeof item))) {
      return value.map((item) => formatValueInternal(item, key, depth + 1, seen, resolvers)).join(', ');
    }

    if (depth >= 2) {
      return `${value.length} פריטים`;
    }

    return value
      .map((item, idx) => `${idx + 1}) ${formatValueInternal(item, key, depth + 1, seen, resolvers)}`)
      .join(' ; ');
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '...';
    }
    seen.add(value);

    const entries = Object.entries(value).filter(([childKey, childValue]) => {
      if (childValue === null || typeof childValue === 'undefined') return false;
      // Skip _id UUID fields only if there is no resolver that can give a human-readable name
      if ((childKey.endsWith('_id') || childKey === 'id') && typeof childValue === 'string' && UUID_PATTERN.test(childValue.trim())) {
        const resolver = resolvers?.[childKey];
        if (resolver && resolver(childValue.trim())) return true;
        return false;
      }
      return true;
    });
    if (entries.length === 0) {
      return '—';
    }

    if (depth >= 2) {
      return entries
        .slice(0, 4)
        .map(([childKey, childValue]) => `${getAuditDetailLabel(childKey)}: ${formatValueInternal(childValue, childKey, depth + 1, seen, resolvers)}`)
        .join(' | ');
    }

    return entries
      .map(([childKey, childValue]) => `${getAuditDetailLabel(childKey)}: ${formatValueInternal(childValue, childKey, depth + 1, seen, resolvers)}`)
      .join(' | ');
  }

  return String(value);
}

export function getAuditActionLabel(actionType) {
  const raw = normalizeActionToken(actionType);
  if (!raw) return 'פעולה';

  const lower = raw.toLowerCase();
  const underscoreToDot = lower.replace(/_/g, '.');

  return (
    ACTION_LABELS_HE[raw] ||
    ACTION_LABELS_HE[raw.toUpperCase()] ||
    ACTION_LABELS_HE[lower] ||
    ACTION_LABELS_HE[underscoreToDot] ||
    humanizeToken(raw)
  );
}

export function getAuditCategoryLabel(category) {
  const raw = String(category || '').trim().toLowerCase();
  return CATEGORY_LABELS_HE[raw] || humanizeToken(raw) || '';
}

export function getAuditDetailLabel(key) {
  const raw = String(key || '').trim();
  if (!raw) return '';
  return DETAIL_LABELS_HE[raw] || humanizeToken(raw);
}

export function getAuditActionVariant(actionType) {
  const normalized = normalizeActionToken(actionType).toLowerCase().replace(/_/g, '.');
  if (!normalized) return 'outline';

  if (/(delete|cancel|revoke|disconnect|disable|remove)/.test(normalized)) {
    return 'destructive';
  }

  if (/(create|invite|upload|configure|reactivate|enable)/.test(normalized)) {
    return 'secondary';
  }

  return 'default';
}

export function formatAuditDetailValue(value, key = '', resolvers = {}) {
  return formatValueInternal(value, key, 0, new WeakSet(), resolvers);
}
