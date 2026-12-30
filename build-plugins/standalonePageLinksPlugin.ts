/**
 * Links the pages that no other page of the site links, from each locale's HTML
 * site map (main nav, depth 1-2).
 *
 * The site map groups the Italian routes by first path segment and lists only
 * the segments with a heading, so a page alone in its segment (`/fisco/`,
 * `/per-le-aziende/`, `/quiz-permesso-b-o-g/`) was in the sitemap and nowhere
 * else, in the four locales. The label is the target's own H1, read from
 * `dist/` once every other hook has written: a page not emitted, noindex or
 * canonical elsewhere is a missing link, never a wrong one.
 *
 * Left out on purpose: `emailConfirmed` (the page after a confirmation link)
 * and the paste-a-link application (its entry is behind a feature gate).
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { SLUG_TABLES, type SlugTable } from '../services/routeSlugs.data';
import { SECTION_IDS, SECTION_PATHS } from './sectionPagesPathsData';
import { LANDING_URL_PATH as SELF_CERTIFICATION_PATH } from './selfCertificationFormsPlugin';
import { staticPagesFlushed } from './shared/buildSignals';
import { indexablePageLabel } from './shared/hubDemandLinks';
import { escHtml } from './shared/htmlEscape';
import { injectBlockBeforeMainClose } from './shared/injectAfterMain';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { SITE_MAP_PAGE_DIR } from './shared/siteMapPageDir';

type Locale = keyof typeof SITE_MAP_PAGE_DIR;

export const STANDALONE_LINKS_MARKER = 'data-standalone-page-links';

const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];

const TOOL_ROUTES = [
  'tfrCalculator', 'permitQuiz', 'frontaliereWizard', 'sindacati', 'morning',
  'weeklyDigest', 'toolOfWeek', 'dialetto', 'socialHub', 'apiStatus',
] as const satisfies readonly (keyof SlugTable)[];
const EMPLOYER_ROUTES = [
  'forEmployers', 'directEmployers', 'permanentEmployers',
] as const satisfies readonly (keyof SlugTable)[];

const COPY: Record<Locale, { topics: string; tools: string; employers: string }> = {
  it: { topics: 'Argomenti per frontalieri', tools: 'Strumenti e servizi', employers: 'Per le aziende' },
  en: { topics: 'Cross-border topics', tools: 'Tools and services', employers: 'For employers' },
  de: { topics: 'Themen für Grenzgänger', tools: 'Werkzeuge und Dienste', employers: 'Für Unternehmen' },
  fr: { topics: 'Thèmes pour les frontaliers', tools: 'Outils et services', employers: 'Pour les entreprises' },
};

export interface StandaloneLinkGroup {
  readonly heading: string;
  readonly paths: readonly string[];
}

function routePath(locale: Locale, route: keyof SlugTable): string {
  return `${locale === 'it' ? '' : `/${locale}`}/${SLUG_TABLES[locale][route]}/`;
}

/** Every page the site map of `locale` must link, by heading. */
export function standaloneLinkGroups(locale: Locale): readonly StandaloneLinkGroup[] {
  const copy = COPY[locale];
  return [
    { heading: copy.topics, paths: SECTION_IDS.map((id) => SECTION_PATHS[id][locale]) },
    {
      heading: copy.tools,
      paths: [
        ...TOOL_ROUTES.map((route) => routePath(locale, route)),
        ...(locale === 'it' ? [SELF_CERTIFICATION_PATH] : []),
      ],
    },
    { heading: copy.employers, paths: EMPLOYER_ROUTES.map((route) => routePath(locale, route)) },
  ];
}

/** The block for one locale; `labelOf` returns `null` for a page that must not be linked. */
export function renderStandaloneLinks(locale: Locale, labelOf: (path: string) => string | null): string {
  const groups = standaloneLinkGroups(locale).flatMap(({ heading, paths }) => {
    const items = paths.flatMap((path) => {
      const label = labelOf(path);
      return label ? [`<li class="s-xu5DGK"><a class="s-U9K6Vf" href="${escHtml(path)}">${escHtml(label)}</a></li>`] : [];
    });
    return items.length > 0
      ? [`<h3 class="s-ghlfvV">${escHtml(heading)}</h3><ul class="s--Vsbr1">${items.join('')}</ul>`]
      : [];
  });
  return groups.length > 0 ? `<section ${STANDALONE_LINKS_MARKER}>${groups.join('')}</section>` : '';
}

/** Patch the site map of one locale. Exported for tests. */
export function patchSiteMapPage(distDir: string, locale: Locale): 'inserted' | 'duplicate' | 'no-anchor' | 'missing-file' | 'empty' {
  const siteMapPath = np.join(distDir, SITE_MAP_PAGE_DIR[locale], 'index.html');
  if (!fs.existsSync(siteMapPath)) return 'missing-file';
  const block = renderStandaloneLinks(locale, (path) => {
    const file = np.join(distDir, path, 'index.html');
    return fs.existsSync(file) ? indexablePageLabel(fs.readFileSync(file, 'utf-8'), path) : null;
  });
  if (!block) return 'empty';
  const { html, outcome } = injectBlockBeforeMainClose(
    fs.readFileSync(siteMapPath, 'utf-8'), block, STANDALONE_LINKS_MARKER,
  );
  if (outcome === 'inserted') fs.writeFileSync(siteMapPath, html, 'utf-8');
  return outcome;
}

export function standalonePageLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'standalone-page-links',
    apply: 'build',
    enforce: 'post',
    // Sequential in the post bucket: every emitter of a linked page has finished.
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: async () => {
        const distDir = np.resolve(rootDir, 'dist');
        if (!fs.existsSync(distDir)) return;
        await staticPagesFlushed;
        const outcomes = LOCALES.filter(shouldEmitLocale)
          .map((locale) => [locale, patchSiteMapPage(distDir, locale)] as const);
        console.log(`\x1b[36m[standalone-page-links]\x1b[0m ${outcomes.map(([locale, outcome]) => `${locale}: ${outcome}`).join(', ')}`);
        const failed = outcomes.filter(([, outcome]) => outcome === 'missing-file' || outcome === 'no-anchor');
        if (failed.length > 0) {
          throw new Error(
            `[standalone-page-links] site map not patched for ${failed.map(([locale, outcome]) => `${locale} (${outcome})`).join(', ')}: `
              + 'the pages it lists have no other internal link (audit:orphan-sitemap-pages).',
          );
        }
      },
    },
  };
}
