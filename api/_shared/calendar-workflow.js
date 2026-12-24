/* eslint-env node */
import { isPlainObject, readParticipantWorkflowMetadata } from './calendar-workflow-decisions.js';

/**
 * The participant's metadata with the instructor-pay choice patched in. It is the only workflow
 * decision stored: billing and the HMO claim are computed live (stage 7), and migration 0020
 * removed their old keys.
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
