/**
 * Storage, consent and reminder timing constants shared by the producer,
 * cleanup job, reminder candidate query and saved-jobs digest. Keep this
 * module free of Firebase imports so helpers and tests can load it without
 * Admin SDK.
 */

export const APPLICATION_INTENT_CONSENT_VERSION = 'application-intent-v1';
export const APPLICATION_INTENTS_COLLECTION = 'application_intents';
export const APPLICATION_INTENT_REMINDER_DELIVERIES_COLLECTION = 'application_intent_reminder_deliveries';
export const APPLICATION_INTENT_RETENTION_DAYS = 90;
export const APPLICATION_INTENT_REMINDER_DELAY_MS = 48 * 60 * 60 * 1000;
export const APPLICATION_INTENT_REMINDER_WRITE_SKEW_MS = 60 * 1000;
