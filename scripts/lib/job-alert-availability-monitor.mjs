import { FieldPath } from 'firebase-admin/firestore';
import {
  createGithubIssue,
  findOpenGithubIssuesByTitlePrefix,
  resolveGithubIssueByNumber,
} from './github-issue-creator.mjs';

export const JOB_ALERT_AVAILABILITY_COLLECTION = 'job_alert_availability_daily';
const TITLE = '[Monitor] Job alert: pochi iscritti con annunci nuovi';
const WORKFLOW = 'send-job-alerts';

export function evaluateJobAlertAvailability(row, previous) {
  const values = previous.map((entry) => entry?.complete ? entry.subscribersWithNewJobs : null);
  const median = values.length === 7 && values.every(Number.isSafeInteger)
    ? values.sort((a, b) => a - b)[3]
    : null;
  const count = row.subscribersWithNewJobs;
  const status = !row.complete ? 'incomplete'
    : count === 0 || (median !== null && count * 5 < median) ? 'alarm'
    : median === null ? 'baseline-pending'
    : 'normal';
  return { median, status };
}

export async function syncJobAlertAvailabilityIssue(row, {
  findOpen = findOpenGithubIssuesByTitlePrefix,
  open = createGithubIssue,
  close = resolveGithubIssueByNumber,
} = {}) {
  if (row.status !== 'alarm' && row.status !== 'normal') return { action: 'none' };

  const issues = findOpen(TITLE);
  if (!issues) throw new Error('Job-alert availability issue lookup failed');
  const existing = issues.filter((issue) => issue.title === TITLE);
  if (row.status === 'normal') {
    for (const issue of existing) {
      const result = await close(issue.number, { expectedTitle: TITLE, workflow: WORKFLOW });
      if (!result?.persisted) throw new Error('Job-alert availability issue close was not confirmed');
    }
    return { action: existing.length ? 'closed' : 'none' };
  }

  // One open issue per incident. Reuse it even if GitHub accepted the previous
  // request but the run stopped before saving its result to Firestore.
  if (existing.length) return { action: 'already-open', issueNumber: existing[0].number };
  const result = await open({
    title: TITLE,
    exactTitle: true,
    occurredAt: row.measuredAt,
    description: [
      `Giro del **${row.day}** alle 05:00 UTC.`,
      `- Iscritti valutati: ${row.subscribersEvaluated}`,
      `- Iscritti con almeno un annuncio nuovo: ${row.subscribersWithNewJobs}`,
      `- Invii accettati nel giro: ${row.emailsAccepted}`,
      `- Mediana dei sette giorni precedenti: ${row.median ?? 'non disponibile'}`,
      'Misura per destinatario sugli annunci selezionati dal sender con il suo criterio di freschezza.',
    ].join('\n'),
    priority: 2,
    labels: ['automation', 'bug'],
    workflow: WORKFLOW,
  });
  if (!result?.persisted) throw new Error('Job-alert availability alarm was not confirmed');
  return { action: 'reported', issueNumber: result.number };
}

export async function recordJobAlertAvailability(db, row, { syncIssue = syncJobAlertAvailabilityIssue } = {}) {
  const collection = db.collection(JOB_ALERT_AVAILABILITY_COLLECTION);
  const ref = collection.doc(row.day);
  // The workflow serializes send runs. The first completed primary sample is
  // immutable, even when a rerun sees recipients already served that day.
  const snapshot = await ref.get();
  let stored = snapshot.data();
  if (!stored) {
    const midnight = Date.parse(`${row.day}T00:00:00Z`);
    const first = new Date(midnight - 7 * 86400000).toISOString().slice(0, 10);
    const history = await collection.orderBy(FieldPath.documentId()).startAt(first).endBefore(row.day).get();
    const decision = evaluateJobAlertAvailability(row, history.docs.map((doc) => doc.data()));
    stored = { ...row, ...decision };
    try {
      await ref.create(stored);
    } catch (error) {
      if (error?.code !== 6) throw error; // ALREADY_EXISTS
      stored = (await ref.get()).data();
    }
  }

  if (stored.issueOutcome) return stored;
  const issueOutcome = await syncIssue(stored);
  await ref.update({ issueOutcome });
  return { ...stored, issueOutcome };
}
