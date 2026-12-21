import { cloudSchedulerSchedule } from './cloudSchedulerWorkflowContract.js';
import { dispatchCloudSchedulerWorkflow } from './cloudSchedulerWorkflowDispatch.js';

export const APPLICATION_READINESS_WORKFLOW = 'assisted-application-question-recovery.yml';
export const APPLICATION_READINESS_SLOT_UTC = '07:23';
export const APPLICATION_READINESS_CLOUD_SCHEDULE = cloudSchedulerSchedule([APPLICATION_READINESS_SLOT_UTC]);

export function dispatchApplicationReadinessWorkflow(options = {}) {
  return dispatchCloudSchedulerWorkflow({
    ...options,
    workflow: APPLICATION_READINESS_WORKFLOW,
    slotsUtc: [APPLICATION_READINESS_SLOT_UTC],
    invalidSlotReason: 'not_application_readiness_slot',
    errorPrefix: 'application_readiness',
  });
}
