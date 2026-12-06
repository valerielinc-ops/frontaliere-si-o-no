import { cloudSchedulerSchedule } from './cloudSchedulerWorkflowContract.js';

/**
 * Nominal crawler slots, in UTC, shared by Functions, the admin panel and the heartbeat.
 * One wave a day at 21:00 (owner decision 2026-12-05; it was 09:00 and 21:00).
 */
export const ORCHESTRATOR_SLOTS_UTC = Object.freeze(['21:00']);
/** Cloud Scheduler expression derived from ORCHESTRATOR_SLOTS_UTC. */
export const ORCHESTRATOR_CLOUD_SCHEDULE = cloudSchedulerSchedule(ORCHESTRATOR_SLOTS_UTC);
