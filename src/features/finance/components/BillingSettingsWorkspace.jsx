import React from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.jsx';
import HmoSetupWorkspace from '@/features/finance/components/HmoSetupWorkspace.jsx';
import DatedSettingFields from '@/features/settings/components/DatedSettingFields.jsx';
import { toast } from '@/lib/toast.jsx';
import {
  BILLING_POLICY_KEY,
  HMO_NON_ATTENDANCE_LABELS,
  HMO_NON_ATTENDANCE_POLICY_KEY,
  INSTRUCTOR_EARNINGS_POLICY_KEY,
  describeOutcomePolicyVersion,
  readPolicyValue,
} from '@/features/finance/lib/billing-policies.js';

const BILLING_POLICY_FIELDS = [
  {
    key: 'attended',
    label: 'נכח',
    description: 'האם לחייב את התלמיד כשהוא הגיע לשיעור.',
  },
  {
    key: 'no_show',
    label: 'לא הגיע',
    description: 'האם לחייב את התלמיד כשהוא לא הגיע.',
  },
  {
    key: 'cancelled_student',
    label: 'בוטל על ידי תלמיד',
    description: 'האם לחייב את התלמיד כשביטל את השיעור.',
  },
  {
    key: 'cancelled_clinic',
    label: 'בוטל על ידי המכון',
    description: 'האם לחייב את התלמיד כשהמכון ביטל את השיעור.',
  },
];

const STATUS_LABELS = Object.fromEntries(BILLING_POLICY_FIELDS.map((field) => [field.key, field.label]));

const BILLING_PAST_DATE_WARNING = 'המדיניות תחול על שיעורים שכבר היו מהתאריך הזה: החיוב של התלמידים והשכר של המדריכים עליהם יחושבו לפיה.';

/**
 * The lesson billing policies (student charge, instructor pay, an HMO student who did not attend) and
 * the HMO setup. `policies` is useBillingPolicies(): three dated settings saved together from one
 * date, so a change applies to lessons from that date and never re-prices earlier ones. Settings and
 * Financials both render this workspace, so the policies have one save path. `onSaved` runs after a
 * save (Financials reloads its overview).
 */
export default function BillingSettingsWorkspace({
  policies,
  canMutateBillingPolicy,
  onSaved = null,
  onChanged = null,
}) {
  const {
    billingPolicy,
    setBillingPolicy,
    instructorPolicy,
    setInstructorPolicy,
    hmoNonAttendancePolicy,
    setHmoNonAttendancePolicy,
    versions,
    effectiveDate,
    setEffectiveDate,
    changedKeys,
    loading: loadingPolicy,
    loadFailed: policyLoadFailed,
    saving: savingPolicy,
  } = policies;
  const disabled = !canMutateBillingPolicy || savingPolicy || loadingPolicy;

  const parts = [
    {
      key: BILLING_POLICY_KEY,
      label: 'חיוב תלמיד',
      versions: versions[BILLING_POLICY_KEY],
      changed: changedKeys.includes(BILLING_POLICY_KEY),
      pastDateWarning: BILLING_PAST_DATE_WARNING,
      describeVersion: (version) => describeOutcomePolicyVersion(version, STATUS_LABELS, { yes: 'מחויב', none: 'לא מחויב באף מצב' }),
    },
    {
      key: INSTRUCTOR_EARNINGS_POLICY_KEY,
      label: 'שכר מדריך',
      versions: versions[INSTRUCTOR_EARNINGS_POLICY_KEY],
      changed: changedKeys.includes(INSTRUCTOR_EARNINGS_POLICY_KEY),
      pastDateWarning: BILLING_PAST_DATE_WARNING,
      describeVersion: (version) => describeOutcomePolicyVersion(version, STATUS_LABELS, { yes: 'משולם', none: 'לא משולם באף מצב' }),
    },
    {
      key: HMO_NON_ATTENDANCE_POLICY_KEY,
      label: 'גורם מממן כשאין נוכחות',
      versions: versions[HMO_NON_ATTENDANCE_POLICY_KEY],
      changed: changedKeys.includes(HMO_NON_ATTENDANCE_POLICY_KEY),
      pastDateWarning: BILLING_PAST_DATE_WARNING,
      describeVersion: (version) => HMO_NON_ATTENDANCE_LABELS[readPolicyValue(HMO_NON_ATTENDANCE_POLICY_KEY, version?.settings_value)],
    },
  ];

  const handleSave = async () => {
    try {
      const saved = await policies.save();
      if (saved === 0) {
        toast('אין שינוי במדיניות לשמירה.');
        return;
      }
      toast.success('מדיניות החיוב נשמרה.');
      onSaved?.();
    } catch (error) {
      console.error('Failed to save the billing policies', error);
      toast.apiError(error, { fallback: 'שמירת מדיניות החיוב נכשלה.' });
    }
  };

  const handleBillingPolicyToggle = (key, checked) => {
    setBillingPolicy?.((current) => ({ ...current, [key]: checked }));
    // Auto-fill instructor policy from billing by default; user can still override before save.
    setInstructorPolicy?.((current) => ({ ...current, [key]: checked }));
  };

  const handleInstructorPolicyToggle = (key, checked) => {
    setInstructorPolicy?.((current) => ({ ...current, [key]: checked }));
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-zinc-900">מדיניות חיוב שיעורים</h3>
            <p className="text-sm text-muted-foreground">
              בוחרים כאן באילו מצבים לחייב את התלמיד ובאילו מצבים לשלם למדריך.
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              שינוי בחיוב התלמיד יעדכן אוטומטית גם את שכר המדריך כברירת מחדל, וניתן לשנות ידנית לפני השמירה.
            </p>
          </div>
          {canMutateBillingPolicy ? (
            <Button onClick={() => void handleSave()} disabled={savingPolicy || loadingPolicy || policyLoadFailed || changedKeys.length === 0}>
              {savingPolicy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              שמור מדיניות
            </Button>
          ) : null}
        </div>

        <div className="mt-4 space-y-3">
          {BILLING_POLICY_FIELDS.map((field) => (
            <div key={field.key} className="flex items-start justify-between gap-4 rounded-xl border border-border bg-slate-50 p-4">
              <div>
                <div className="text-sm font-semibold text-zinc-900">{field.label}</div>
                <div className="mt-1 text-sm text-muted-foreground">{field.description}</div>
              </div>
              <div className="flex items-center gap-6">
                <div className="flex items-center gap-3">
                  <Label className="text-xs text-slate-600">חיוב תלמיד: {billingPolicy?.[field.key] ? 'מחויב' : 'לא מחויב'}</Label>
                  <Switch
                    checked={Boolean(billingPolicy?.[field.key])}
                    onCheckedChange={(checked) => handleBillingPolicyToggle(field.key, checked)}
                    disabled={disabled}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <Label className="text-xs text-slate-600">שכר מדריך: {instructorPolicy?.[field.key] ? 'משולם' : 'לא משולם'}</Label>
                  <Switch
                    checked={Boolean(instructorPolicy?.[field.key])}
                    onCheckedChange={(checked) => handleInstructorPolicyToggle(field.key, checked)}
                    disabled={disabled}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 rounded-xl border border-border bg-slate-50 p-4">
          <DatedSettingFields
            idPrefix="billing-policies"
            effectiveDate={effectiveDate}
            onEffectiveDateChange={setEffectiveDate}
            parts={parts}
            disabled={disabled}
          />
        </div>
      </section>

      <section className="rounded-xl border border-border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h3 className="text-lg font-semibold text-zinc-900">חיוב תלמיד במסלול גורם מממן כשאין נוכחות</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              קובע איך לחייב שיעור שלא התקיים או שהתלמיד לא הגיע, כאשר במדיניות למעלה הסטטוס עדיין מחויב ויש לתלמיד מסלול גורם מממן פעיל.
            </p>
          </div>
          <div className="w-full max-w-sm">
            <Label className="mb-2 block text-xs text-slate-600">לוגיקת חיוב</Label>
            <Select
              value={hmoNonAttendancePolicy}
              onValueChange={(value) => setHmoNonAttendancePolicy(value)}
              disabled={disabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="student_private_rate">{HMO_NON_ATTENDANCE_LABELS.student_private_rate}</SelectItem>
                <SelectItem value="copay_only">{HMO_NON_ATTENDANCE_LABELS.copay_only}</SelectItem>
              </SelectContent>
            </Select>
            <p className="mt-2 text-xs text-muted-foreground">
              חיוב פרטי: המחיר האישי של התלמיד, או מחיר השירות. השתתפות עצמית בלבד: התלמיד משלם רק את ההשתתפות העצמית. בשני המקרים לא נשלחת תביעה לקופה, והשיעור לא נספר במכסה.
            </p>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-white p-0 shadow-sm">
        <div className="p-5">
          <HmoSetupWorkspace onChanged={onChanged} />
        </div>
      </section>

    </div>
  );
}
