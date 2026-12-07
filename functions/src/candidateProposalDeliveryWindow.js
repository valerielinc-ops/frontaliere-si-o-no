import { verifiedJobDeadline } from './verifiedJobDeadline.js';

export const CANDIDATE_PROPOSAL_TIME_ZONE = 'Europe/Zurich';
export const CANDIDATE_PROPOSAL_SCHEDULE = '0 8,16 * * *';

const REGULAR_HOUR = 16;
const calendar = new Intl.DateTimeFormat('en-GB', {
  timeZone: CANDIDATE_PROPOSAL_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

/**
 * Use the scheduler's nominal timestamp for the window and the delivery date
 * for the per-recipient ledger. Expired jobs and previous-day retries cannot send.
 * Call only after the matcher has verified the listing and its compatibility.
 */
export function candidateProposalDeliveryWindow(job, scheduledAt, nowMs = Date.now()) {
  const readCalendar = (time) => {
    const { year, month, day, hour } = Object.fromEntries(calendar.formatToParts(time)
      .map(({ type, value }) => [type, value]));
    return { dayKey: [year, month, day].join('-'), hour: Number(hour) };
  };
  const run = readCalendar(scheduledAt);
  const now = readCalendar(nowMs);
  const deadline = verifiedJobDeadline(job);
  if (run.dayKey !== now.dayKey || scheduledAt > nowMs || (deadline !== null && deadline <= nowMs)) {
    return { dayKey: now.dayKey, shouldSend: false };
  }
  const nextRegularWindow = scheduledAt + (REGULAR_HOUR - run.hour) * 3_600_000;
  const urgent = deadline !== null && deadline <= nextRegularWindow;
  return { dayKey: now.dayKey, shouldSend: run.hour === REGULAR_HOUR || urgent };
}
