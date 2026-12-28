import { HOME_NEW_JOBS_ID, type HomeNewJobsOutcome } from './homeNewJobs';
import type { LinkArticle, LinkLocale } from './relevantArticleLinks';

/** Marker used by the home patcher and the live smoke check. */
export const HOME_LATEST_ARTICLES_ID = 'hp-latest-articles';

/** The home shows the newest ten published articles in the cross-border section. */
export const HOME_LATEST_ARTICLES_LIMIT = 10;

const COPY: Record<LinkLocale, { heading: string; lede: string }> = {
  it: {
    heading: 'Ultime dal confine',
    lede: 'Gli articoli più recenti per chi lavora oltre confine.',
  },
  en: {
    heading: 'Latest from the border',
    lede: 'The newest articles for people working across the border.',
  },
  de: {
    heading: 'Aktuelles für Grenzgänger',
    lede: 'Die neuesten Artikel rund um das Arbeiten über die Grenze.',
  },
  fr: {
    heading: 'Actualités frontalières',
    lede: 'Les articles les plus récents sur le travail au-delà de la frontière.',
  },
};

export interface HomeLatestArticle {
  title: string;
  href: string;
}

function esc(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The published link index already requires the exact localized href to occur
 * in the corpus sitemap. Article pages enter that sitemap only when their
 * localized body is emitted, so this list excludes untranslated body records.
 */
export function selectHomeLatestArticles(
  articles: ReadonlyArray<LinkArticle>,
  limit = HOME_LATEST_ARTICLES_LIMIT,
): HomeLatestArticle[] {
  const safeLimit = Number.isSafeInteger(limit) ? Math.max(0, limit) : HOME_LATEST_ARTICLES_LIMIT;
  if (safeLimit === 0) return [];

  const selected: HomeLatestArticle[] = [];
  const seen = new Set<string>();
  for (const article of articles) {
    if (article.section !== 'frontaliere') continue;
    const title = String(article.title ?? '').replace(/\s+/g, ' ').trim();
    const href = String(article.href ?? '');
    if (!title || !href.startsWith('/') || href.startsWith('//') || !href.endsWith('/')) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    selected.push({ title, href });
    if (selected.length >= safeLimit) break;
  }
  return selected;
}

/** Render the panel with the same discovery rail classes used by new jobs. */
export function renderHomeLatestArticlesBlock(input: {
  locale: LinkLocale;
  articles: ReadonlyArray<HomeLatestArticle>;
}): string {
  if (input.articles.length === 0) return '';
  const copy = COPY[input.locale];
  const rows = input.articles.map((article) =>
    '<a class="hp-discovery-pill hp-discovery-pill--job" href="' + esc(article.href) + '">'
      + '<span class="hp-new-job-title">' + esc(article.title) + '</span>'
      + '</a>',
  ).join('');
  return '<aside class="hp-discovery-block hp-discovery-block--new-jobs" id="' + HOME_LATEST_ARTICLES_ID + '" aria-labelledby="hpLatestArticlesTitle">'
    + '<h2 class="hp-discovery-heading" id="hpLatestArticlesTitle">' + esc(copy.heading) + '</h2>'
    + '<p class="hp-new-jobs-lede">' + esc(copy.lede) + '</p>'
    + '<nav class="hp-discovery-links hp-new-jobs-links" aria-label="' + esc(copy.heading) + '">' + rows + '</nav>'
    + '</aside>';
}

const BLOCK_RE = new RegExp('<aside\\b[^>]*\\bid="' + HOME_LATEST_ARTICLES_ID + '"[^>]*>[\\s\\S]*?<\\/aside>');
const JOBS_BLOCK_RE = new RegExp('<aside\\b[^>]*\\bid="' + HOME_NEW_JOBS_ID + '"[^>]*>[\\s\\S]*?<\\/aside>');
const DISCOVERY_OPEN_RE = /<section\b[^>]*\bid="homepage-discovery"[^>]*>/;
const LANG_SWITCH_RE = /<nav\b[^>]*\bid="hp-lang-switch"[^>]*>[\s\S]*?<\/nav>/;

/** Insert after the existing jobs block, or at the first discovery slot. */
export function applyHomeLatestArticlesBlock(
  html: string,
  block: string,
): { html: string; outcome: HomeNewJobsOutcome } {
  const existing = BLOCK_RE.exec(html);
  if (existing) {
    if (existing[0] === block) return { html, outcome: 'unchanged' };
    return {
      html: html.slice(0, existing.index) + block + html.slice(existing.index + existing[0].length),
      outcome: block ? 'replaced' : 'cleared',
    };
  }
  if (!block) return { html, outcome: 'unchanged' };

  const jobs = JOBS_BLOCK_RE.exec(html);
  if (jobs) {
    const at = jobs.index + jobs[0].length;
    return { html: html.slice(0, at) + block + html.slice(at), outcome: 'inserted' };
  }

  const open = DISCOVERY_OPEN_RE.exec(html);
  if (!open) return { html, outcome: 'no-anchor' };
  const afterOpen = open.index + open[0].length;
  const rest = html.slice(afterOpen);
  const switchNav = LANG_SWITCH_RE.exec(rest);
  const at = switchNav && rest.slice(0, switchNav.index).trim() === ''
    ? afterOpen + switchNav.index + switchNav[0].length
    : afterOpen;
  return { html: html.slice(0, at) + block + html.slice(at), outcome: 'inserted' };
}
