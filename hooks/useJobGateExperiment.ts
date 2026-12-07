/**
 * jobgate — Remote Config loader + React hook for the job-detail auth gate.
 *
 * The browser never reads Remote Config directly: `getConfigValue` serves the
 * allowlisted keys from `getPublicConfig` (functions/src/publicConfigKeys.js)
 * with REMOTE_CONFIG_DEFAULTS as fallback (services/firebase.ts), and those
 * defaults keep the experiment OFF. The assignment is resolved once per page
 * session and shared by the hook and the subscriber write, so the same arm tags
 * the telemetry and the Firestore document.
 *
 * Fail-safe paths, all ending in "not enrolled, popup-on control":
 *   - JOBGATE_V7_EXPERIMENT_ENABLED missing/`false` (kill switch);
 *   - Remote Config slower than LOAD_TIMEOUT_MS or throwing;
 *   - no stable visitor id (storage blocked) and no forced arm;
 *   - crawlers/bots (the caller passes `bypass`).
 *
 * A gate rendered before the assignment settles starts as the popup-on control
 * and switches to its arm when Remote Config answers. That switch must not
 * move the page: every arm keeps the gate at the promoted tinted treatment's height (jobGateSkin.ts), so the ad
 * slot below it stays put. A settled assignment is served synchronously, so a
 * gate rendered after it never starts as pending.
 */

import { useEffect, useState } from 'react';
import { Analytics } from '@/services/analytics';
import { getAssistedApplicationDistinctId } from '@/services/assistedApplicationExperiment';
import { getConfigValue } from '@/services/firebase';
import { isCrawlerVisitorAgent } from '@/functions/src/lib/returnVisit.js';
import { isLikelyBot } from '@/services/botPatterns';
import {
  JOBGATE_EXPERIMENT_ID,
  JOBGATE_NOT_ENROLLED,
  JOBGATE_PENDING,
  JOBGATE_RC_KEYS,
  resolveJobGateAssignment,
  setActiveJobGateAssignment,
  type JobGateAssignment,
} from '@/services/jobGateExperiment';

/** Past this the page keeps the promoted tinted default for the session (no late flip). */
export const JOBGATE_LOAD_TIMEOUT_MS = 3000;

/**
 * Remembers which arm already produced `experiment_assigned` for this browser.
 * Versioned with the round so the prior v6 exposure does not swallow the new
 * v7 control exposure.
 */
export const JOBGATE_ASSIGNED_STORAGE_KEY = 'frontaliere_jobgate_v7_assigned';

/** Keep automated page loads out of every auth-gate surface. */
export function shouldBypassJobGateExperiment(): boolean {
 if (typeof navigator === 'undefined') return true;
 return isCrawlerVisitorAgent(navigator.userAgent || '') || isLikelyBot();
}

let assignmentPromise: Promise<JobGateAssignment> | null = null;
/** The settled assignment, readable synchronously so a gate rendered after it never starts as pending. */
let settledAssignment: JobGateAssignment | null = null;
const assignedThisSession = new Set<string>();

async function readAssignment(): Promise<JobGateAssignment> {
  const [enabled, arms, force] = await Promise.all([
    getConfigValue(JOBGATE_RC_KEYS.enabled),
    getConfigValue(JOBGATE_RC_KEYS.arms),
    getConfigValue(JOBGATE_RC_KEYS.force),
  ]);
  return resolveJobGateAssignment({
    enabled,
    arms,
    force,
    // The same non-PII browser id the assisted-application split uses; the
    // experiment id salts the hash, so the two splits are independent.
    visitorId: getAssistedApplicationDistinctId(),
  });
}

/** Resolve (once per page session) and publish the assignment. Never rejects. */
export function loadJobGateAssignment(): Promise<JobGateAssignment> {
  if (assignmentPromise) return assignmentPromise;
  assignmentPromise = new Promise<JobGateAssignment>((resolve) => {
    const timer = setTimeout(() => resolve(JOBGATE_NOT_ENROLLED), JOBGATE_LOAD_TIMEOUT_MS);
    readAssignment()
      .then(resolve, () => resolve(JOBGATE_NOT_ENROLLED))
      .finally(() => clearTimeout(timer));
  }).then((assignment) => {
    settledAssignment = assignment;
    setActiveJobGateAssignment(assignment);
    return assignment;
  });
  return assignmentPromise;
}

/**
 * The assignment the hook already started loading, or "not enrolled" when it
 * never did (crawler/bot bypass). The subscriber write awaits this instead of
 * starting its own load, so a bypassed visitor — shown the promoted tinted
 * gate and sending untagged events — can never get a `jobgate-v7:*` document.
 */
export function currentJobGateAssignment(): Promise<JobGateAssignment> {
  return assignmentPromise ?? Promise.resolve(JOBGATE_NOT_ENROLLED);
}

/** Test seam: forget the memoized assignment and the session exposure set. */
export function resetJobGateAssignmentForTests(): void {
  assignmentPromise = null;
  settledAssignment = null;
  assignedThisSession.clear();
  setActiveJobGateAssignment(null);
}

/**
 * Emit `experiment_assigned` once per visitor (per arm) the first time an
 * enrolled visitor is shown the gate. Storage failures degrade to once per
 * page session instead of once per visit.
 */
export function recordJobGateExposure(assignment: JobGateAssignment): void {
  if (!assignment.enrolled) return;
  if (assignedThisSession.has(assignment.arm)) return;
  assignedThisSession.add(assignment.arm);
  try {
    if (window.localStorage.getItem(JOBGATE_ASSIGNED_STORAGE_KEY) === assignment.arm) return;
    window.localStorage.setItem(JOBGATE_ASSIGNED_STORAGE_KEY, assignment.arm);
  } catch {
    // Private mode / blocked storage: the session set above still dedupes.
  }
  Analytics.trackExperimentEvent('experiment_assigned', {
    experiment_id: JOBGATE_EXPERIMENT_ID,
    variant: assignment.arm,
  });
}

/**
 * The visitor's jobgate assignment. Starts at `JOBGATE_PENDING` (renders as
 * the popup-on control, not enrolled) and settles once; `bypass` keeps crawlers
 * and bots out.
 */
export function useJobGateExperiment(bypass = false): JobGateAssignment {
  const [assignment, setAssignment] = useState<JobGateAssignment>(() => settledAssignment ?? JOBGATE_PENDING);

  useEffect(() => {
    if (bypass) {
      setAssignment(JOBGATE_NOT_ENROLLED);
      return undefined;
    }
    let cancelled = false;
    void loadJobGateAssignment().then((resolved) => {
      if (!cancelled) setAssignment(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [bypass]);

  if (bypass) return JOBGATE_NOT_ENROLLED;
  // Already settled (e.g. by an earlier mount or before this render): use it
  // synchronously, so the gate's first paint is already the final arm.
  return settledAssignment ?? assignment;
}
