import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { inferAnyCanton, isTargetSwissLocation } from './target-swiss-locations.mjs';

function stripHtml(html = '') {
  return String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    // A list item is emitted as a markdown bullet here, once. It used to be
    // '• ' and sectionMarkdown() then prefixed '- ' again, so every item of
    // the source <ul> was published as a double marker `- • item`.
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    // An upper-case bold run is a section title: keep it on its own line even
    // when the feed glues it to the previous paragraph (`</p><b>ÜBER DICH</b>`).
    .replace(/<(b|strong)\b[^>]*>([^<]{3,60})<\/\1>/gi, (match, _tag, label) => (
      isSectionHeading(label.trim()) ? `\n${label.trim()}\n` : match
    ))
    .replace(/<\/?(ul|ol|div|section|span|strong|b)[^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&uuml;/gi, 'ü')
    .replace(/&Uuml;/gi, 'Ü')
    .replace(/&ouml;/gi, 'ö')
    .replace(/&Ouml;/gi, 'Ö')
    .replace(/&auml;/gi, 'ä')
    .replace(/&Auml;/gi, 'Ä')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Softgarden renders every section title of this feed as an upper-case `<b>`
 * line (WAS DICH ERWARTET, ÜBER DICH, BENEFITS, but also ÜBER UNS,
 * DEINE VERANTWORTLICHKEITEN, BIST DU UNSER ZUKÜNFTIGES TALENT?). A closed
 * list of four titles folded the others into the previous section as a
 * bullet, so "ÜBER UNS" was published as an item of the overview.
 */
function isSectionHeading(line = '') {
  if (line.startsWith('- ')) return false;
  if (line.length < 3 || line.length > 60) return false;
  const letters = line.replace(/[^\p{L}]/gu, '');
  return letters.length >= 3 && letters === letters.toLocaleUpperCase('de-CH');
}

function splitSections(text = '') {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const sections = [];
  let current = { heading: 'Overview', lines: [] };

  for (const line of lines) {
    if (isSectionHeading(line)) {
      if (current.lines.length) sections.push(current);
      current = { heading: line, lines: [] };
      continue;
    }
    current.lines.push(line);
  }

  if (current.lines.length) sections.push(current);
  return sections;
}

function translateHeading(locale, heading) {
  const norm = String(heading || '').toUpperCase();
  const map = {
    it: {
      OVERVIEW: 'Panoramica',
      'WAS DICH ERWARTET': 'Cosa ti aspetta',
      'ÜBER DICH': 'Il tuo profilo',
      'UNSERE WERTE': 'I nostri valori',
      BENEFITS: 'Benefit',
      'ÜBER UNS': 'Chi siamo',
      'DEINE VERANTWORTLICHKEITEN': 'Le tue responsabilità',
    },
    en: {
      OVERVIEW: 'Overview',
      'WAS DICH ERWARTET': 'What to expect',
      'ÜBER DICH': 'About you',
      'UNSERE WERTE': 'Our values',
      BENEFITS: 'Benefits',
      'ÜBER UNS': 'About us',
      'DEINE VERANTWORTLICHKEITEN': 'Your responsibilities',
    },
    de: {
      OVERVIEW: 'Überblick',
      'WAS DICH ERWARTET': 'Was dich erwartet',
      'ÜBER DICH': 'Über dich',
      'UNSERE WERTE': 'Unsere Werte',
      BENEFITS: 'Benefits',
      'ÜBER UNS': 'Über uns',
      'DEINE VERANTWORTLICHKEITEN': 'Deine Verantwortlichkeiten',
    },
    fr: {
      OVERVIEW: 'Aperçu',
      'WAS DICH ERWARTET': "Ce qui t'attend",
      'ÜBER DICH': 'Ton profil',
      'UNSERE WERTE': 'Nos valeurs',
      BENEFITS: 'Avantages',
      'ÜBER UNS': 'À propos de nous',
      'DEINE VERANTWORTLICHKEITEN': 'Tes responsabilités',
    },
  };
  return map[locale]?.[norm] || heading;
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

export function parseLivingCircleFeed(feed) {
  const rawItems = assertJsonListShape(feed, { key: 'dataFeedElement', source: 'living-circle' });
  return rawItems
    .map((entry) => entry?.item)
    .filter(Boolean)
    .map((item) => {
      const address = item?.jobLocation?.address || {};
      const rawEmployer = item.hiringOrganization?.name;
      const employer = typeof rawEmployer === 'string' ? rawEmployer.trim() : '';
      return {
        title: item.title || '',
        url: item.url || '',
        company: employer && !/[<>\p{Cc}]/u.test(employer) ? employer : 'The Living Circle',
        location: address.addressLocality || '',
        region: address.addressRegion || '',
        country: address.addressCountry || '',
        descriptionHtml: item.description || '',
        descriptionText: stripHtml(item.description || ''),
        postedDate: item.datePosted || '',
        employmentType: item.employmentType || '',
      };
    });
}

function sectionMarkdown(locale, sections) {
  return sections
    .map((section) => {
      const heading = translateHeading(locale, section.heading);
      const lines = section.lines.map((line) => (line.startsWith('- ') ? line : `- ${line}`)).join('\n');
      return `## ${heading}\n${lines}`;
    })
    .join('\n\n')
    .trim();
}

export function buildLivingCircleLocalizedContent(role) {
  const sections = splitSections(role.descriptionText || '');
  const title = role.title || '';
  const loc = role.location || 'Ascona';

  const introIt = `The Living Circle cerca per la sede di ${loc} una nuova risorsa. Scopri i dettagli della posizione e candidati online.`;
  const introEn = `The Living Circle is hiring in ${loc}. Discover the details of this position and apply online.`;
  const introDe = `The Living Circle sucht am Standort ${loc} eine neue Fachkraft. Entdecken Sie die Details der Stelle und bewerben Sie sich online.`;
  const introFr = `The Living Circle recrute à ${loc}. Découvrez les détails du poste et postulez en ligne.`;

  return {
    it: {
      title,
      slug: slugify(`${title} the-living-circle ${loc}`),
      description: `${introIt}\n\n${sectionMarkdown('it', sections)}`.trim(),
    },
    en: {
      title,
      slug: slugify(`${title} the-living-circle ${loc}`),
      description: `${introEn}\n\n${sectionMarkdown('en', sections)}`.trim(),
    },
    de: {
      title,
      slug: slugify(`${title} the-living-circle ${loc}`),
      description: `${introDe}\n\n${sectionMarkdown('de', sections)}`.trim(),
    },
    fr: {
      title,
      slug: slugify(`${title} the-living-circle ${loc}`),
      description: `${introFr}\n\n${sectionMarkdown('fr', sections)}`.trim(),
    },
  };
}

/**
 * The group runs properties across several cantons (Zürich, Bern, Ticino), so
 * the canton belongs to the vacancy and not to the HQ. Stamping the HQ canton
 * on every role filed Zürich hotel jobs under TI.
 */
export function resolveLivingCircleCanton(role = {}, fallbackCanton = '') {
  return inferAnyCanton(role.location || '') || fallbackCanton;
}

/**
 * Keeps any Swiss vacancy: the feed is national, not Ascona-only.
 *
 * Border proximity is OFF on purpose. The default admits the Italian border
 * belt (Como, Varese, Domodossola all pass), and buildJob() would then stamp
 * addressCountry: 'CH' plus a Swiss canton on a foreign vacancy — indexed
 * structured data claiming a job is in Switzerland when it is not.
 */
export function isLivingCircleTargetRole(role = {}) {
  return isTargetSwissLocation(role.location || '', {
    includeGrigioni: true,
    includeBorderProximity: false,
  });
}
