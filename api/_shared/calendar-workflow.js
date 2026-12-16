/* eslint-env node */
import { isPlainObject, readParticipantWorkflowMetadata } from './calendar-workflow-decisions.js';

/**
 * The participant's metadata with the instructor-pay choice patched in. It is the only workflow
 * decision kept: billing and the HMO claim are computed live since stage 7 S6, so the old
 * `student_billing` and `hmo_claim` keys are dropped on the next save.
 */
export function mergeParticipantWorkflowMetadata(existingMetadata, patch = {}) {
  const normalized = readParticipantWorkflowMetadata(existingMetadata);
  return {
    ...normalized.root,
    workflow: {
      instructor_compensation: {
        ...normalized.instructor_compensation,
        ...(isPlainObject(patch.instructor_compensation) ? patch.instructor_compensation : {}),
      },
    },
  };
}
