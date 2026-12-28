#!/usr/bin/env node
/** January audit of canonical pages and public Swiss premiums/pension data. */
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { decodeHtmlEntities } from './lib/decode-html-entities.mjs';
import { readAttr, scanMarkupStartTags } from './lib/html-attr.mjs';
import { extractMetaDescriptionRaw } from './lib/meta-description-extract.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { SECTION_LEGACY_TI_PATH } from '../build-plugins/shared/cantonResolvers.mjs';
import { SECTOR_HUB_SLUG } from '../build-plugins/shared/jobSectorSlugs.mjs';

const SITE = 'https://frontaliereticino.ch';
const CDN = 'https://cdn.frontaliereticino.ch/data';
const USER_AGENT = 'Mozilla/5.0 (compatible; data-check/1.0)';
const TRANSLATIONS = ['de', 'fr', 'en'];
const ZURICH_DATE = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Zurich',
  year: 'numeric',
  month: 'numeric',
});

const PILLAR_PATH = '/tasse-e-pensione/simula-terzo-pilastro/';
const PENSION_PATH = '/tasse-e-pensione/calcola-previdenza/';

// Exclude dated 2026 editions: withholding tables, holidays, bridge days,
// school year 2026/27, tax returns and the 2026 new-law pages. The two guide
// URLs containing 2026 below are evergreen; their canonical paths stay fixed.
export const ROLLOVER_PATHS = [
  '/',
  '/calcola-stipendio/',
  '/tasse-e-pensione/',
  '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/',
  '/tasse-e-pensione/ristorni-fiscali/',
  PILLAR_PATH,
  PENSION_PATH,
  '/tasse-e-pensione/credito-imposta/',
  '/tasse-e-pensione/tasse-svizzere-frontalieri/',
  '/guida-tassazione-frontalieri-2026/',
  '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/',
  '/guida-frontaliere/trasferire-auto-svizzera/',
  '/guida-frontaliere/primo-giorno-lavoro/',
  '/vivere-in-ticino/aziende-svizzera-italiana/',
  '/calcola-stipendio/simula-busta-paga/',
  '/statistiche/premi-malattia-comuni/',
  // Its year is the start of the advertised apprenticeships, read from the ads.
  `${SECTION_LEGACY_TI_PATH.it}${SECTOR_HUB_SLUG.it.apprendistato}/`,
];

function readPensionEdition(year) {
  try {
    return JSON.parse(fs.readFileSync(new URL(`../data/pension-parameters/${year}.json`, import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function textContent(html = '') {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).trim();
}

function alternates(head) {
  const urls = new Map();
  for (const { raw } of scanMarkupStartTags(head, 'link')) {
    if (readAttr(raw, 'rel').toLowerCase() !== 'alternate') continue;
    const locale = readAttr(raw, 'hreflang').toLowerCase();
    if (!TRANSLATIONS.includes(locale)) continue;
    // Fetch only clean canonical URLs on our own site, in the declared locale.
    const url = URL.parse(readAttr(raw, 'href'), SITE);
    if (url?.origin === SITE && !url.username && !url.password && !url.search && !url.hash &&
        url.pathname.startsWith(`/${locale}/`) && url.pathname.endsWith('/')) {
      // Conflicting alternate links leave the locale unmeasured.
      urls.set(locale, !urls.has(locale) || urls.get(locale) === url.href ? url.href : null);
    }
  }
  return urls;
}

function containsAmount(text, amount) {
  const grouped = String(amount).replace(/\B(?=(?:\d{3})+$)/g, "[.'’‘,\\s]?");
  return new RegExp(`(?<!\\d(?:[.,'’‘\\s])?)${grouped}(?![.,'’‘\\s]?\\d)`).test(text);
}

export function inspectPage(html, year, amount) {
  const markup = html.replace(/<!--[^]*?-->|<(script|style|template)\b[^>]*>[^]*?<\/\1\s*>/gi, '');
  const head = /<head\b[^>]*>([^]*?)<\/head\s*>/i.exec(markup)?.[1] ?? '';
  const title = textContent(/<title\b[^>]*>([^]*?)<\/title\s*>/i.exec(head)?.[1]);
  const h1 = textContent(/<h1\b[^>]*>([^]*?)<\/h1\s*>/i.exec(markup)?.[1]);
  const description = textContent(extractMetaDescriptionRaw(head) ?? '');
  if (!title || !h1 || !description) return { unmeasured: 'title, H1 o description assente', head };

  const metadata = [title, h1, description].join(' ');
  const reasons = [];
  if (new RegExp(`\\b${year - 1}\\b`).test(metadata) && !new RegExp(`\\b${year}\\b`).test(metadata)) {
    reasons.push(`title, H1 o description citano ${year - 1} senza ${year}`);
  }
  if (amount && !containsAmount(`${metadata} ${textContent(markup.replace(/<head\b[^>]*>[^]*?<\/head\s*>/i, ''))}`, amount)) {
    reasons.push(`manca l’importo in vigore CHF ${amount}`);
  }
  return { reasons, head };
}

export async function checkYearRollover({
  now = new Date(),
  fetchImpl = fetch,
  paths = ROLLOVER_PATHS,
  loadPensionEdition = readPensionEdition,
  pauseMs = 350,
} = {}) {
  const parts = ZURICH_DATE.formatToParts(now);
  const year = Number(parts.find(({ type }) => type === 'year').value);
  const month = Number(parts.find(({ type }) => type === 'month').value);
  // A December dispatch is the preflight for the following January. Give
  // scheduled refresh and normal deploy/publish until 2 January at 12:00 UTC.
  if (month === 12 || now.getTime() < Date.UTC(year, 0, 2, 12)) {
    return { status: 'too-early', report: 'Troppo presto: il controllo parte il 2 gennaio alle 12:00 UTC.' };
  }
  if (month !== 1) return { status: 'skipped', report: 'Il monitor del cambio d’anno si esegue a gennaio.' };

  const alerts = [];
  const unread = [];
  let measured = 0;
  const expected = paths.length * (TRANSLATIONS.length + 1);

  async function get(url, format) {
    if (pauseMs) await sleep(pauseMs);
    const response = await fetchImpl(url, {
      headers: { 'user-agent': USER_AGENT },
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    return response[format]();
  }

  const edition = loadPensionEdition(year);
  // These amounts are shown in all four locales of their respective tools.
  const amounts = edition?.year === year ? {
    [PILLAR_PATH]: edition.federal?.pillar3a?.maxWithLppCHF,
    [PENSION_PATH]: edition.federal?.avs?.maxMonthlyCHF,
  } : {};
  if (paths.filter((path) => path === PILLAR_PATH || path === PENSION_PATH)
    .some((path) => !Number.isSafeInteger(amounts[path]) || amounts[path] <= 0)) {
    alerts.push(`Edizione previdenziale ${year} assente o incompleta nel repository.`);
  }

  async function measure(url, amount) {
    try {
      const page = inspectPage(await get(url, 'text'), year, amount);
      if (page.unmeasured) {
        unread.push(`${url} — ${page.unmeasured}`);
      } else {
        measured += 1;
        if (page.reasons.length) alerts.push(`${url} — ${page.reasons.join(', ')}`);
      }
      return page.head;
    } catch (error) {
      unread.push(`${url} — ${error.message}`);
      return '';
    }
  }

  for (const path of paths) {
    const italian = `${SITE}${path}`;
    const urls = alternates(await measure(italian, amounts[path]));
    for (const locale of TRANSLATIONS) {
      const url = urls.get(locale);
      if (url) await measure(url, amounts[path]);
      else unread.push(`${italian} — hreflang ${locale} assente o non canonico`);
    }
  }

  for (const name of [`health-premiums/${year}`, `health-premiums-eu/${year}`, 'pension-parameters/latest']) {
    const url = `${CDN}/${name}.json`;
    try {
      const dataset = await get(url, 'json');
      if (dataset?.year !== year) alerts.push(`${url} — il dataset non dichiara l’anno ${year}`);
    } catch (error) {
      alerts.push(`${url} — ${error.message}`);
    }
  }

  const insufficientCoverage = measured < Math.ceil(expected * 0.75);
  const report = [
    `Cambio d’anno ${year}: ${measured}/${expected} pagine misurate.`,
    ...(insufficientCoverage ? ['Copertura insufficiente: meno di tre quarti delle pagine sono misurabili.'] : []),
    ...(alerts.length ? ['', 'Segnalazioni:', ...alerts.map((alert) => `- ${alert}`)] : ['', '0 segnalazioni sulle pagine misurate e sui dataset.']),
    ...(unread.length ? ['', 'Pagine non misurate:', ...unread.map((page) => `- ${page}`)] : []),
  ].join('\n');

  return { status: alerts.length ? 'alarm' : insufficientCoverage ? 'error' : 'ok', insufficientCoverage, report };
}

async function main() {
  const result = await checkYearRollover();
  console.log(result.report);
  // These exits perform no network or issue-body writes.
  if (result.status === 'too-early' || result.status === 'skipped') return;
  const bodyOut = process.argv.find((arg) => arg.startsWith('--body-out='))?.slice('--body-out='.length);
  if (bodyOut) fs.writeFileSync(bodyOut, `${result.report}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${result.status}\n`);
  if (result.insufficientCoverage) process.exitCode = 1;
}

if (isInvokedDirectly(import.meta.url)) await main();
