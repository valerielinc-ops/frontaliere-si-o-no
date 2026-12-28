import { JSDOM } from 'jsdom';
import {
  buildPublicVacancy,
  assertListingComplete,
  removeContactPersons,
  publicEmployerMatchers,
} from './public-employer-source.mjs';
import { extractPdfJobContentFromUrl } from './pdf-job-content.mjs';
import { slugify } from './crawler-template.mjs';
import { extractDeadline, extractNoticeDate } from './ticino-comuni-notice.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

export const ABAD_KEY = 'abad';
export const ABAD_EMPLOYER = Object.freeze({
  key: ABAD_KEY,
  name: 'Associazione Bellinzonese per l’Assistenza e cura a Domicilio',
  domain: 'abad.ch',
  portal: 'abad.ch',
  canton: 'TI',
  city: 'Bellinzona',
  postalCode: '6500',
  streetAddress: 'Salita Mariotti 2',
  origins: ['https://www.abad.ch'],
  urlPrefixes: ['https://www.abad.ch/wp-content/uploads/'],
});
export const ABAD_LISTING_URL = 'https://www.abad.ch/lavorare-con-noi/';
export const ABAD_USER_AGENT = 'FrontaliereTicino-JobCrawler/2.0 (+https://frontaliereticino.ch)';
export const { isCompanyJob: isAbadJob, isTrustedDomain: isAbadTrustedDomain } = publicEmployerMatchers(ABAD_EMPLOYER);

const PDF_DELAY_MS = 1100;
const BLOCKED_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|captcha(?:\s|[-_])|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied)/i;
let lastPdfRequest = 0;
let pdfQueue = Promise.resolve();

function failure(message, code = 'ABAD_SOURCE_ERROR') {
  return Object.assign(new Error(`ABAD: ${message}`), { code });
}

export function parseAbadListing(html = '', pageUrl = ABAD_LISTING_URL) {
  if (BLOCKED_RX.test(String(html))) throw failure('access or anti-robot challenge', 'ABAD_ACCESS_BLOCKED');
  const dom = new JSDOM(String(html || ''));
  try {
    const root = dom.window.document.querySelector('main, [role="main"]') || dom.window.document.body;
    const text = root.textContent || '';
    if (!/Posizioni vacanti/i.test(text) || !/Candidature spontanee/i.test(text)) {
      throw failure('recognized vacancies section is missing');
    }
    const entries = [];
    const seen = new Set();
    const heading = [...root.querySelectorAll('strong, h1, h2, h3, h4')]
      .find((node) => /Posizioni vacanti/i.test(node.textContent || ''));
    if (!heading) throw failure('vacancies heading is not structurally readable');
    let list = heading.closest('li')?.parentElement || heading.parentElement?.nextElementSibling;
    if (!list || !['UL', 'OL'].includes(list.tagName)) {
      list = [...root.querySelectorAll('ul, ol')].find((node) => heading.compareDocumentPosition(node) & 4);
    }
    if (!list) throw failure('vacancies list is not structurally readable');
    for (const link of list.querySelectorAll('a[href]')) {
      const href = new URL(link.getAttribute('href'), pageUrl);
      if (href.origin !== 'https://www.abad.ch' || !/\.pdf(?:$|[?#])/i.test(href.href)) continue;
      if (/formulario|questionario|autocertificazione|casellario|privacy/i.test(href.href)) continue;
      const sourceTitle = String(link.textContent || '').replace(/\s+/g, ' ').trim();
      const workload = /\b\d{1,3}\s*%?\s*(?:-|–|—)\s*\d{1,3}\s*%|\b\d{1,3}\s*%/.exec(sourceTitle)?.[0] || '';
      const title = sourceTitle
        .replace(/,\s*\d{1,3}\s*%?\s*(?:-|–|—)\s*\d{1,3}\s*%\.?$/, '')
        .replace(/,\s*\d{1,3}\s*%\.?$/, '')
        .replace(/[\s,.]+$/, '').trim();
      if (!title) throw failure('a vacancy PDF has no readable title');
      const url = href.href;
      if (seen.has(url)) continue;
      seen.add(url);
      entries.push({ id: slugify(new URL(url).pathname.split('/').pop().replace(/\.pdf$/i, '')), title, workload, url });
    }
    return { entries, recognized: true };
  } finally {
    dom.window.close();
  }
}

function sourceText(raw) {
  return String(raw || '').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function parseAbadPdf(rawText, entry) {
  const body = removeContactPersons(sourceText(rawText));
  if (body.split(/\s+/).filter(Boolean).length < 10) throw failure(`PDF text is not readable (${entry.id})`);
  const publicationDate = extractNoticeDate(body);
  const validThrough = extractDeadline(body, { publishedIso: publicationDate });
  if (validThrough && validThrough < new Date().toISOString().slice(0, 10)) return null;
  const locationMatch = /(?:sede|luogo|località|luogo di lavoro|sede di lavoro)\s*:?\s*(?:[^\n]{0,80}?\b(\d{4})\s+([A-ZÀ-Ü][\p{L}'’ -]{1,45}))/iu.exec(body);
  const place = locationMatch
    ? { postalCode: locationMatch[1], locality: locationMatch[2].trim(), addressRegion: 'TI', addressCountry: 'CH' }
    : { postalCode: ABAD_EMPLOYER.postalCode, locality: ABAD_EMPLOYER.city, streetAddress: ABAD_EMPLOYER.streetAddress, addressRegion: 'TI', addressCountry: 'CH' };
  const job = buildPublicVacancy(ABAD_EMPLOYER, {
    id: entry.id,
    url: entry.url,
    title: entry.title,
    description: body,
    places: [place],
    sourceLang: 'it',
    datePosted: publicationDate,
    validThrough,
    workload: entry.workload || /\b\d{1,3}\s*(?:-|–|%)\s*\d{0,3}\s*%|\b\d{1,3}\s*%/.exec(body)?.[0] || '',
  });
  if (!job) throw failure(`PDF has no usable Swiss work location (${entry.id})`);
  return job;
}

async function pacedPdfFetch(url, init = {}) {
  const next = pdfQueue.then(async () => {
    const wait = Math.max(0, lastPdfRequest + PDF_DELAY_MS - Date.now());
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastPdfRequest = Date.now();
    const response = await fetch(url, {
      ...init,
      headers: { ...(init.headers || {}), 'User-Agent': ABAD_USER_AGENT },
      redirect: 'manual',
    });
    if (response.status === 403 || response.status === 429) throw failure(`stopped after HTTP ${response.status}`, 'ABAD_ACCESS_BLOCKED');
    if (response.status >= 300 && response.status < 400) throw failure(`refused PDF redirect (HTTP ${response.status})`);
    return response;
  });
  pdfQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function pacedAbadListingRead(url, fetchImpl = globalThis.fetch) {
  if (new URL(url).origin !== 'https://www.abad.ch') throw failure('refused source URL outside the employer site');
  const next = pdfQueue.then(async () => {
    const wait = Math.max(0, lastPdfRequest + PDF_DELAY_MS - Date.now());
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastPdfRequest = Date.now();
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { 'User-Agent': ABAD_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        redirect: 'manual',
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      throw failure(`listing request failed (${error?.message || error})`);
    }
    if (response.status === 403 || response.status === 429) throw failure(`stopped after HTTP ${response.status}`, 'ABAD_ACCESS_BLOCKED');
    if (response.status >= 300 && response.status < 400) throw failure(`refused listing redirect (HTTP ${response.status})`);
    if (!response.ok) throw failure(`listing returned HTTP ${response.status}`);
    const body = await response.text();
    if (BLOCKED_RX.test(body)) throw failure('access or anti-robot challenge', 'ABAD_ACCESS_BLOCKED');
    return { body, status: response.status };
  });
  pdfQueue = next.then(() => undefined, () => undefined);
  return next;
}

export async function fetchAllAbadJobs(options = {}) {
  const listing = options?.read
    ? await options.read(ABAD_LISTING_URL)
    : await pacedAbadListingRead(ABAD_LISTING_URL, options.fetchImpl || globalThis.fetch);
  {
    if (BLOCKED_RX.test(listing.body)) throw failure('access or anti-robot challenge', 'ABAD_ACCESS_BLOCKED');
    const parsed = parseAbadListing(listing.body);
    assertListingComplete(ABAD_EMPLOYER, parsed.entries, parsed.entries.length);
    if (parsed.entries.length + 1 > 25) throw failure('source exceeds the 25-request run limit');
    const jobs = [];
    let expiredCount = 0;
    for (const entry of parsed.entries) {
      const pdf = await (options.extractPdfImpl || extractPdfJobContentFromUrl)(entry.url, {
        fetchImpl: options.fetchImpl || pacedPdfFetch,
        headers: { 'User-Agent': ABAD_USER_AGENT },
        proxyRescue: false,
        ...(options.extractPdfImpl ? {} : {}),
      });
      if (pdf?.error || pdf?.extractionFailed) throw failure(`listed PDF is unreadable (${entry.id})`);
      const job = parseAbadPdf(pdf?.rawText || pdf?.text || '', entry);
      if (job) jobs.push(job);
      else expiredCount += 1;
    }
    if (jobs.length === 0) {
      return Object.assign(markAuthoritativeEmptySnapshot([], `ABAD: sezione Posizioni vacanti riconosciuta; ${parsed.entries.length} PDF letti, ${expiredCount} bandi scaduti`), {
        discoveredCount: parsed.entries.length,
        expiredCount,
      });
    }
    return Object.assign(jobs, { discoveredCount: parsed.entries.length, expiredCount });
  }
}
