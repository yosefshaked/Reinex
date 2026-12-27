# Reinex — User-Facing Workflow Tree

Full navigation and interaction map from a user's perspective.
Verified against the live pre-production environment in May 2026; screens built since then may be missing. When a change adds or moves a page, action or dialog, update this tree in the same change.
Intended as the skeleton for the user guide page post-shadow deployment.

> **Layout note:** The app is RTL (Hebrew). The sidebar is on the **right** side of the screen.

---

## Public Pages

```
/  (Landing Page)
├── Header
│   └── [כניסה] → /login
├── Hero
│   ├── [התחילו עכשיו] → /login
│   └── [למידע נוסף] → scrolls to features section
├── Feature cards (marketing content)
├── CTA section → /login
└── Footer
    ├── תנאי שימוש (Terms of Service) → /legal/terms
    ├── מדיניות פרטיות (Privacy Policy) → /legal/privacy
    └── הצהרת נגישות (Accessibility Policy) → /legal/accessibility

/legal/:slug
└── Legal article page (terms / privacy / accessibility)

/submit  (Public Form)
└── Publicly shareable intake form (no login required)
```

---

## Auth Flow

```
/login
├── Email + password login
├── [שכחתי סיסמה] → forgot password flow
│   └── Email sent → reset link → set new password
├── Google SSO (if configured)
└── On success →
    ├── First-time user → /account-setup → org selection
    └── Returning user → /calendar (the home page)

/accept-invite
└── Accept org invitation → complete registration → /calendar

/complete-registration
└── Set name + password after invite

/verify
└── Email verification step (post-signup)
```

---

## Top Bar (always visible)

```
Top Bar
├── [לוגו הארגון] → /select-org
├── Accessibility button
├── [מדריך] → /guide, on the topics of the screen it was opened from (on a phone: "תפריט" → "מדריך למשתמש")
├── [הגדרות אישיות] → /account
├── [עדכונים] → what is new
└── [התנתקות] → signs out of this device → /login
```

---

## Sidebar Navigation (right side, expands on hover)

```
Sidebar
├── יומן (Calendar) → /calendar
├── תלמידים (Students) → /students-list
├── [office, admin] לקוחות חד-פעמיים (One-Time Customers) → /one-time-customers
├── [office, admin] רשימת המתנה (Waiting List) → /waiting-list
├── עובדים (Employees; an instructor sees their own card) → /employees
├── [admin] שירותים (Services) → /services
├── [office, admin] כספים (Financials) → /financials
├── [office, admin] טפסים (Forms) → /forms
├── [session reports on] דיווחים ממתינים (Pending reports) → /pending-reports
├── [admin, desktop only] ייבוא נתונים (Import) → /import-workspaces
└── הגדרות (Settings) → /Settings
```

On a phone the same items are at the bottom: "יומן", "תלמידים", and "תפריט" for the rest. "admin" includes the owner. A link asks "לצאת בלי לשמור?" when a form on the page has unsaved typing. The system-admin console is opened by its address, `/system-admin`.

---

## 1. Home: the calendar

There is no dashboard (owner decision 2026-12-20): after login, and after choosing an org or accepting an invitation, everyone lands on the calendar (section 2). The waiting-list matches are in the template manager ("הצג ממתינים (N)"); reminders will come as notifications later.

---

## 2. Calendar `/calendar`

```
Calendar
├── View switcher: Day | Week
├── Instructor column headers (a deactivated instructor keeps a column while they have lessons in view; the template manager does the same for weekly templates)
│   ├── [WhatsApp icon] → open WhatsApp conversation with instructor
│   └── [office] [person + number] → "הצעות למפגש מזדמן": who from the waiting list fits a free time or an open seat that day
│       ├── phone link, "לא ענה", "לא מתאים הפעם" (the last answer shows with who and when)
│       └── "קביעת שיעור" → the new-lesson dialog, filled in; "הוספה לשיעור" → joins the existing lesson
├── Lesson slot (click) → Lesson Instance Dialog
│   ├── Tab: סקירה (Overview)
│   │   ├── Mark lesson as complete
│   │   ├── Cancel lesson
│   │   └── Lesson summary info
│   ├── Tab: משתתפים (Participants)
│   │   ├── Per-student attendance toggle
│   │   ├── ⋯ → הסרה מהשיעור (office; a participant who was not marked, when there is another one)
│   │   ├── [session reports on] Report icon → write a report, or open the saved one (תיקון; office: נשמר בטעות → void with a reason)
│   │   └── [WhatsApp icon] per student → message student/guardian
│   ├── Footer: what is still missing (unmarked participants, session reports); a lesson is never "closed" and stays editable
│   └── Tab: ניהול (Management)
│       ├── Source template info
│       └── Audit trail
├── [+ הוסף שיעור] → Add Lesson Dialog
│   ├── Select instructor, service, time, students
│   └── Save → lesson appears on calendar
├── [יצירה ידנית] → Manual Generation Dialog
│   ├── Bulk-generate lessons from template for a date range
│   ├── Warning when the range starts in the past
│   └── Students inactive on a date are skipped (count shown in the result)
└── Workspace dock (bottom)
    └── Queued / in-progress lesson actions

Template Manager `/calendar/templates`
├── Weekly grid (days × instructor)
├── Template slot (click) → Edit Template Dialog
│   ├── Service, time, capacity, instructor
│   ├── Participants list (multi-student): a suspended student muted with the return date;
│   │   inactive students hidden behind "הצג N תלמידים לא פעילים"
│   ├── A change that touches lessons already generated (end, move, a student leaves or joins, also
│   │   from the waiting list) asks: keep the lessons, or change them too
│   └── Waiting list candidates toggle (capacity / clear-space)
├── [+ תבנית חדשה] → Add Template Dialog
├── [הסתרת/הצגת ממתינים] toggle (visible when candidates exist)
├── Display options panel (show/hide columns, density)
└── Drag palette (drag service chip onto grid to create template)
```

---

## 3. Students `/students-list`

```
Students List
├── Search bar (name, phone, ID)
├── Filter panel (status, service, instructor, etc.)
├── Sort controls
├── Pagination
├── [+ הוסף תלמיד] → Add Student Dialog
│   └── Name, contact, guardians, service assignment
├── [תחזוקת נתונים] (Data Maintenance menu) [admin only]
│   └── Export students to CSV, import updates or new students from CSV
└── Student row (click) → Student Detail Page `/students/:id`

Student Detail `/students/:id/:tab?`
├── Header status badge: פעיל / פעיל עד … / מושהה, חוזר ב-… / לא פעיל
├── ⋮ → השהיה → Suspend Dialog: from date (today by default), optional return date; scheduled
│   lessons in the range that were not documented are removed; the student stays in templates
├── ⋮ → עזיבה → Leave Dialog: the first day without lessons (today by default). Planned lessons from it go,
│   the regular place is free from it, and the waiting list entries close. Also on the card of a one-time client
├── ⋮ → החזרה לפעילות (or "ביטול ההפסקה המתוכננת" before the date): active from today; before the date it takes
│   a leaving back whole; a dialog then lists regular places that are gone, and lessons that overlap, are full
│   or are missing, with links to the calendar
├── Tab: סקירה (Overview)
│   ├── Personal info, contact, guardians
│   └── Quick-edit fields
├── Tab: לוח שנה (Schedule)
│   └── Student's lesson schedule (calendar view)
├── Tab: היסטוריה (History) [admin, owner]
│   └── Log of changes to the student's details
├── Tab: מסמכים (Documents)
│   └── Uploaded files per student
├── Tab: כספים (Financial) [admin, owner, office]
│   └── The client wallet (shared with the one-time customer page): the balance, "כולל ₪X משיעורים שלא סומנו" (opens the unmarked list, each with a link to the calendar), "רישום תשלום" and "התאמה ידנית", and the statement by month: a lesson line ⋯ "לא לחייב על השיעור" (absence or advance cancellation with a reason, and whether the instructor was already there) or "פתיחה ביומן"; a payment or adjustment line ⋯ "ביטול" (the line stays, marked cancelled). Below it, the HMO authorizations.
└── Tab: טפסים (Forms)
    └── Submitted intake forms for this student
```

---

## 4. Waiting List `/waiting-list`

```
Waiting List  (3-column workspace)
├── Left column — Placement Suggestions
│   ├── Capacity matches: student can join an existing group
│   └── Clear-space matches: a new slot must be opened
├── Middle column — Entry Detail
│   ├── Student info
│   ├── Requested service / time preferences
│   └── Action buttons (resolve, dismiss, contact)
├── Right column — Queue
│   └── All open waiting-list entries (sorted by wait time)
├── [+ רשומה חדשה] → New Entry Dialog
│   └── Select student, service, preferences, and what is asked for: "מקום קבוע", "הצעות למפגש מזדמן", or both
└── [שליחת טופס] → Send intake form to prospective student
```

---

## 5. One-Time Customers `/one-time-customers`

```
One-Time Customers
├── "הוספת לקוח/ה" → the new-client dialog (the same dialog opens from the calendar's add-lesson dialog and edits a customer): first name, last name, and a phone or an email (one of them is required, also by the API)
├── Card grid (one card per customer)
└── Customer card (click) → Customer Detail `/one-time-customers/:id`
    ├── Tab: סקירה (Overview)
    │   └── Contact info, notes
    ├── Tab: היסטוריה (History)
    │   └── Past sessions / interactions
    └── Tab: כספים (Financial)
        └── The client wallet, the same component as the student page's כספים tab
```

---

## 6. Employees `/employees`

```
Employees  (master-detail layout)
├── Left panel: instructor list with search
└── Right panel: selected instructor detail
    ├── Tab: פרטים (Details) — personal info, contact
    ├── Tab: לוח שנה (Schedule) — weekly availability
    ├── Tab: שירותים (Services) — assigned services
    ├── Tab: היסטוריה (History) — lesson history
    ├── Tab: כספים (Financial) — payroll / earnings
    ├── Tab: מסמכים (Documents) — uploaded files
    └── Tab: הגדרות (Settings) — permissions, role
```

---

## 7. Services `/services`

```
Services
├── Services table (name, type, price, status)
├── [+ הוסף שירות] → Add Service Dialog
└── Service row actions
    ├── Edit → Edit Service Dialog
    │   └── Name, duration, price, HMO eligibility, capacity
    ├── Activate / Deactivate (toggle `is_active`)
    └── Service detail → `/services/:id`
        └── Linked templates, billing rules
```

---

## 8. Financials `/financials`

```
Financials (no page title: the tabs, and beside them the page's month [הקודם] month [הבא] and [הגדרות חיוב])
├── Tab: שכר (Salary)  ← first tab
│   ├── Per-instructor payroll summary
│   ├── Month selector
│   └── Export payroll report
├── Tab: חיובי לקוחות (Client charges)
│   ├── Totals for the month: "יתרות לגבייה" (with "כולל ₪X מ-N שיעורים שלא סומנו", a button that filters to them), charged and paid in the month
│   ├── Search, and the filters all / with a balance due / with unmarked lessons
│   └── Client row (click) → the student's or one-time customer's כספים tab
└── Tab: גורמים מממנים (the HMO pipeline; the page's month is the service month)
    ├── Funds rail (side): each fund with lessons in the month, its lesson count, a four-step progress bar and its next action ("הבא: N מוכנות להגשה", "שולם חלקית · N נדחו, לא טופלו", "הוגש · ממתין לתשלום", "שולם במלואו ✓"); what needs the office first, then what waits for the fund, then done (greyed); "ללא שיעורים החודש: ..." below
    │   └── "פתוחים מחודשים קודמים" (bottom of the rail; loads on its own, with "נבדקו N מתוך M חודשים" and a placeholder per fund until its months are in): per fund the money missing, its open months and the oldest's age (red from 60 days) → click → popover of the fund's open months, oldest first (status · age · missing) → choosing one opens the fund in that month
    └── The chosen fund's month
        ├── Four steps: הכנה › הגשה › תשלום › סגור, the current one highlighted, each with what is left
        ├── "הצעד הבא": one sentence and one button (סימון N כהוגשו / הצגת השורות שנדחו / הצגת השיעורים; when the payment is next, the sentence only, and the header's [רישום תשלום] turns primary); [סגירת החודש עם הפרש] beside it when the month can close, [פתיחת החודש מחדש] when it is closed
        ├── Filters: דורש טיפול (the default when anything needs it) / הוגש / הכול, with counts; [קיבוץ: ... ▾] orders the one list by תלמיד / תאריך / יום בשבוע
        ├── [רישום תשלום] (header, always; primary when the payment is the next step) → payment dialog (amount, date, reference; preview of the month after it); [ייצוא לאקסל] → the ready and submitted lines, with the full identity number
        ├── [סגירת החודש עם הפרש] → submitted, received, gap and a required reason (only when no rejected line is open; until then "סגירת החודש עם הפרש: אחרי טיפול ב-N השורות שנדחו" beside the button, disabled)
        └── Line (one flat list, each row with its lesson date): date, student · service, identity number, instructor (wide screens only), authorization (#number · slot), amount, stage; a click on the identity number or the authorization number copies it (a check mark confirms), for typing the submission into the fund's website; under the lines, while filtered on דורש טיפול, where the submitted lines are
            ├── לא סומן → link to the lesson in the calendar
            ├── חריג → the reasons under the line · [פתיחת הכרטיס] → the student's page
            ├── הוגש · השתנה → what changed after the submission, with the day and who changed it (from history_log)
            ├── הוגש → ⋯ → נדחה ע"י הקופה… (optional reason; the client pays the copay or the full price) / ביטול סימון (סומן בטעות)
            ├── נדחה → when and by whom, the reason and what the client pays (· שינוי); [הוגש מחדש] when it can be submitted now, else why not; [סגירה ללא הגשה…] (optional note)
            └── נסגר ללא הגשה → the reason, when and by whom it was closed, and what the client pays (· שינוי)
```

---

## 9. Forms `/forms`

```
Forms
├── Forms table (name, status, submissions count)
├── [+ יצירת טופס חדש] → Create Form
│   └── Form builder → save → published URL
├── [בלוקים משותפים] → Shared Blocks `/forms/shared-blocks`
│   └── Reusable question blocks shared across forms
└── Form row (click) → Form Detail `/forms/:formId`
    ├── Edit form fields and logic
    ├── [תצוגה מקדימה] → Form Preview `/forms/:formId/preview`
    └── Submissions list (linked students / customers)
```

---

## 10. Settings `/Settings`

```
Settings  (card-based hub)
├── [סיור מודרך] — restart guided tour
└── Setting modules (11 cards):
    ├── פרופיל הארגון (Org Profile)
    ├── חברי צוות (Team Members) — invite / manage roles
    ├── שירותים (Services) — shortcut to /services
    ├── תבניות לוח שנה (Calendar Templates) — shortcut to /calendar/templates
    ├── טפסים (Forms) — shortcut to /forms
    ├── ספקי אחסון (Storage) — document storage config
    ├── הגדרות חיוב (Billing Settings) — billing rules
    ├── הגדרות שכר (Payroll Settings) — payroll rules
    ├── הגדרות HMO (HMO Settings)
    ├── הודעות (Notifications) — notification preferences
    └── מדיניות פרטיות ותנאים (Legal) — org-level legal docs
```

---

## User Guide `/guide`

```
Guide
├── Search in the person's own words ("תשלום כפול", "ילד חולה")
├── "ניהול" / "משרד" / "הדרכה" (an instructor sees only their own topics)
├── [topic] → /guide/:topicId: steps with the numbers of the screenshot, good-to-know, [למסך עצמו], next topic
└── [הדפסת המדריך] / [הדפסת הנושא]
```

---

## Account Page `/account`

```
Account
├── Personal profile (name, email, avatar)
├── Change password
├── MFA setup / management
└── Active sessions list
```

---

## System Admin Console `/system-admin/*`

> Accessible only to users flagged as system administrators.

```
System Admin
├── Overview
│   ├── Dashboard → /system-admin/dashboard
│   ├── System Health → /system-admin/system-health
├── Platform
│   ├── Global Settings → /system-admin/global-settings
│   ├── Feature Flags → /system-admin/feature-flags
│   ├── Release Migrations → /system-admin/release-migrations  [coming soon]
│   └── Encryption Keys → /system-admin/encryption-keys  [coming soon]
├── Customers
│   ├── Organizations → /system-admin/organizations
│   │   └── Org drawer — tabs: Overview (details, members, activity, import cleanup) | Features (turn the org's features on and off)
│   ├── Users → /system-admin/users
│   └── Impersonation Queue → /system-admin/impersonation-queue
├── Operations
│   ├── Onboarding Pipeline → /system-admin/onboarding-pipeline
│   ├── Email Log → /system-admin/email-log
│   ├── Error Events → /system-admin/error-events
│   ├── Org Purge → /system-admin/org-purge
│   └── Backups → /system-admin/backups
├── Content
│   ├── Announcements → /system-admin/announcements
│   ├── Knowledge Base → /system-admin/knowledge-base
│   └── Incidents → /system-admin/incidents
├── Insights
│   ├── Product Analytics → /system-admin/product-analytics
│   ├── Audit Log → /system-admin/audit-log
│   ├── Integration Health → /system-admin/integration-health
│   └── Data Quality → /system-admin/data-quality
└── Settings
    ├── Compliance → /system-admin/compliance
    ├── Future Ideas → /system-admin/future-ideas
    └── Billing → /system-admin/billing  [coming soon]
```

---

## Key End-to-End Flows

```
Prospect → Student
  Waiting List (new entry)
  → send intake form (/submit)
  → form submission captured
  → resolve waiting list entry
  → Add Student → Student Detail

Lesson Cycle (per session)
  Calendar → lesson slot
  → mark attendance (משתתפים tab)
  → mark complete (סקירה tab)
  → the client's charge follows live (no billing row is written)
  → an HMO lesson appears in its fund's month (Financials → גורמים מממנים) to be marked submitted

Monthly Payroll
  Financials → שכר tab
  → select month
  → review per-instructor earnings
  → export / approve payroll
```

---

*Last verified: May 2026 — pre-prod environment*
