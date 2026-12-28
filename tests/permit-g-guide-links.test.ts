import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';
import { renderGlossaryTermDetail } from '../build-plugins/shared/glossaryTermDetail';
import { permitGAnswerHtml } from '../build-plugins/shared/permitGGuideLink';
import { renderAllSectionPages } from '../build-plugins/sectionPagesPlugin';
import { SECTION_PATHS } from '../build-plugins/sectionPagesPathsData';
import { emitStaticPages } from './utils/emitStaticPages';

const GUIDE = {
  it: '/articoli-frontaliere/permesso-g-guida-frontalieri-2026/',
  en: '/en/cross-border-articles/g-permit-cross-border-workers-guide-2026/',
  de: '/de/grenzgaenger-artikel/g-bewilligung-leitfaden-grenzgaenger-2026/',
  fr: '/fr/articles-frontalier/permis-g-guide-frontaliers-2026/',
} as const;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('the G permit guide is linked from the pages that explain the permit', () => {
  it.each(LOCALES)('%s: the glossary term links it, the other terms do not', (locale) => {
    expect(renderGlossaryTermDetail('permessoG', locale).join('')).toContain(`href="${GUIDE[locale]}"`);
    expect(renderGlossaryTermDetail('permessoB', locale).join('')).not.toContain(GUIDE[locale]);
  });

  it.each(LOCALES)('%s: the work section page links it, the other sections do not add the block', (locale) => {
    const pages = renderAllSectionPages('dist', '2026-12-28');
    const answer = permitGAnswerHtml(locale).match(/<strong>.*?<\/strong>/)![0];
    const withAnswer = pages.filter(({ html }) => html.includes(answer));
    expect(withAnswer.map(({ urlPath }) => urlPath)).toEqual([SECTION_PATHS.lavoro[locale]]);
    expect(withAnswer[0].html).toContain(`href="${GUIDE[locale]}"`);
  });

  it.each(['en', 'de', 'fr'] as const)('%s: the work permits guide opens with the answer', (locale) => {
    expect(SECTION_EDITORIAL['/guida-frontaliere/permessi-di-lavoro'][locale][0]).toBe(permitGAnswerHtml(locale));
  });

  it('it: the work permits guide opens with the answer', async () => {
    const path = '/guida-frontaliere/permessi-di-lavoro/';
    const html = (await emitStaticPages(path, [path]))[path];
    expect(html).toContain(`href="${GUIDE.it}"`);
    expect(html.indexOf(GUIDE.it)).toBeLessThan(html.indexOf('Il confronto permessi analizza'));
  });
});
