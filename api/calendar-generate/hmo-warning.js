/* eslint-env node */
import { localDateKey, localTime } from '../_shared/local-time.js';

function normalizeString(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
}

// The lesson's local date and 'HH:MM:SS' start in the org's zone (datetime_start is a UTC instant).
function extractDatePart(dateTimeValue) {
  return localDateKey(dateTimeValue);
}

function extractTimePart(dateTimeValue) {
  const time = localTime(dateTimeValue);
  return time ? `${time}:00` : '';
}

/**
 * The generation warning for one participant of a candidate lesson, from the live engine's coverage
 * decision (decideAuthorizationCoverage). None when the lesson is covered or the student has no
 * authorization for the service; an overlap blocks (severity 'error'), anything else warns.
 */
export function buildCoverageWarningFromDecision(candidate, coverageDecision) {
  if (!coverageDecision || coverageDecision.status === 'covered') {
    return null;
  }

  const targetDate = normalizeString(candidate?.target_date) || extractDatePart(candidate?.datetime_start);
  const reason = normalizeString(coverageDecision.reason) || 'coverage_warning';
  if (reason === 'no_authorization_found') {
    return null;
  }

  let message = 'קיים סיכון שהחיוב האוטומטי לא יתבצע לפי כיסוי גורם מממן.';
  if (reason === 'no_active_authorization') {
    message = 'קיימת הרשאה לשירות אך היא אינה פעילה. החיוב יתבצע כחיוב רגיל.';
  } else if (reason === 'no_active_authorization_for_date') {
    message = 'קיימת הרשאה פעילה לשירות אך טווח התאריכים שלה אינו מכסה את המועד שנוצר.';
  } else if (reason === 'authorization_conflict') {
    message = 'נמצאו שתי הרשאות חופפות לאותו שיעור. החיוב ייחסם עד לסידור ההתנגשות.';
  } else if (reason === 'authorization_exhausted') {
    message = coverageDecision.authorization?.post_coverage_policy === 'manual_block'
      ? 'מכסת ההרשאה נוצלה במלואה והמסלול מוגדר לחסימה ידנית אחרי מיצוי הזכאות.'
      : 'מכסת ההרשאה נוצלה במלואה, והשיעור הבא יעבור אוטומטית למדיניות המשך.';
  }

  return {
    type: 'hmo_authorization_gap',
    severity: coverageDecision.status === 'blocked' ? 'error' : 'warning',
    reason,
    student_id: candidate.student_id,
    student_name: candidate.student_name || '',
    client_profile_id: candidate.client_profile_id || null,
    service_id: candidate.service_id,
    service_name: candidate.service_name || '',
    template_id: candidate.template_id || null,
    target_date: targetDate,
    time_of_day: normalizeString(candidate.time_of_day) || extractTimePart(candidate.datetime_start) || null,
    datetime_start: candidate.datetime_start,
    authorization_id: coverageDecision.authorization_id || null,
    message,
    retry_item: candidate.retry_item || null,
    repair_targets: [
      ...(candidate.student_id ? [{
        type: 'student_profile',
        label: 'student_finance',
        student_id: candidate.student_id,
        path: `/students/${candidate.student_id}/financial`,
      }] : []),
      ...(candidate.template_id ? [{
        type: 'template_edit',
        label: 'template_edit',
        template_id: candidate.template_id,
        path: `/calendar/templates?edit_template_id=${candidate.template_id}`,
      }] : []),
    ],
  };
}
