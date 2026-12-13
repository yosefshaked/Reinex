/* eslint-env node */
import { isPlainObject, readParticipantWorkflowMetadata } from './calendar-workflow-decisions.js';

/**
 * The participant's metadata with the workflow decisions patched in. The lesson closure that used
 * to read these decisions was removed in stage 7 S6 (decision 8).
 */
export function mergeParticipantWorkflowMetadata(existingMetadata, patch = {}) {
  const normalized = readParticipantWorkflowMetadata(existingMetadata);
  return {
    ...normalized.root,
    workflow: {
      student_billing: {
        ...normalized.student_billing,
        ...(isPlainObject(patch.student_billing) ? patch.student_billing : {}),
      },
      instructor_compensation: {
        ...normalized.instructor_compensation,
        ...(isPlainObject(patch.instructor_compensation) ? patch.instructor_compensation : {}),
      },
      hmo_claim: {
        ...normalized.hmo_claim,
        ...(isPlainObject(patch.hmo_claim) ? patch.hmo_claim : {}),
      },
    },
  };
}
