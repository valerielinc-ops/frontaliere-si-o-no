/**
 * Waiting for a daily send limit (assistedApplicationSendLimits.js): the part the flow clock and the owner panel
 * read. Pure and without Node built-ins, because the panel (browser) imports it too.
 *
 * `flow.sendWait` = { cause, until, since, round }: the order is in `submitting`, nothing was dispatched yet, and
 * the sweep looks at it again at `until`. It is not a hold (`heldBy`): nobody has anything to do, no attempt is
 * used and no one is told.
 */

export const SEND_WAIT_CAUSES = Object.freeze({
  portal_daily_limit: 'limite giornaliero del portale',
  employer_daily_limit: 'limite giornaliero del datore',
  portal_pause: 'pausa fra due invii sullo stesso portale',
});

/** When the sweep must look again at a flow waiting for a limit, or null (no wait, or one of another round/state). */
export function sendWaitDueAt(flow) {
  const wait = flow?.sendWait;
  const until = Number(wait?.until);
  if (flow?.state !== 'submitting' || !wait || typeof wait !== 'object' || !Number.isFinite(until) || until <= 0) return null;
  return Number(wait.round) === (Number(flow.round) || 1) ? until : null;
}

function zurichParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/**
 * «In attesa: limite giornaliero del portale, riparte alle 14:35» (the clock of Zurich, whatever the viewer's zone;
 * «riparte domani alle…» when the restart falls on another calendar day than `nowMs`'s).
 */
export function sendWaitLabel(wait, { nowMs = Date.now(), timeZone = 'Europe/Zurich' } = {}) {
  const until = Number(wait?.until);
  const cause = SEND_WAIT_CAUSES[wait?.cause];
  if (!cause || !Number.isFinite(until) || until <= 0) return '';
  const at = zurichParts(until, timeZone);
  const today = zurichParts(nowMs, timeZone).day;
  if (at.day === today) return `In attesa: ${cause}, riparte alle ${at.time}`;
  const tomorrow = zurichParts(nowMs + 24 * 60 * 60 * 1000, timeZone).day;
  return at.day === tomorrow
    ? `In attesa: ${cause}, riparte domani alle ${at.time}`
    : `In attesa: ${cause}, riparte il ${at.day.split('-').reverse().join('.')} alle ${at.time}`;
}
