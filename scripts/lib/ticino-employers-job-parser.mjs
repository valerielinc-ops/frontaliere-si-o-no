import { createHash } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { parse as parseHtml, serialize as serializeHtml } from 'parse5';
import { buildJobSlug, normalizeSpace, stripHtml } from './crawler-template.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { buildLeverApiUrl, normalizeLeverJob } from './ats-clients/lever-client.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { sourceLangOfBody } from './source-locale-slots.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { normalizeSourceExpiryDate } from './source-expiry-date.mjs';
import { textFragmentUrl } from './text-fragment-url.mjs';
import { extractPdfJobContentFromUrl } from './pdf-job-content.mjs';
import { isAllowed, parseRobotsTxt, robotsEnforced, robotsFromResponse } from './robots-policy.mjs';
import { TICINO_COMUNI_AGENT_TOKEN, TICINO_COMUNI_USER_AGENT } from './ticino-comuni-polite-client.mjs';

const virtualConsole = new VirtualConsole();
const spontaneous = /\b(?:auto.?candidatura|candidatur[ae] spontane[ae])\b/i;

// Toglie gli elementi style con il parser HTML (parse5): un `<style>` citato in uno script, in un commento o in una textarea e' testo, non un elemento.
function withoutStyleElements(html) {
  const document = parseHtml(String(html));
  const strip = (node) => {
    if (node.childNodes) node.childNodes = node.childNodes.filter((child) => child.nodeName !== 'style');
    for (const child of node.childNodes ?? []) strip(child);
    if (node.content) strip(node.content);
  };
  strip(document);
  return serializeHtml(document);
}

function withDocument(html, read) {
  // Le regole CSS inline non servono e alcuni CMS ne emettono di non analizzabili da jsdom.
  const { window } = new JSDOM(withoutStyleElements(html), { virtualConsole });
  try {
    return read(window.document);
  } finally {
    window.close();
  }
}

function titleOf(node) {
  return normalizeSpace(node?.textContent);
}

function textOf(nodes) {
  return nodes.map((node) => stripHtml(node.outerHTML)).filter(Boolean).join('\n');
}

function grottoListings(doc) {
  const heading = [...doc.querySelectorAll('article.sa > p')]
    .find((node) => /^posizioni aperte:?$/i.test(titleOf(node)));
  const list = heading?.nextElementSibling;
  if (!list?.matches('ul')) return [];
  const conditions = [];
  if (/^cosa offriamo/i.test(titleOf(list.nextElementSibling))) {
    conditions.push(list.nextElementSibling.nextElementSibling);
  }
  if (/^chi cerchiamo/i.test(titleOf(conditions.at(-1)?.nextElementSibling))) {
    conditions.push(conditions.at(-1).nextElementSibling.nextElementSibling);
  }
  return [...list.querySelectorAll(':scope > li')].map((node) => ({
    title: titleOf(node),
    body: textOf(conditions.filter(Boolean)),
    location: 'Brione sopra Minusio / Magadino',
  }));
}

function tamaroListings(doc) {
  return [...doc.querySelectorAll('.column .text > h2')].map((heading) => {
    const body = [];
    for (let node = heading.nextElementSibling; node && !node.matches('h2'); node = node.nextElementSibling) {
      body.push(node);
    }
    return { title: titleOf(heading), body: textOf(body) };
  });
}

const months = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ');

function otafListings(doc, today) {
  const body = doc.querySelector('.item-page [itemprop="articleBody"]');
  const heading = [...body?.querySelectorAll('h4') ?? []].find((node) => /^annunci aperti$/i.test(titleOf(node)));
  const rows = [];
  for (let node = heading?.nextElementSibling; node && !node.matches('h1,h2,h3,h4'); node = node.nextElementSibling) {
    for (const link of node.querySelectorAll('a[href$=".pdf"]')) {
      const title = titleOf(link);
      if (!title) continue;
      const deadline = /chiusura:\s*(\d{1,2})\s+(\p{L}+)\s+(\d{4})/iu.exec(titleOf(node));
      if (!deadline) continue;
      const [, day, month, year] = deadline;
      const monthNumber = months.indexOf(month.toLowerCase()) + 1;
      const validThrough = normalizeSourceExpiryDate([year, String(monthNumber).padStart(2, '0'), day.padStart(2, '0')].join('-'));
      if (validThrough && validThrough >= today) rows.push({ title, href: link.getAttribute('href'), validThrough });
    }
  }
  return rows;
}

function linkListings(doc, config) {
  return [...doc.querySelectorAll(config.rows)].map((node) => {
    const link = config.link ? node.querySelector(config.link) : node;
    const title = config.titleAttr ? link?.getAttribute(config.titleAttr) : titleOf(config.title ? node.querySelector(config.title) : node);
    return { title: normalizeSpace(title), href: link?.getAttribute('href') };
  }).filter((row) => row.href);
}


function followingText(start, stop = () => false) {
  const body = [];
  for (let node = start; node && !stop(node); node = node.nextElementSibling) body.push(node);
  return textOf(body);
}

function crsListings(doc) {
  const heading = [...doc.querySelectorAll('h2')].find((node) => /^stiamo cercando/i.test(titleOf(node)));
  const scope = heading?.closest('.pwr-sec, section') ?? doc;
  return [...scope.querySelectorAll('.pwr-accordion')].map((node) => ({
    title: titleOf(node.querySelector('.pwr-accordion__title')),
    body: stripHtml(node.querySelector('.pwr-accordion__desc')?.innerHTML || ''),
  }));
}

function crsEmptyEvidence(doc) {
  const main = doc.querySelector('main#main-content');
  const heading = main?.querySelector('h1');
  const vacancies = heading?.closest('.dnd-section')?.nextElementSibling;
  const row = vacancies?.firstElementChild;
  const application = vacancies?.nextElementSibling?.querySelector('.pwr-sec-cta');
  if (titleOf(heading) !== 'Lavora con noi'
    || !vacancies?.matches('.dnd-section.dnd_area-row-1-padding')
    || vacancies.children.length !== 1
    || !row?.matches('.row-fluid')
    || row.children.length !== 0
    || titleOf(row)
    || titleOf(application?.querySelector('h4')) !== 'Candidatura spontanea'
    || !/posizioni vacanti, pubblicate in alto in questa pagina/i.test(titleOf(application))
    || main.querySelector('.pwr-accordion')) return null;
  return 'The vacancy section above the spontaneous application on the official career page is present and empty';
}

function villaCastagnolaListings(doc) {
  const heading = [...doc.querySelectorAll('h2')].find((node) => /^posizioni vacanti$/i.test(titleOf(node)));
  let scope = heading;
  while (scope && !scope.querySelector('h3')) scope = scope.parentElement;
  return [...scope?.querySelectorAll('h3') ?? []].map((node) => ({
    title: titleOf(node),
    body: followingText(node.nextElementSibling, (next) => next.matches('h3') || next.querySelector('h3')),
  }));
}

function fornoniListings(doc) {
  const titles = [...doc.querySelectorAll('h2.section-main-title')];
  const start = titles.findIndex((node) => /^posizioni aperte$/i.test(titleOf(node)));
  if (start < 0) return [];
  return titles.slice(start + 1).map((node) => ({
    title: titleOf(node),
    body: stripHtml(node.closest('.vc_row')?.querySelector('.wpb_text_column')?.innerHTML || ''),
  }));
}

// Titolo di ruolo di Dionea: paragrafo in grassetto con grado di occupazione o genere, non un'intestazione di sezione.
const dioneaBoldOnly = (node) => node.matches('p') && node.children.length > 0 && [...node.children].every((child) => child.matches('strong'));
const dioneaRoleTitle = (node) => dioneaBoldOnly(node) && /\d\s*%|\([fmwd]\/[fmwd]/i.test(titleOf(node));

function dioneaListings(doc) {
  const intro = [...doc.querySelectorAll('p')].find((node) => /per rinforzare il nostro team .* cerchiamo:?$/i.test(titleOf(node)));
  const rows = [];
  for (let title = intro?.nextElementSibling; title; title = title.nextElementSibling) {
    // Il primo grassetto dopo l'introduzione e' sempre un ruolo; i successivi solo con percentuale o genere.
    if (rows.length ? !dioneaRoleTitle(title) : !dioneaBoldOnly(title)) continue;
    rows.push({ title: titleOf(title), body: followingText(title.nextElementSibling, dioneaRoleTitle) });
  }
  return rows;
}

function ferrariListings(doc) {
  return [...doc.querySelectorAll('div._text > h2.wp-block-heading')].map((node) => ({
    title: titleOf(node),
    body: followingText(node.nextElementSibling, (next) => next.matches('h2')),
  }));
}

function spinelliListings(doc) {
  const open = [...doc.querySelectorAll('.accordion')].find((node) => /^posizioni aperte$/i.test(titleOf(node.querySelector('.accordion__header h2'))));
  const titles = [...open?.querySelectorAll('.accordion__content h2') ?? []];
  // Il corpo e' un solo blocco in fondo all'accordion: vale solo con un ruolo, altrimenti non si sa a quale appartiene.
  const body = titles.length === 1 ? stripHtml(open.querySelector('.accordion__footer')?.innerHTML || '') : '';
  return titles.map((node) => ({ title: titleOf(node).replace(/^n\.\s*\d+\s+/i, ''), body }));
}

function alvadListings(doc) {
  const rows = [];
  const intro = [...doc.querySelectorAll('p')].find((node) => /necessitiamo di:?$/i.test(titleOf(node)));
  const role = intro?.nextElementSibling;
  if (role?.querySelector('strong')) {
    rows.push({
      title: titleOf(role).replace(/^[-–]\s*/, ''),
      body: followingText(role.nextElementSibling, (node) => /^verrà data risposta/i.test(titleOf(node))),
    });
  }
  const stage = [...doc.querySelectorAll('p > strong')].find((node) => /^stage 52 settimane$/i.test(titleOf(node)));
  const stageBlock = stage?.parentElement;
  if (stageBlock) {
    rows.push({
      title: 'Stage 52 settimane',
      body: followingText(stageBlock.nextElementSibling, (node) => /^verrà data risposta/i.test(titleOf(node))),
    });
  }
  return rows;
}

function pdfLinks(doc, selector, keep = () => true) {
  return [...doc.querySelectorAll(selector)]
    .filter((node) => /\.pdf(?:$|\?)/i.test(node.getAttribute('href') || '') && keep(node))
    .map((node) => ({ title: titleOf(node.matches('.full-box-link') ? node.closest('.dfd-info-box')?.querySelector('.info-box-title') : node), href: node.getAttribute('href') }));
}

function ingeneListings(doc) {
  return pdfLinks(doc, '.fusion-checklist a');
}

function regazziListings(doc) {
  return pdfLinks(doc, 'a', (node) => /\/assets\/Stellenangebote\//i.test(node.getAttribute('href')));
}

function cableCompanyListings(doc) {
  return pdfLinks(doc, 'a.full-box-link', (node) => !/informativa|protezione/i.test(node.getAttribute('href') + ' ' + titleOf(node.closest('.dfd-info-box'))));
}

function sensibileListings(doc) {
  const heading = [...doc.querySelectorAll('h2')].find((node) => /sta cercando:?$/i.test(titleOf(node)));
  const wrapper = heading?.parentElement?.parentElement;
  return [...wrapper?.querySelectorAll('.career12_title-wrapper h3') ?? []].map((node) => ({
    title: titleOf(node).replace(/^un\/una\s+/i, ''),
    body: stripHtml(node.closest('.career12_title-wrapper')?.parentElement?.nextElementSibling?.innerHTML || ''),
  }));
}

function nefrocureListings(doc) {
  return [...doc.querySelectorAll('strong')].map((node) => {
    const match = /^>\s*(.+?)\s*<$/.exec(titleOf(node));
    const block = node.closest('h4');
    return match && block ? { title: match[1], body: stripHtml(block.innerHTML) } : null;
  }).filter(Boolean);
}

function deleaDetail(doc) {
  const script = doc.querySelector('article.jb-job [data-jb-html-source]');
  return { body: stripHtml(JSON.parse(script?.textContent || '""')) };
}

export const EMPLOYERS = {
  'grotto-ca-nostra': {
    name: 'Grotto Ca’ Nostra / Ristorante Cento',
    url: 'https://ca-nostra.ch/lavora-con-noi/',
    listings: grottoListings,
  },
  'isotech-ticino': {
    name: 'Isotech Ticino',
    url: 'https://www.isotech-ticino.ch/lavora-con-noi/',
    location: 'Ticino',
    minGapMs: 10_000,
    rows: '.fusion-li-item-content h2 > a[href^="/lavora-con-noi/"]',
    detail: 'main .fusion-text-1',
  },
  lifetech: {
    name: 'Lifetech',
    url: 'https://lifetech.ch/lavora-con-noi/',
    location: 'Bioggio',
    minGapMs: 10_000,
    listings: (doc) => [...doc.querySelectorAll('.eltdf-accordion-title .eltdf-tab-title')].map((node) => ({
      title: titleOf(node),
      body: stripHtml(node.parentElement.nextElementSibling?.matches('.eltdf-accordion-content')
        ? node.parentElement.nextElementSibling.innerHTML : ''),
    })),
  },
  'info-centro': {
    name: 'Info Centro',
    url: 'https://ic-ti.ch/lavora-con-noi',
    location: 'Lugano',
    rows: 'section.bg-coolGray-100 a[aria-label][href*="/lavora-con-noi/"]',
    titleAttr: 'aria-label',
    detail: 'main .bodystyle.prose',
  },
  'monte-tamaro': {
    name: 'Monte Tamaro',
    url: 'https://www.montetamaro.ch/it/jobs',
    location: 'Rivera',
    listings: tamaroListings,
  },
  'filippini-partner': {
    name: 'Filippini & Partner',
    url: 'https://filippini-ing.ch/lavora-con-noi/',
    location: 'Ticino',
    rows: '.e-loop-item.type-jobs',
    link: 'a[href*="/jobs/"]',
    title: '.elementor-widget-theme-post-title h1',
    detail: 'main .elementor-widget-theme-post-content',
    detailLocation: (body) => /succursale di Lugano/i.test(body) ? 'Lugano' : /sede di Biasca/i.test(body) ? 'Biasca' : 'Ticino',
  },
  'delea-angelo': {
    name: 'Delea Angelo',
    url: 'https://www.delea.ch/a/careers',
    location: 'Losone',
    rows: '#roles a.jb-row[data-title][href^="/a/careers/"]',
    titleAttr: 'data-title',
    detail: deleaDetail,
  },
  digitam: {
    name: 'Digitam',
    url: 'https://digitam.ch/lavora-con-noi',
    location: 'Medeglia',
    rows: 'article.lcn-ruolo',
    link: 'a.lcn-ruolo-a',
    title: 'h3',
    detail: 'section#ruolo',
  },
  'croce-rossa-sottoceneri': {
    name: 'Croce Rossa Svizzera, Sezione del Sottoceneri',
    url: 'https://www.crocerossaticino.ch/lavoro',
    location: 'Lugano',
    listings: crsListings,
    emptyEvidence: crsEmptyEvidence,
  },
  'villa-castagnola': {
    name: 'Grand Hotel Villa Castagnola',
    url: 'https://www.villacastagnola.com/lavora-con-noi',
    location: 'Lugano',
    listings: villaCastagnolaListings,
  },
  fornoni: {
    name: 'Fornoni Elettrodomestici',
    url: 'https://fornoni.ch/it/lavora-con-noi/',
    location: 'Lugano',
    listings: fornoniListings,
  },
  dionea: {
    name: 'Dionea',
    url: 'https://dionea.ch/lavora-con-noi/',
    location: 'Lugano',
    listings: dioneaListings,
  },
  'ferrari-industria': {
    name: 'Ferrari Industria',
    url: 'https://www.ferrari-industria.ch/it/lavora-con-noi/',
    location: 'Ticino',
    minGapMs: 10_000,
    listings: ferrariListings,
  },
  spinelli: {
    name: 'Spinelli',
    url: 'https://www.spinelli.ch/chi-siamo/lavora-con-noi/',
    location: 'Massagno',
    listings: spinelliListings,
  },
  alvad: {
    name: 'ALVAD',
    url: 'https://www.alvad.ch/Kontakt/Arbeiten-Sie-mit-uns/PXG7q/',
    location: 'Locarno',
    listings: alvadListings,
  },
  asutto: {
    name: 'A. Sutto',
    url: 'https://asutto.com/it-it/lavora-con-noi',
    location: 'Lumino',
    rows: 'article.sutto-careers-job-card',
    link: 'a.sutto-link',
    title: 'h3',
    detail: '.sutto-careers-detail__description',
  },
  ingene: {
    name: 'IngEne',
    url: 'https://ingene.ch/it/chi-siamo/',
    location: 'Cadenazzo',
    listings: ingeneListings,
    pdf: true,
  },
  regazzi: {
    name: 'Regazzi',
    url: 'https://www.regazzi.ch/de/rollladen-ueber-uns/jobs',
    location: 'Gordola',
    listings: regazziListings,
    pdf: true,
    detectLang: true,
  },
  ofima: {
    name: 'Officine idroelettriche della Maggia (Ofima)',
    url: 'https://www.ofima.ch/lavora-con-noi',
    location: 'Locarno',
    listings: cableCompanyListings,
    pdf: true,
  },
  ofible: {
    name: 'Officine idroelettriche di Blenio (Ofible)',
    url: 'https://www.ofible.ch/lavora-con-noi',
    location: 'Locarno',
    listings: cableCompanyListings,
    pdf: true,
  },
  sensibile: {
    name: 'Centro Sensibile',
    url: 'https://www.sensibile.ch/lavora-con-noi',
    location: 'Biasca',
    listings: sensibileListings,
  },
  nefrocure: {
    name: 'Centro Dialisi Nefrocure',
    url: 'https://nefrocure.ch/it/LAVORA%20CON%20NOI',
    location: 'Lugano',
    listings: nefrocureListings,
  },
  'energy-vault': {
    name: 'Energy Vault',
    url: 'https://jobs.lever.co/EnergyVault',
    domain: 'energyvault.com',
    lever: 'EnergyVault',
    lang: 'en',
  },
  'fondazione-otaf': {
    name: 'Fondazione OTAF',
    url: 'https://www.otaf.ch/index.php/info-contatti/offerte-di-lavoro',
    location: 'Sorengo',
    listings: otafListings,
    pdf: true,
  },
};

function stableHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function parseEmployerListings(key, html, today = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
}).format()) {
  const config = EMPLOYERS[key];
  const base = new URL(config.url);
  const rows = withDocument(html, (doc) => config.listings ? config.listings(doc, today) : linkListings(doc, config));
  const distinct = new Map();
  for (const row of rows) {
    if (!row.title || spontaneous.test(row.title)) continue;
    const identity = row.href ? new URL(row.href, base) : new URL(base);
    if (identity.origin !== base.origin || identity.username || identity.password) continue;
    if (!row.href) identity.searchParams.set('jobid', stableHash(row.title.toLowerCase()));
    const url = row.href ? identity.href : textFragmentUrl(identity.href, row.title);
    distinct.set(url, { ...row, url });
  }
  return [...distinct.values()];
}

export function parseEmployerDetail(key, html) {
  const config = EMPLOYERS[key];
  return withDocument(html, (doc) => {
    if (typeof config.detail === 'function') return config.detail(doc);
    const body = stripHtml(doc.querySelector(config.detail)?.innerHTML || '');
    return { body, location: config.detailLocation?.(body) };
  });
}

export function parseEnergyVaultPostings(payload) {
  if (!Array.isArray(payload)) throw new TypeError('Energy Vault: il feed Lever deve essere un array');
  const rows = [];
  for (const posting of payload) {
    if (posting?.country !== 'CH') continue;
    const job = normalizeLeverJob(posting, { company: EMPLOYERS['energy-vault'].name });
    if (!job.jobReqId || !job.title || !job.location || !job.applyUrl) continue;
    const url = new URL(job.applyUrl);
    const hosted = new URL(EMPLOYERS['energy-vault'].url);
    if (url.origin !== hosted.origin || url.pathname !== hosted.pathname + '/' + job.jobReqId) continue;
    rows.push({
      title: job.title,
      url: url.href,
      location: job.location,
      canton: /^Lugano(?:, (?:TI|Switzerland))?$/i.test(job.location) ? 'TI' : '',
      postedAt: job.postedAt,
      body: stripHtml(job.descriptionHtml),
    });
  }
  return rows;
}

export function buildEmployerJob(key, row) {
  const config = EMPLOYERS[key];
  const sourceLang = config.lever || config.detectLang ? sourceLangOfBody(row.body, config.lang || 'it') : 'it';
  const location = row.location || config.location;
  const canton = config.lever ? row.canton : 'TI';
  const slug = buildJobSlug(row.title, key + ' ' + location);
  const descriptionFromSource = row.body || '';
  const description = meetsSourceBodyFloor(descriptionFromSource) ? descriptionFromSource : '';
  return {
    id: key + '-' + stableHash(row.url.split('#')[0]),
    slug,
    slugByLocale: { [sourceLang]: slug },
    company: config.name,
    companyKey: key,
    companyDomain: config.domain || new URL(config.url).hostname.replace(/^www\./, ''),
    title: row.title,
    titleByLocale: { [sourceLang]: row.title },
    description,
    descriptionByLocale: description ? { [sourceLang]: description } : {},
    location,
    canton,
    addressRegion: canton,
    addressCountry: 'CH',
    country: 'CH',
    url: row.url,
    applyUrl: row.url,
    source: key + '-dedicated-crawler',
    sourceLang,
    crawledAt: new Date().toISOString(),
    ...sourcePostingDateFields(row.postedAt),
    validThrough: normalizeSourceExpiryDate(row.validThrough),
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const withoutEndSlash = (url) => url.origin + url.pathname.replace(/\/+$/, '') + url.search;

// A source's listing and details are read sequentially. One redirect is
// followed by hand: to the address asked for (the configured listing or a
// listed detail) with or without its final slash, checked against robots.txt
// again (ofible.ch answered the crawler VM with a 301 on its listing). Anything
// else stays an error: another page read in its place would look like an empty
// listing or a wrong vacancy.
// With the owner switch CRAWLER_RESPECT_ROBOTS='0' robots.txt is not read: the
// single authorised origin and the gap between requests stay as they are.
export function createEmployerFetch(config, { fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock = Date.now, respectRobots = robotsEnforced() } = {}) {
  let policy;
  let nextRequestAt = -Infinity;
  let lastRequest = -Infinity;
  async function request(url, gapMs) {
    const wait = Math.max(lastRequest + gapMs, nextRequestAt) - clock();
    if (wait > 0) await sleep(wait);
    lastRequest = clock();
    nextRequestAt = lastRequest + gapMs;
    return fetchImpl(url, {
      redirect: 'manual',
      headers: { 'User-Agent': TICINO_COMUNI_USER_AGENT },
      signal: AbortSignal.timeout(30_000),
    });
  }
  const read = async (url, followed = false) => {
    const target = new URL(url);
    if (!policy && !respectRobots) policy = { origin: target.origin, rules: parseRobotsTxt('') };
    if (!policy) {
      const robotsUrl = new URL('/robots.txt', target);
      const response = await request(robotsUrl, 0);
      if (![200, 404, 410].includes(response.status)) throw new Error(robotsUrl.href + ' HTTP ' + response.status);
      policy = { origin: target.origin, rules: robotsFromResponse(response.status, await response.text()).parsed };
    }
    if (target.origin !== policy.origin) throw new Error('Origine non autorizzata: ' + target.origin);
    const verdict = isAllowed(policy.rules, TICINO_COMUNI_AGENT_TOKEN, target.href);
    if (!verdict.allowed) throw new Error('Bloccato da robots.txt: ' + target.pathname);
    const response = await request(target, Math.max(config.minGapMs ?? 1000, (verdict.crawlDelay ?? 0) * 1000));
    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
    if (location) {
      const next = new URL(location, target);
      if (!followed && next.href !== target.href && withoutEndSlash(next) === withoutEndSlash(target)) {
        return read(next, true);
      }
      throw new Error(target.href + ' HTTP ' + response.status + ' → ' + next.href);
    }
    if (!response.ok) throw new Error(target.href + ' HTTP ' + response.status);
    return response;
  };
  return (url) => read(url);
}

export async function fetchEmployerJobs(key, { fetchSource = createEmployerFetch(EMPLOYERS[key]) } = {}) {
  const config = EMPLOYERS[key];
  if (config.lever) {
    const jobs = [];
    for (let skip = 0; skip < 1000; skip += 100) {
      const url = buildLeverApiUrl(config.lever, { skip, limit: 100 });
      const payload = await (await fetchSource(url)).json();
      jobs.push(...parseEnergyVaultPostings(payload).map((row) => buildEmployerJob(key, row)));
      if (payload.length < 100) return [...new Map(jobs.map((job) => [job.id, job])).values()];
    }
    throw new Error('Energy Vault: il feed supera il limite di paginazione');
  }
  const listing = await fetchSource(config.url);
  const html = await listing.text();
  const rows = parseEmployerListings(key, html);
  if (rows.length === 0 && config.emptyEvidence) {
    const evidence = withDocument(html, config.emptyEvidence);
    if (evidence) return markAuthoritativeEmptySnapshot([], evidence);
  }
  const jobs = [];
  for (const row of rows) {
    let details = {};
    if (config.detail) {
      details = parseEmployerDetail(key, await (await fetchSource(row.url)).text());
    }
    if (config.pdf) {
      const pdf = await extractPdfJobContentFromUrl(row.url, { fetchImpl: fetchSource, proxyRescue: false });
      details = { body: pdf.text };
    }
    jobs.push(buildEmployerJob(key, { ...row, ...details }));
  }
  return jobs;
}
