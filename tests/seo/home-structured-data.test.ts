/**
 * What the four homepages declare in JSON-LD (audit GEO 2026-10-31).
 *
 * index.html is the template of `/` and, through `renderLocaleRootShell`, of
 * `/en/`, `/de/` and `/fr/`. A block written there reaches all four, so it must
 * either describe what those pages show or be scoped to the Italian root.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { COPYRIGHT_NOTICE, renderCurrentCopyrightHtml } from '../../services/seo/copyright';
import { jsToJson } from '../../build-plugins/shared/jsToJson';
import { injectHomepageSeoContent, renderLocaleRootShell } from '../../build-plugins/staticPagesPlugin';
import { EXCHANGE_RATE_DATE } from '../../services/seo/exchangeRateMeta';
import { ORGANIZATION_LD, ORGANIZATION_SAME_AS } from '../../services/seo/organizationLd';
import SEO_PAGES_METADATA from '../../services/seo/seo-pages';

const ROOT = resolve(__dirname, '../..');
const INDEX_HTML = readFileSync(resolve(ROOT, 'index.html'), 'utf-8');
const ROBOTS = readFileSync(resolve(ROOT, 'public/robots.txt'), 'utf-8');

type Node = Record<string, unknown>;

/** The canonical notice follows the clock, the inlined literal does not: compare everything but the end year. */
const withoutCopyrightEndYear = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(/© 2024–\d{4}/g, '© 2024–'));

function jsonLd(html: string): Node[] {
  const { document } = new JSDOM(html).window;
  return [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((script) => JSON.parse(script.textContent || '{}') as Node);
}

const hostOf = (url: string): string => new URL(url).hostname.replace(/^www\./, '');
const byType = (nodes: Node[], type: string) => nodes.filter((node) => node['@type'] === type);

describe('the Italian home template', () => {
  const nodes = jsonLd(INDEX_HTML);

  it('marks the 14 verified FAQs that the initial homepage HTML visibly renders', () => {
    const [faq] = byType(nodes, 'FAQPage');
    expect(faq.mainEntity).toHaveLength(14);
    expect(byType(nodes, 'HowTo')).toEqual([]);
    const calculator = JSON.stringify(SEO_PAGES_METADATA.calculator.structuredData);
    expect(calculator).toContain('FAQPage');
    expect(calculator).not.toContain('HowTo');

    const rendered = injectHomepageSeoContent(INDEX_HTML, 'it');
    const { document } = new JSDOM(rendered).window;
    const visibleFaq = document.querySelector('#hp-faq-visible');
    expect(visibleFaq).not.toBeNull();
    const visibleEntries = [...visibleFaq!.querySelectorAll('details')].map((item) => ({
      question: item.querySelector('summary')?.textContent,
      answer: item.querySelector('p')?.textContent,
    }));
    expect(visibleEntries).toEqual((faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>).map((item) => ({
      question: item.name,
      answer: item.acceptedAnswer.text,
    })));
    expect(document.querySelectorAll('#hp-calculator-steps li')).toHaveLength(4);
    expect(document.querySelector('#hp-calculator-steps')?.textContent).toContain('Inserisci lo stipendio lordo annuo in CHF');
  });

  it('offers no SearchAction, because ?q= is disallowed and only the job board reads it', () => {
    expect(JSON.stringify(nodes)).not.toContain('SearchAction');
    expect(JSON.stringify(SEO_PAGES_METADATA.calculator.structuredData)).not.toContain('SearchAction');
    expect(ROBOTS).toContain('Disallow: /*?q=*');
    expect(ROBOTS).not.toMatch(/noindex meta runtime/);
  });

  it('keeps every JSON-LD opening tag out of comments, where a regex reader would take it for real', () => {
    for (const comment of INDEX_HTML.matchAll(/<!--[\s\S]*?-->/g)) {
      expect(comment[0]).not.toContain('application/ld+json');
    }
  });

  it('states the licence of the /statistiche/ dataset, not a privacy policy', () => {
    const [dataset] = byType(nodes, 'Dataset');
    expect(dataset.license).toBe('https://frontaliereticino.ch/termini-di-servizio/#licenza-dati');
    const statistics = JSON.stringify(SEO_PAGES_METADATA.stats.structuredData);
    expect(statistics).toContain('Statistiche frontalieri e osservatorio offerte lavoro Ticino 2026');
    expect(statistics).toContain(`"license":"${dataset.license}"`);
  });

  it('keeps the source JSON-LD literal and stamps the current UTC copyright year before serving', () => {
    expect(INDEX_HTML).toContain(
      'copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati."',
    );
    expect(INDEX_HTML).not.toContain('__FT_COPYRIGHT_YEAR__');
    const [builtOrganization] = byType(jsonLd(renderCurrentCopyrightHtml(INDEX_HTML)), 'Organization');
    expect((builtOrganization.logo as Node).copyrightNotice).toBe(COPYRIGHT_NOTICE);
  });

  it('describes one publisher: logo object, no second profile per network', () => {
    const organization = byType(nodes, 'Organization')[0];
    expect(withoutCopyrightEndYear(organization.logo)).toEqual(withoutCopyrightEndYear(ORGANIZATION_LD.logo));
    expect(organization.sameAs).toEqual([...ORGANIZATION_SAME_AS]);
    const hosts = ORGANIZATION_SAME_AS.map(hostOf);
    expect(new Set(hosts).size).toBe(hosts.length);
  });
});

describe.each(['en', 'de', 'fr'] as const)('the %s home shell', (locale) => {
  const rendered = renderLocaleRootShell(INDEX_HTML, locale);
  const nodes = jsonLd(rendered);

  it('has its own WebPage', () => {
    const webPages = byType(nodes, 'WebPage');
    expect(webPages).toHaveLength(1);
    expect(webPages[0].url).toBe(`https://frontaliereticino.ch/${locale}/`);
    expect(webPages[0].inLanguage).toBe(locale);
    expect(webPages[0].name).not.toBe('Simulazione Tasse Nuovi Frontalieri 2026');
  });

  it('carries no Italian-only block', () => {
    expect(byType(nodes, 'DefinedTermSet')).toEqual([]);
    expect(byType(nodes, 'Dataset')).toEqual([]);
  });

  it('localizes exactly the questions and answers shown in its initial HTML', () => {
    const [faq] = byType(nodes, 'FAQPage');
    expect(faq.inLanguage).toBe(locale);
    expect(faq.url).toBe(`https://frontaliereticino.ch/${locale}/`);
    expect(faq.mainEntity).toHaveLength(14);
    const { document } = new JSDOM(rendered).window;
    const visibleFaq = document.querySelector('#hp-faq-visible');
    const visibleEntries = [...visibleFaq!.querySelectorAll('details')].map((item) => ({
      question: item.querySelector('summary')?.textContent,
      answer: item.querySelector('p')?.textContent,
    }));
    expect(visibleEntries).toEqual((faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>).map((item) => ({
      question: item.name,
      answer: item.acceptedAnswer.text,
    })));
    expect(document.querySelectorAll('#hp-calculator-steps li')).toHaveLength(4);
    expect(byType(nodes, 'HowTo')).toEqual([]);
  });

  it('is stable when the shell is rendered twice', () => {
    const once = renderLocaleRootShell(INDEX_HTML, locale);
    expect(jsonLd(renderLocaleRootShell(once, locale))).toEqual(jsonLd(once));
  });
});

describe('the exchange-rate specification', () => {
  const node = (SEO_PAGES_METADATA.exchange.structuredData as Node[])
    .find((item) => item['@type'] === 'ExchangeRateSpecification') as Node;

  it('dates the reference rate without an unsupported spread range', () => {
    expect((node.currentExchangeRate as Node).validFrom).toBe(EXCHANGE_RATE_DATE);
    expect(EXCHANGE_RATE_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(node.exchangeRateSpread).toBeUndefined();
  });

  it('survives the build-time parse of seo-pages.ts', () => {
    expect(jsToJson('"validFrom": EXCHANGE_RATE_DATE', { baseUrl: 'https://x', buildDateIso: '2026-01-01T00:00:00.000Z' }))
      .toBe(`"validFrom": "${EXCHANGE_RATE_DATE}"`);
  });
});
