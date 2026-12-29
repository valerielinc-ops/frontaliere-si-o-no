/**
 * SCuDo hires through one yearly contest: a page with the year in its heading,
 * the wanted roles as a list and the conditions they share. Each role has a page
 * of its own on the site. One vacancy per role of the current year's contest;
 * the contest of a past year is an empty board.
 */
import { JSDOM } from 'jsdom';
import {
  buildPublicVacancy,
  cleanText,
  publicEmployerMatchers,
  removeContactPersons,
  removeItalianContactNames,
  withPublicReader,
} from './public-employer-source.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';

export const SCUDO_KEY = 'scudo';
const ORIGIN = 'https://www.scudo.ch';
const SECTION_URL = `${ORIGIN}/lavora-con-noi/`;
export const SCUDO_CONTEST_URL = `${SECTION_URL}concorso/`;
export const SCUDO_EMPLOYER = Object.freeze({
  key: SCUDO_KEY,
  name: 'SCuDo – Servizio cure a domicilio del Luganese',
  domain: 'scudo.ch',
  portal: 'scudo.ch',
  canton: 'TI',
  city: 'Viganello',
  postalCode: '6962',
  streetAddress: 'Via Crocetta 10',
  origins: [ORIGIN],
  urlPrefixes: [SECTION_URL],
});
export const {
  isCompanyJob: isScudoJob,
  isTrustedDomain: isScudoTrustedDomain,
} = publicEmployerMatchers(SCUDO_EMPLOYER);

const CHALLENGE_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied)/i;

/** Which page of the site describes a role of the contest. First match wins. */
const ROLE_PAGES = [
  [/\bDAS\b|\bMAS\b/, 'infermieri-e-infermiere-con-specializzazioni-das-e-mas'],
  [/infermier/i, 'infermieri-formazione-base-sssci-o-supsi'],
  [/\bOSS\b/, 'operatori-socio-sanitari-oss'],
  [/\bACSS\b/, 'operatori-assistenti-di-cura-socio-sanitari-acss'],
  [/\bAC\b/, 'assistenti-di-cura-ac'],
  [/\bOSA\b/, 'operatori-socio-assistenziali-osa'],
];

function failure(message, code = 'SCUDO_SOURCE_ERROR') {
  return Object.assign(new Error(`SCuDo: ${message}`), { code });
}

function mainOf(html) {
  const source = String(html || '');
  if (CHALLENGE_RX.test(source)) throw failure('access or anti-robot challenge', 'SCUDO_ACCESS_BLOCKED');
  const { document } = new JSDOM(source.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '')).window;
  const main = document.querySelector('main .post-content') || document.querySelector('main');
  if (!main) throw failure('page content is missing');
  return main;
}

/** The lines between two headings, both excluded; null when the first one is missing. */
function between(lines, from, to) {
  const start = lines.findIndex((line) => from.test(line));
  if (start < 0) return null;
  const length = lines.slice(start + 1).findIndex((line) => to.test(line));
  return lines.slice(start + 1, length < 0 ? undefined : start + 1 + length);
}

const currentYear = (now) => Number(
  new Intl.DateTimeFormat('en', { timeZone: 'Europe/Zurich', year: 'numeric' }).format(now),
);

export function parseScudoContest(html = '', now = new Date()) {
  const lines = htmlToTextLines(mainOf(html).innerHTML).split('\n').map((line) => line.trim()).filter(Boolean);
  const title = lines.find((line) => /^concorso generale.*\b20\d{2}$/i.test(line)) || '';
  if (!title) throw failure('the yearly contest heading is missing');
  if (Number(/\d{4}$/.exec(title)[0]) < currentYear(now)) return { title, open: false, roles: [] };
  const names = (between(lines, /seguenti collaboratori/i, /^condizioni generali/i) || [])
    .filter((line) => line.startsWith('•')).map((line) => line.replace(/^•\s*/, '').replace(/[\s,;]+$/, ''));
  const conditions = between(lines, /^condizioni generali/i, /^(?:invio candidature|informazioni|download)/i)
    ?.map((line) => line.replace(/nella sezione qui a destra/i, 'dal sito scudo.ch'));
  // «Informazioni», with the contact person, stays out.
  const howToApply = between(lines, /^invio candidature/i, /^(?:informazioni|download)/i);
  if (!names.length || !conditions?.length) throw failure('the contest lists no readable role or condition');
  const roles = names.map((name) => {
    const page = ROLE_PAGES.find(([rule]) => rule.test(name))?.[1];
    if (!page) throw failure(`unknown role in the contest: ${name}`);
    return { id: page, name, url: `${SECTION_URL}${page}/` };
  });
  return {
    title,
    open: true,
    roles,
    conditions: ['Condizioni generali', ...conditions, ...(howToApply?.length ? ['Invio candidature', ...howToApply] : [])].join('\n'),
  };
}

export function parseScudoRole(html = '', role, contest) {
  const main = mainOf(html);
  const heading = main.querySelector('h1');
  const title = cleanText(heading?.textContent || '');
  if (!title) throw failure(`role page has no title (${role.id})`);
  heading.remove();
  const lines = htmlToTextLines(main.innerHTML).split('\n').map((line) => line.trim()).filter(Boolean);
  const end = lines.findIndex((line) => /^torna a lavora con noi/i.test(line));
  if (end < 1) throw failure(`role page has no readable description (${role.id})`);
  // The contest is newer than the role pages: their own conditions add to it.
  const requirements = between(lines, /^condizioni$/i, /^opportunità di carriera/i) || [];
  const description = [
    `${contest.title}: ${role.name}.`,
    ...lines.slice(0, end),
    ...(requirements.length ? ['Requisiti', ...requirements] : []),
    contest.conditions,
  ].join('\n');
  const { city, postalCode, streetAddress } = SCUDO_EMPLOYER;
  const vacancy = buildPublicVacancy(SCUDO_EMPLOYER, {
    id: role.id,
    url: role.url,
    title,
    description: removeContactPersons(removeItalianContactNames(description)),
    places: [{ locality: city, postalCode, streetAddress, addressRegion: 'TI', addressCountry: 'CH' }],
    sourceLang: 'it',
  });
  if (!vacancy) throw failure(`no usable workplace (${role.id})`);
  // Applications go by post: the contest page says how.
  return { ...vacancy, applyUrl: SCUDO_CONTEST_URL };
}

export async function fetchAllScudoJobs(options = {}) {
  return withPublicReader(options, { origins: SCUDO_EMPLOYER.origins }, async (read) => {
    const contest = parseScudoContest((await read(SCUDO_CONTEST_URL)).body, options.now);
    if (!contest.open) return markAuthoritativeEmptySnapshot([], `SCuDo: «${contest.title}» letto, anno concluso`);
    const jobs = [];
    for (const role of contest.roles) {
      if (jobs.some((job) => job.externalId === role.id)) continue;
      jobs.push(parseScudoRole((await read(role.url)).body, role, contest));
    }
    return Object.assign(jobs, { discoveredCount: jobs.length });
  });
}
