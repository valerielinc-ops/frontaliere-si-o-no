import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import SiteSearch from '@/components/shared/SiteSearch';
import { loadAllTranslations, loadBlogMeta, setLocale, type Locale } from '@/services/i18n';

/**
 * Forty searches people type, ten or so per language, against the real index of
 * the header search: the right page must be among the first three.
 */
const TELEWORK = /^blog-.*(telelavoro|telework|remoto)/;
const CROSSING_GAGGIOLO = /^crossing-gaggiolo$/;
const HEALTH = /^health$/;
const PERMITS = /^(guide-permits|permit-quiz|strumenti-permit-compare)$/;
const PAYSLIP = /^strumenti-payslip$/;

const BENCH: Record<Locale, Array<[string, RegExp]>> = {
  it: [
    ['telelavoro', TELEWORK],
    ['smart working frontalieri', TELEWORK],
    ['gaggiolo', CROSSING_GAGGIOLO],
    ['cassa malati', HEALTH],
    ['diritto d’opzione', /^(guide-lamal-option|health)$/],
    ['curriculum', /^blog-.*(cv|lavoro)/],
    ['permesso g', PERMITS],
    ['cambio franco euro', /^exchange$/],
    ['valico chiasso', /^crossing-chiasso-/],
    ['dogane', /^(crossings-hub|guide-border)$/],
    ['tredicesima', /^tredicesima$/],
    ['buste paga', PAYSLIP],
    ['pensione secondo pilastro', /^pension-planner$/],
    ['terzo pilastro', /^pillar3$/],
    ['dichiarazione dei redditi', /^tax-return$/],
    ['disoccupazione', /^(guide-unemployment|unemployment)$/],
  ],
  en: [
    ['health insurance', HEALTH],
    ['gaggiolo border crossing', CROSSING_GAGGIOLO],
    ['exchange rate', /^exchange$/],
    ['work permits', PERMITS],
    ['remote work', TELEWORK],
    ['payslip', PAYSLIP],
    ['pillar 3a', /^pillar3$/],
    ['tax return', /^tax-return$/],
  ],
  de: [
    ['Krankenkasse', HEALTH],
    ['Grenzübergang Gaggiolo', CROSSING_GAGGIOLO],
    ['Wechselkurs', /^exchange$/],
    ['Arbeitsbewilligung', PERMITS],
    ['Homeoffice', TELEWORK],
    ['Quellensteuer', /^fisco-withholding-rates$/],
    ['Steuererklärung', /^tax-return$/],
    ['Lohnabrechnung', PAYSLIP],
  ],
  fr: [
    ['assurance maladie', HEALTH],
    ['douane gaggiolo', CROSSING_GAGGIOLO],
    ['taux de change', /^exchange$/],
    ['permis de travail', PERMITS],
    ['télétravail', TELEWORK],
    ['impôt à la source', /^fisco-withholding-rates$/],
    ['déclaration d’impôts', /^tax-return$/],
    ['retraite', /^pension-planner$/],
  ],
};

const misses: string[] = [];
/** Searches that found nothing useful before and must always work. */
const REQUIRED = /«(telelavoro|gaggiolo|cassa malati|diritto d’opzione|curriculum)»/;
let total = 0;

/** Renders the header search of one language and returns its result ids per query. */
async function openSearch(locale: Locale): Promise<(query: string) => Promise<string[]>> {
  setLocale(locale);
  await loadAllTranslations(locale);
  await loadBlogMeta('frontaliere');
  const view = render(<SiteSearch onNavigate={vi.fn()} />);
  await act(async () => {
    fireEvent.click(view.getByRole('button'));
    await import('@/data/blog-articles-data');
    await import('@/components/shared/siteSearchPlaces');
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  const input = document.querySelector('[role="dialog"] input') as HTMLInputElement;
  return async (query) => {
    await act(async () => {
      fireEvent.change(input, { target: { value: query } });
    });
    return Array.from(document.querySelectorAll('[data-search-result]'), (node) => node.getAttribute('data-search-result')!);
  };
}

async function topThree(locale: Locale): Promise<void> {
  const search = await openSearch(locale);
  for (const [query, expected] of BENCH[locale]) {
    const ids = (await search(query)).slice(0, 3);
    total += 1;
    if (!ids.some((id) => expected.test(id))) misses.push(`${locale} «${query}» → ${ids.join(', ') || 'nessun risultato'}`);
  }
  cleanup();
}

describe('site search bench', () => {
  beforeAll(() => {
    // No network: the bundled index alone has to answer.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    setLocale('it');
  });

  it('puts the right page in the first three for at least 36 searches out of 40', async () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) await topThree(locale);
    expect(total).toBe(40);
    expect(misses.filter((miss) => REQUIRED.test(miss))).toEqual([]);
    expect(misses.length, misses.join('\n')).toBeLessThanOrEqual(4);
  }, 120_000);

  it.each([
    ['it', 'chi siamo'],
    ['en', 'about us'],
    ['de', 'über uns'],
    ['fr', 'qui sommes nous'],
  ] as const)('%s: «%s» opens with the about page', async (locale, query) => {
    const search = await openSearch(locale);
    expect((await search(query))[0]).toBe('chi-siamo');
    cleanup();
  }, 60_000);

  it('does not answer «lettera di motivazione» with system pages or newsletters', async () => {
    const search = await openSearch('it');
    const ids = await search('lettera di motivazione');
    expect(ids).not.toContain('email-confirmed');
    expect(ids).not.toContain('weekly-digest');
    cleanup();
  }, 60_000);
});
