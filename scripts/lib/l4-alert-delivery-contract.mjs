/**
 * Shared contract constants for the job-alert sender and the read-only L4
 * outcome exporter. Keeping the window in one module prevents the producer's
 * refresh decision from drifting away from the exporter's validator.
 */
export const L4_DELIVERY_CONTRACT_VERSION = 2;
export const L4_DELIVERY_CONSENT_WINDOW_MS = 20 * 60_000;

// Operational marker without recipient identifiers. It lives outside the
// collections erased when users delete their delivery data.
export const L4_DELIVERY_WATERMARK_PATH = 'system_metrics/job_alert_l4_contract';

/** @deprecated Legacy v1 fixture cutoff. The runtime uses the Firestore watermark. */
export const L4_DELIVERY_CONTRACT_EFFECTIVE_AT = '2026-11-26T12:54:57.000Z';
