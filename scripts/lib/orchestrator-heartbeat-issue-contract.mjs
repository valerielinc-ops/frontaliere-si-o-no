/** Exact issue titles opened and resolved by orchestrator-heartbeat.mjs. */
export const MISSING_ISSUE_TITLE = 'Orchestrator heartbeat: scheduled run missing';
export const API_ISSUE_TITLE = 'Orchestrator heartbeat: Actions API unavailable';
export const JOB_ALERT_MISSING_ISSUE_TITLE = 'Job alert heartbeat: primary scheduled run missing';
export const JOB_ALERT_API_ISSUE_TITLE = 'Job alert heartbeat: Actions API unavailable';

export const ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES = Object.freeze([
  MISSING_ISSUE_TITLE,
  API_ISSUE_TITLE,
  JOB_ALERT_MISSING_ISSUE_TITLE,
  JOB_ALERT_API_ISSUE_TITLE,
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Exact issue family whose owner is the scheduled heartbeat monitor. */
export const ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE = new RegExp(
  `^(?:${ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES.map(escapeRegExp).join('|')})$`,
  'u',
);
