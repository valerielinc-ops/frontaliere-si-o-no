/**
 * The search for «Chi contattare in azienda», end to end, with its three outside effects injected: the model's
 * web search (`search`), the protected page reader (`readPage`) and the message writer (`writeMessage`).
 *
 * The model only proposes. A proposal survives when the page we open names the person, the company and the role
 * (pageNamesPerson); then at most three are kept, at most one of the human-resources side, none on the
 * opposition list. A search that finds no one, or breaks, leaves the order as it was: the candidate loses
 * nothing and is told nothing false. Nothing here logs a name, a role, a link or a message.
 */
import {
  contactRecord,
  foldText,
  isHrRole,
  pageNamesPerson,
  selectContacts,
  usableSourceUrl,
} from './applicationContactsCore.js';
import {
  claimContactsSearch,
  excludedKeysOf,
  failContactsSearch,
  finishContactsSearch,
} from './applicationContactsStore.js';

/** Proposals looked at and pages opened per search: the model may return more, the cost stays bounded. */
export const MAX_PROPOSALS = 8;
export const MAX_PAGES = 8;

/** The model's title for the page, when the page really holds it; otherwise the link's host stands in (contactRecord). */
function titleBackedBy(text, title) {
  const folded = foldText(title);
  return folded && ` ${foldText(text)} `.includes(` ${folded} `) ? String(title) : '';
}

/**
 * The proposals the page backs, in the order proposed.
 * @param {Array<{name:string, role:string, sourceUrl:string, sourceTitle?:string}>} proposals
 * @returns {Promise<{verified:Array<object>, rejected:Record<string, number>}>} the counts say why, never who
 */
export async function verifyProposals(proposals, { company, readPage }) {
  const verified = [];
  const rejected = {};
  const pages = new Map();
  const reject = (reason) => { rejected[reason] = (rejected[reason] || 0) + 1; };
  for (const proposal of (Array.isArray(proposals) ? proposals : []).slice(0, MAX_PROPOSALS)) {
    const sourceUrl = usableSourceUrl(proposal?.sourceUrl);
    if (!sourceUrl) { reject('source_unusable'); continue; }
    if (!pages.has(sourceUrl)) {
      if (pages.size >= MAX_PAGES) { reject('page_budget'); continue; }
      pages.set(sourceUrl, await readPage(sourceUrl).catch(() => null));
    }
    const text = pages.get(sourceUrl);
    if (!text) { reject('page_unreadable'); continue; }
    const check = pageNamesPerson({ text, name: proposal?.name, company, role: proposal?.role });
    if (!check.ok) { reject(check.reason); continue; }
    verified.push({ ...proposal, sourceUrl, sourceTitle: titleBackedBy(text, proposal?.sourceTitle) });
  }
  return { verified, rejected };
}

/**
 * Search, verify, choose and (unless `dryRun`) write the messages and save.
 * `dryRun` touches neither Firestore nor the message writer: it is what the coverage script runs.
 * @returns {Promise<{status:string, found:number, hr:number, rejected:Record<string, number>}>}
 */
export async function researchContacts({
  db = null, orderId = '', order, draft = null, mode = 'on', search, readPage, writeMessage = null,
  dryRun = false, nowMs = Date.now(),
}) {
  const company = String(order?.companyName || '').trim();
  if (!company) return { status: 'skipped', found: 0, hr: 0, rejected: {} };
  if (!dryRun) {
    const claim = await claimContactsSearch({ db, orderId, mode, nowMs });
    if (!claim.claimed) return { status: 'skipped', reason: claim.reason, found: 0, hr: 0, rejected: {} };
  }
  try {
    const proposals = await search({
      company,
      jobTitle: String(order?.jobTitle || '').slice(0, 200),
      location: String(order?.location || '').slice(0, 120),
      language: String(draft?.language || order?.locale || 'it'),
    });
    const { verified, rejected } = await verifyProposals(proposals, { company, readPage });
    const excluded = db ? await excludedKeysOf(db, verified.map((person) => person.name), company) : new Set();
    const chosen = selectContacts(verified, { company, excluded });
    const records = [];
    for (const person of chosen) {
      let message = '';
      if (!dryRun && writeMessage) message = await writeMessage({ person, order, draft }).catch(() => '');
      const record = contactRecord({ ...person, message }, { verifiedAt: nowMs });
      if (record) records.push(record);
    }
    if (!dryRun) await finishContactsSearch({ db, orderId, contacts: records, nowMs });
    return { status: records.length ? 'done' : 'none', found: records.length, hr: chosen.filter((person) => isHrRole(person.role)).length, rejected };
  } catch (error) {
    if (!dryRun) await failContactsSearch({ db, orderId, code: error?.code || error?.name || 'search_failed', nowMs }).catch(() => {});
    return { status: 'failed', found: 0, hr: 0, rejected: {} };
  }
}
