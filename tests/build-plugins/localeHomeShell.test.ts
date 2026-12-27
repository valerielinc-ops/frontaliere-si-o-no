/**
 * The /en/, /de/ and /fr/ homes speak their own language (SEO plan A3-08).
 *
 * They mirror the built Italian root, and shipped its loading shell and
 * comparisons call-out untranslated, with some thirty links to Italian pages.
 * The pages are rebuilt here through the real pipeline, from index.html.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { comparisonsHubLinksPlugin } from '../../build-plugins/comparisonsHubLinksPlugin';
import { buildComparisonsHubPath } from '../../build-plugins/comparisonsHubData';
import { buildCareerLandingPath, CAREER_LANDING_IDS } from '../../build-plugins/careerLandingsData';
import { injectHomepageSeoContent, renderLocaleRootShell } from '../../build-plugins/staticPagesPlugin';
import { SHELL_LINK_EQUIVALENTS, SHELL_TEXT, localizeHomeShell } from '../../build-plugins/shared/localeHomeShell';
import { FRONTALIERE_PILLAR_HREF } from '../../build-plugins/shared/pillarGuideHrefs';
import { buildFaqHubPath } from '../../data/faq-hub/routes';
import { EVENTS_INDEX_PATH } from '../../scripts/lib/events-utils.mjs';
import { calculatorIndexPath } from '../../services/calculatorIndexPath';
import { buildPath, parsePath } from '../../services/router';
import itCalculator from '../../services/locales/it-calculator';
import enCalculator from '../../services/locales/en-calculator';
import deCalculator from '../../services/locales/de-calculator';
import frCalculator from '../../services/locales/fr-calculator';


const LOCALES = ['en', 'de', 'fr'] as const;
const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-home-shell-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The Italian root as the build leaves it: comparisons call-out, then SEO block. */
async function italianRoot(): Promise<string> {
  const dist = path.join(tmp, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), indexHtml);
  await (comparisonsHubLinksPlugin(tmp).closeBundle as () => Promise<void>)();
  return injectHomepageSeoContent(fs.readFileSync(path.join(dist, 'index.html'), 'utf-8'), 'it');
}

const visible = (html: string): string => html.replace(/<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1>/gi, '');

const ITALIAN_SHELL_WORDS = /\b(Calcola|Calcolatore|Stipendio|Confronta|Confronti|Fisco|Lavoro|Frontalieri|Statistiche|Svizzera|Dichiarazione|Scadenze|Eventi|Strumenti|Panoramica|Stai valutando|Analisi Fiscale|Vai al contenuto|Vivere)\b/g;

describe.each(LOCALES)('the /%s/ home', (locale) => {
  const render = async () => renderLocaleRootShell(await italianRoot(), locale);

  it('has no Italian words of the shell', async () => {
    const html = visible(await render());
    const strings = [
      ...[...html.matchAll(/>([^<>]+)</g)].map((match) => match[1]),
      ...[...html.matchAll(/\baria-label="([^"]*)"/g)].map((match) => match[1]),
    ];
    const italianKeys = new Set(Object.keys(SHELL_TEXT).filter((key) => SHELL_TEXT[key][locale] !== key));
    expect(strings.map((value) => value.replace(/\s+/g, ' ').trim()).filter((value) => italianKeys.has(value))).toEqual([]);
    // Every string is checked, also the ones nobody added to the dictionary.
    expect(strings.join('\n').match(ITALIAN_SHELL_WORDS) ?? []).toEqual([]);
  });

  it('links no Italian page, apart from the language switcher', async () => {
    const links = [...visible(await render()).matchAll(/<a\b[^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => !/\bhreflang="it"/.test(tag))
      .map((tag) => tag.match(/\bhref="(\/[^"]*)"/)?.[1])
      .filter((href): href is string => Boolean(href));
    expect(links.length).toBeGreaterThan(40);
    expect(links.filter((href) => !href.startsWith(`/${locale}/`) && !/^\/(de|en|fr)\/$/.test(href))).toEqual([]);
  });

  it('shows the comparisons call-out in its language, once', async () => {
    const html = await render();
    expect(html.match(/data-ae7-link/g)).toHaveLength(1);
    expect(html).toContain(`href="${buildComparisonsHubPath(locale)}"`);
    expect(localizeHomeShell(html, locale)).toBe(html);
  });

  it('has no Italian share metadata', async () => {
    const metadata = [...(await render()).matchAll(/<meta\b[^>]*(?:og:image:alt|twitter:image:alt|citation_title)[^>]*>/g)]
      .map((match) => match[0]);
    expect(metadata.length).toBeGreaterThan(0);
    expect(metadata.join('\n').match(ITALIAN_SHELL_WORDS) ?? []).toEqual([]);
  });

  it('links its own career landings', async () => {
    const html = await render();
    for (const id of CAREER_LANDING_IDS) expect(html).toContain(`href="${buildCareerLandingPath(locale, id)}"`);
  });
});

describe('equivalents of the shell links', () => {
  const shell = indexHtml.slice(indexHtml.indexOf('<div id="loading-shell"'), indexHtml.indexOf('<div id="root"'));

  it('covers every page the loading shell links', () => {
    const hrefs = [...shell.matchAll(/\bhref="(\/[^"]*)"/g)].map((match) => match[1]);
    expect(hrefs.length).toBeGreaterThan(30);
    expect(hrefs.filter((href) => !SHELL_LINK_EQUIVALENTS[href])).toEqual([]);
  });

  it.each(LOCALES)('matches the route tables in %s', (locale) => {
    const fromConstants: Record<string, string> = {
      '/calcola-stipendio/': calculatorIndexPath(locale),
      '/frontaliere/': FRONTALIERE_PILLAR_HREF[locale],
      '/domande-frequenti-frontalieri/': buildFaqHubPath(locale),
      '/eventi/': `${EVENTS_INDEX_PATH[locale]}/`,
    };
    let checked = 0;
    for (const [italian, byLocale] of Object.entries(SHELL_LINK_EQUIVALENTS)) {
      const route = parsePath(italian).route;
      const expected = fromConstants[italian] ?? (buildPath(route, 'it') === italian ? buildPath(route, locale) : undefined);
      expect(byLocale[locale].startsWith(`/${locale}/`)).toBe(true);
      if (expected === undefined) continue;
      expect(byLocale[locale]).toBe(expected);
      checked += 1;
    }
    // Four pages (section roots that open a default sub-tab, the Ticino events
    // hub) have no route of their own; the rest must be verified.
    expect(checked).toBeGreaterThanOrEqual(Object.keys(SHELL_LINK_EQUIVALENTS).length - 4);
  });
});

describe('the Italian home directory', () => {
  it('lists only its own career landings, with readable names', async () => {
    const html = await italianRoot();
    const rail = html.match(/<aside\b[^>]*\bid="hp-directory-hubs"[\s\S]*?<\/aside>/)?.[0] ?? '';
    expect(rail).toContain('>Agenzie del lavoro a Lugano</a>');
    for (const locale of LOCALES) {
      for (const id of CAREER_LANDING_IDS) expect(rail).not.toContain(`href="${buildCareerLandingPath(locale, id)}"`);
    }
    expect(rail).not.toMatch(/>(en|de|fr) [a-z]/);
  });
});

it.each([
  ['it', itCalculator],
  ['en', enCalculator],
  ['de', deCalculator],
  ['fr', frCalculator],
] as const)('emits the authoritative %s calculator notice once before JavaScript', async (locale, dictionary) => {
  const italian = await italianRoot();
  const html = locale === 'it' ? italian : renderLocaleRootShell(italian, locale);
  const notices = [...html.matchAll(/<p id="sh-calculator-regime-scope"[^>]*>([^<]*)<\/p>/g)];
  expect(notices.map((match) => match[1])).toEqual([dictionary['calculator.regimeScope.notice']]);
  expect(html.indexOf('id="loading-shell"')).toBeLessThan(notices[0].index!);
  expect(notices[0].index!).toBeLessThan(html.indexOf('id="root"'));
});
