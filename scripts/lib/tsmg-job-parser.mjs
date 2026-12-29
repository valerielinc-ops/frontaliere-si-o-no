import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { JSDOM } from 'jsdom';
import { inferAnyCanton, isTargetSwissLocation } from './target-swiss-locations.mjs';
import { isTargetCanton } from './crawler-location-config.mjs';
import { isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { functionWordLanguage, shortTextFunctionWordLanguage } from './function-word-language.mjs';
import { fetchIdentifiedPostingPublication, identifiedPostingPublication } from './identified-posting-publication.mjs';

/** Read only the title-matched employer date from a TSMG Lever detail page. */
export function parseTsmgPostingPublication(html, requestedUrl, expectedTitle) {
  return identifiedPostingPublication(html, requestedUrl, expectedTitle);
}

/** Fetch the TSMG detail page used by the crawler and preserve unknown dates. */
export function fetchTsmgPostingPublication(url, expectedTitle, options = {}) {
  return fetchIdentifiedPostingPublication(url, expectedTitle, options);
}

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeLocationKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Lever has emitted these two Swiss locations with source typos / a named
// geographic area instead of a municipality. Keep the aliases local to TSMG:
// they are source evidence for canton VD, not a global municipality rule.
const TSMG_SWISS_LOCATION_ALIASES = new Map([
  ['les diabterets', 'VD'],
  ['mont tendre', 'VD'],
]);

function tsmgAliasCanton(rawLocation = '') {
  return TSMG_SWISS_LOCATION_ALIASES.get(normalizeLocationKey(rawLocation)) || '';
}

export function inferTsmgCanton(rawLocation = '') {
  return inferAnyCanton(rawLocation) || tsmgAliasCanton(rawLocation);
}

export function isTsmgExplicitlyForeignLocation(rawLocation = '') {
  // The shared resolver owns the foreign-location evidence, including the
  // verified Windeck locality and US state suffixes. Keeping one source avoids
  // divergent verdicts between TSMG and sibling crawlers.
  return isLocationExplicitlyForeign(rawLocation);
}

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-'), 180);
}

function stripHtml(html = '') {
  return String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|div|li|h[1-6]|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToBullets(html = '') {
  const dom = new JSDOM(`<body>${html || ''}</body>`);
  return [...dom.window.document.querySelectorAll('li')]
    .map((node) => normalizeSpace(stripHtml(node.innerHTML)))
    .filter((text) => text.length >= 3);
}

function sectionToMarkdown(section = {}) {
  const heading = normalizeSpace(section.text || '');
  const bullets = htmlToBullets(section.content || '');
  const prose = stripHtml(section.content || '');
  const parts = [];
  if (heading) parts.push(`## ${heading}`);
  if (bullets.length > 0) {
    parts.push(bullets.map((item) => `- ${item}`).join('\n'));
  } else if (prose) {
    parts.push(prose);
  }
  return parts.join('\n\n').trim();
}

export function isTsmgTargetLocation(rawLocation = '') {
  if (isTsmgExplicitlyForeignLocation(rawLocation)) return false;
  if (isTargetSwissLocation(rawLocation)) return true;
  const aliasCanton = tsmgAliasCanton(rawLocation);
  return Boolean(aliasCanton && isTargetCanton(aliasCanton));
}

export function inferTsmgRegion(rawLocation = '') {
  const canton = inferTsmgCanton(rawLocation);
  if (canton) return { canton, country: 'CH' };
  return { canton: 'CH', country: 'CH' };
}

export function inferTsmgCategory(title = '') {
  const haystack = normalize(title);
  if (haystack.includes('speech tester')) return 'tech';
  if (haystack.includes('data collector') || haystack.includes('driver')) return 'logistics';
  return 'other';
}

export function localizeTsmgTitle(title = '', locale = 'en') {
  const raw = String(title || '').trim();
  if (!raw) return '';

  if (locale === 'it') {
    return raw
      .replace(/^AI Speech Tester/i, 'Tester conversazioni vocali AI')
      .replace(/^Driver\/Data Collector/i, 'Autista / Addetto raccolta dati')
      .replace(/^Driver \/ Data Collector/i, 'Autista / Addetto raccolta dati');
  }
  if (locale === 'de') {
    return raw
      .replace(/^AI Speech Tester/i, 'KI-Sprachtester')
      .replace(/^Driver\/Data Collector/i, 'Fahrer / Datenerfasser')
      .replace(/^Driver \/ Data Collector/i, 'Fahrer / Datenerfasser');
  }
  if (locale === 'fr') {
    return raw
      .replace(/^AI Speech Tester/i, 'Testeur vocal IA')
      .replace(/^Driver\/Data Collector/i, 'Chauffeur / Collecteur de données')
      .replace(/^Driver \/ Data Collector/i, 'Chauffeur / Collecteur de données');
  }
  return raw;
}

/** The texts the employer wrote in Lever, without our intro and headings. */
function leverTexts(job = {}) {
  return {
    descriptionPlain: normalizeSpace(job.descriptionPlain || stripHtml(job.description || '')),
    openingPlain: normalizeSpace(job.openingPlain || stripHtml(job.opening || '')),
    listSections: (Array.isArray(job.lists) ? job.lists : []).map(sectionToMarkdown).filter(Boolean),
    additionalPlain: normalizeSpace(job.additionalPlain || stripHtml(job.additional || '')),
  };
}

/**
 * The language a posting is written in. Lever declares none, and the title says
 * nothing about it: German and French ads carry an English role title. A body too
 * short for `functionWordLanguage` goes by the language that leads in it. English,
 * the language of most postings, is left for a text with no leading language.
 *
 * @param {object} job Lever posting
 * @returns {'it'|'en'|'de'|'fr'}
 */
export function resolveTsmgAdLanguage(job = {}) {
  const { descriptionPlain, openingPlain, listSections, additionalPlain } = leverTexts(job);
  const text = [descriptionPlain, openingPlain, ...listSections, additionalPlain].join('\n');
  return functionWordLanguage(text) || shortTextFunctionWordLanguage(text) || 'en';
}

export function buildTsmgDescription(job = {}, locale = 'en') {
  const title = localizeTsmgTitle(job.text || '', locale);
  const location = normalizeSpace(job?.categories?.location || '');
  const introByLocale = {
    it: `TSMG cerca ${title} per attività operative sul territorio in ${location}. Di seguito trovi il testo integrale dell'annuncio Lever, con responsabilità, requisiti e dettagli pratici del progetto.`,
    en: `TSMG is hiring ${title} for field operations in ${location}. Below is the full Lever job description with responsibilities, requirements and practical project details.`,
    de: `TSMG sucht ${title} für operative Einsätze in ${location}. Unten findest du die vollständige Lever-Stellenbeschreibung mit Aufgaben, Anforderungen und Projektinformationen.`,
    fr: `TSMG recrute ${title} pour des activités de terrain à ${location}. Ci-dessous tu trouves la description complète publiée sur Lever, avec responsabilités, exigences et détails pratiques du projet.`,
  };

  const sections = [];
  const { descriptionPlain, openingPlain, listSections, additionalPlain } = leverTexts(job);
  const projectOverviewHeading =
    locale === 'it'
      ? 'Panoramica del progetto'
      : locale === 'de'
        ? 'Projektüberblick'
        : locale === 'fr'
          ? "Vue d'ensemble du projet"
          : 'Project overview';
  if (descriptionPlain) sections.push(descriptionPlain);
  if (openingPlain) sections.push(`## ${projectOverviewHeading}\n\n${openingPlain}`);
  sections.push(...listSections);
  if (additionalPlain) {
    const label = locale === 'it' ? 'Informazioni aggiuntive' : locale === 'de' ? 'Zusätzliche Informationen' : locale === 'fr' ? 'Informations complémentaires' : 'Additional information';
    sections.push(`## ${label}\n\n${additionalPlain}`);
  }
  return [introByLocale[locale] || introByLocale.en, ...sections].filter(Boolean).join('\n\n').trim();
}

export function buildTsmgLocalizedContent(job) {
  const location = normalizeSpace(job?.categories?.location || '');
  const localized = {};
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const title = localizeTsmgTitle(job.text || '', locale);
    localized[locale] = {
      title,
      slug: slugify(`${title} TSMG ${location}`),
      description: buildTsmgDescription(job, locale),
    };
  }
  return localized;
}
