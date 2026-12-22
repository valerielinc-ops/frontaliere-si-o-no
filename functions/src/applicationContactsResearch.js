import { contactsFromOfficialPage, officialLinks, officialUrl } from './applicationContactsOfficial.js';
import { contactsFromPosting, postingOpposesContact } from './applicationContactsPosting.js';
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
  companyCore,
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

function recentPublication(date, nowMs) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
  const published = new Date(date);
  if (!Number.isFinite(+published) || published.toISOString().slice(0, 10) !== date) return false;
  const cutoff = new Date(nowMs);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 18);
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, lastDay));
  return date >= cutoff.toISOString().slice(0, 10) && +published <= nowMs;
}

function declaresEmployerSite(page, company) {
  const core = companyCore(company);
  if (!page?.pageDomain || !core) return false;
  const siteName = page.siteNames?.some((name) => companyCore(name) === core);
  const brand = core.replaceAll(' ', '');
  const domainBrand = page.pageDomain.split('.')[0].replaceAll('-', '');
  const footerOwner = page.ownerFooters?.some((name) => companyCore(name) === core);
  const titleOwner = String(page.title || '').split(/\s+[–—-]\s+|[:|]/)
    .some((part) => companyCore(part) === core);
  return Boolean(((siteName || footerOwner || titleOwner) && brand === domainBrand) || (siteName && footerOwner));
}

function employerTeamHeading(heading, company) {
  const core = companyCore(company);
  return Boolean(core && String(heading || '').split(/\s+[–—-]\s+|[:|]/).some((part, index, parts) =>
    companyCore(part) === core && parts.some((label, other) => other !== index
      && /^(?:(?:il nostro|our|notre|unser) )?(?:team|equipe|direction|direzione|management|geschaftsleitung|leitung|contatti|contacts|kontakt)$/.test(foldText(label)))));
}

/**
 * The proposals the page backs, in the order proposed.
 * @param {Array<{name:string, role:string, sourceUrl:string, sourceTitle?:string}>} proposals
 * @returns {Promise<{verified:Array<object>, rejected:Record<string, number>}>} the counts say why, never who
 */
export async function verifyProposals(proposals, { company, readPage, employerDomain = '', nowMs = Date.now() }) {
  const verified = [];
  const rejected = {};
  const pages = new Map();
  const failures = new Set();
  const reject = (reason) => { rejected[reason] = (rejected[reason] || 0) + 1; };
  for (const proposal of (Array.isArray(proposals) ? proposals : []).slice(0, MAX_PROPOSALS)) {
    const sourceUrl = usableSourceUrl(proposal?.sourceUrl);
    if (!sourceUrl) { reject('source_unusable'); continue; }
    if (!pages.has(sourceUrl)) {
      if (pages.size >= MAX_PAGES) { reject('page_budget'); continue; }
      pages.set(sourceUrl, await readPage(sourceUrl).catch((error) => {
        if (contactFailure(error) === 'timeout') failures.add('timeout');
        return null;
      }));
    }
    const page = pages.get(sourceUrl);
    const text = typeof page === 'string' ? page : page?.text;
    if (!text) { reject('page_unreadable'); continue; }
    if (postingOpposesContact(text)) { reject('contact_opposed'); continue; }
    const finalUrl = usableSourceUrl(page?.finalUrl || sourceUrl);
    if (!finalUrl) { reject('source_unusable'); continue; }
    const host = new URL(finalUrl).hostname.replace(/\.$/, '');
    const employerSource = Boolean(employerDomain && (host === employerDomain || host.endsWith(`.${employerDomain}`)))
      || declaresEmployerSite(page, company);
    const person = { name: proposal?.name, company, role: proposal?.role };
    const check = pageNamesPerson({ text, ...person, employerSource });
    const inEmployerSection = !employerSource && page?.sections?.some(({ heading, text: sectionText }) =>
      employerTeamHeading(heading, company)
      && pageNamesPerson({ text: sectionText, ...person, scopedAttribution: true }).ok);
    if (!check.ok && !inEmployerSection) { reject(check.reason); continue; }
    if (!employerSource && !recentPublication(page?.publishedOn, nowMs)) {
      reject('source_date_unverified');
      continue;
    }
    verified.push({ ...proposal, sourceUrl: finalUrl, sourceTitle: titleBackedBy(text, proposal?.sourceTitle) });
  }
  return { verified, rejected, failures };
}

// Prefer operational failures, then the strongest evidence about a usable source.
const FINAL_PRECEDENCE = ['timeout', 'broker_unavailable', 'technical_error', 'name_rejected',
  'no_names_in_candidate_block', 'source_unreadable', 'unknown', 'no_source_proposed'];

export function contactFailure(error) {
  const code = error?.code || error?.message;
  if (['codex_agent_timeout', 'ETIMEDOUT', 'link_page_timeout'].includes(code) || error?.name === 'TimeoutError') return 'timeout';
  if (['codex_broker_unavailable', 'ENOENT', 'ECONNREFUSED'].includes(code)) return 'broker_unavailable';
  return 'technical_error';
}

/**
 * Search, verify, choose and (unless `dryRun`) write the messages and save.
 * `dryRun` touches neither Firestore nor the message writer: it is what the coverage script runs.
 * @returns {Promise<{status:string, found:number, hr:number, rejected:Record<string, number>}>}
 */
export async function researchContacts({
  db = null, orderId = '', order, orderRef = null, draft = null, mode = 'on', search, readPage, writeMessage = null,
  dryRun = false, readOfficialPage = null, employerDomain = '', nowMs = Date.now(),
}) {
  const company = String(order?.companyName || '').trim();
  if (!company) return { status: 'skipped', found: 0, hr: 0, rejected: {} };
  let attempt;
  if (!dryRun) {
    const claim = await claimContactsSearch({ db, orderId, mode, orderRef, nowMs });
    if (!claim.claimed) return { status: 'skipped', reason: claim.reason, found: 0, hr: 0, rejected: {} };
    attempt = claim.attempt;
  }
  const outcomes = [];
  const observe = (source, status, reason) => outcomes.push({ source, status, ...(reason ? { reason } : {}) });
  const summarize = () => ({
    outcomes,
    finalOutcome: outcomes.find(({ status }) => status === 'found')
      || FINAL_PRECEDENCE.map((code) => outcomes.find(({ status }) => status === code)).find(Boolean)
      || { status: 'unknown' },
  });
  const rejected = {};
  try {
    let chosen = [];
    const officialPages = new Map();
    const links = new Set();
    let employerStopped = false;
    const urls = new Set([order.jobUrl, draft?.job?.publishedPostingUrl, draft?.job?.postingUrl,
      order.applyUrl, draft?.job?.applyUrl, draft?.channel?.applyUrl].map(usableSourceUrl).filter(Boolean));
    for (const requestedUrl of urls) {
      if (employerStopped && officialUrl(requestedUrl, employerDomain)) continue;
      const page = await readPage(requestedUrl).catch((error) => {
        if ([429, 503].includes(error?.status) && officialUrl(requestedUrl, employerDomain)) employerStopped = true;
        if (contactFailure(error) === 'timeout') observe('posting', 'timeout');
        return null;
      });
      if (officialUrl(page?.finalUrl, employerDomain)) {
        for (const link of officialLinks(page, employerDomain, order.jobTitle)) links.add(link);
      }
      const before = outcomes.length;
      if (!page?.text) observe('posting', 'source_unreadable');
      const people = contactsFromPosting(page, { order, requestedUrl, nowMs, isRecent: recentPublication,
        observe: (status, reason) => observe('posting', status, reason) });
      const excluded = db && !dryRun ? await excludedKeysOf(db, people.map((person) => person.name), company) : new Set();
      chosen = selectContacts(people, { company, excluded });
      if (chosen.length) break;
      if (outcomes.length === before) observe('posting', 'unknown');
    }
    const readEmployer = async (url) => {
      if (employerStopped || !readOfficialPage) return null;
      if (!officialPages.has(url) && officialPages.size < 3) {
        try {
          officialPages.set(url, await readOfficialPage(url));
        } catch (error) {
          if (contactFailure(error) === 'timeout') observe('official_page', 'timeout');
          officialPages.set(url, null);
          employerStopped = [429, 503].includes(error?.status);
        }
      }
      return officialPages.get(url) || null;
    };
    if (!chosen.length && employerDomain && readOfficialPage) {
      const home = officialUrl(`https://${employerDomain}/`, employerDomain);
      if (home && !links.size) links.add(home);
      for (const url of links) {
        if (officialPages.size >= 3 || employerStopped) break;
        const page = await readEmployer(url);
        if (!officialUrl(page?.finalUrl, employerDomain) || !page?.text) {
          observe('official_page', 'source_unreadable');
          continue;
        }
        const people = contactsFromOfficialPage(page, { order, employerDomain, nowMs,
          isRecent: recentPublication, ownsSite: declaresEmployerSite,
          observe: (status, reason) => observe('official_page', status, reason) });
        const excluded = db && !dryRun ? await excludedKeysOf(db, people.map((person) => person.name), company) : new Set();
        chosen = selectContacts(people, { company, excluded });
        if (chosen.length) break;
        for (const link of officialLinks(page, employerDomain, order.jobTitle)) {
          if (!urls.has(link)) links.add(link);
        }
      }
    }
    if (!chosen.length) {
      const proposals = await search({
        company,
        targeted: Boolean(readOfficialPage),
        employerDomain,
        jobTitle: String(order?.jobTitle || '').slice(0, 200),
        location: String(order?.location || '').slice(0, 120),
        language: String(draft?.language || order?.locale || 'it'),
      });
      if (!Array.isArray(proposals)) throw new Error('invalid_search_result');
      if (!proposals.some((proposal) => usableSourceUrl(proposal?.sourceUrl))) observe('broker', 'no_source_proposed');
      const externalReader = async (url) => {
        if (officialUrl(url, employerDomain)) return null;
        const page = await readPage(url);
        return officialUrl(page?.finalUrl, employerDomain) ? null : page;
      };
      const officialMatches = [];
      const externalProposals = [];
      for (const proposal of (Array.isArray(proposals) ? proposals : []).slice(0, MAX_PROPOSALS)) {
        const url = readOfficialPage && officialUrl(proposal?.sourceUrl, employerDomain);
        if (!url) {
          externalProposals.push(proposal);
          continue;
        }
        const page = await readEmployer(url);
        const people = contactsFromOfficialPage(page, { order, employerDomain, nowMs,
          isRecent: recentPublication, ownsSite: declaresEmployerSite,
          observe: (status, reason) => observe('official_page', status, reason) });
        const matches = people.filter((person) => foldText(person.name) === foldText(proposal.name)
          && foldText(person.role) === foldText(proposal.role));
        if (!matches.length) {
          const reason = page?.text ? 'official_proposal_unverified' : 'page_unreadable';
          rejected[reason] = (rejected[reason] || 0) + 1;
          observe('broker', page?.text ? 'unknown' : 'source_unreadable', reason);
        }
        officialMatches.push(...matches);
      }
      const result = await verifyProposals(externalProposals, { company, readPage: readOfficialPage ? externalReader : readPage, employerDomain, nowMs });
      for (const status of result.failures) observe('broker', status);
      const verified = [...officialMatches, ...result.verified];
      for (const [reason, count] of Object.entries(result.rejected)) {
        rejected[reason] = (rejected[reason] || 0) + count;
        if (reason === 'source_unusable') continue;
        const status = reason === 'page_unreadable' ? 'source_unreadable'
          : reason === 'page_budget' ? 'unknown' : 'name_rejected';
        observe('broker', status, reason);
      }
      const excluded = db && !dryRun ? await excludedKeysOf(db, verified.map((person) => person.name), company) : new Set();
      chosen = selectContacts(verified, { company, excluded });
    }
    const records = [];
    for (const person of chosen) {
      let message = '';
      if (!dryRun && writeMessage) message = await writeMessage({ person, order, draft }).catch(() => '');
      const record = contactRecord({ ...person, message }, { verifiedAt: nowMs });
      if (record) records.push(record);
    }
    for (const record of records) observe(record.sourceType || 'broker', 'found');
    if (!dryRun) await finishContactsSearch({ db, orderId, orderRef, attempt, contacts: records, finalOutcome: summarize().finalOutcome, nowMs });
    return { ...summarize(), status: records.length ? 'done' : 'none', found: records.length, hr: chosen.filter((person) => isHrRole(person.role)).length, rejected, ...(records.some((record) => record.sourceType === 'official_page') ? { officialPage: records.filter((record) => record.sourceType === 'official_page').length } : {}), posting: records.filter((record) => record.sourceType === 'posting').length };
  } catch (error) {
    const failure = contactFailure(error);
    observe('broker', failure);
    if (!dryRun) await failContactsSearch({ db, orderId, orderRef, attempt, code: failure, finalOutcome: summarize().finalOutcome, nowMs }).catch(() => {});
    return { ...summarize(), status: 'failed', found: 0, hr: 0, rejected };
  }
}
