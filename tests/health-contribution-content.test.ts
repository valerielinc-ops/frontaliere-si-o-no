import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import metadata from '../services/seo/seo-pages';
import { FAQ_TRANSLATIONS } from '../services/seo/faq-translations';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';

// Legal source: DM 14 November 2025, GU 18 December 2025, 25A06706,
// Articles 1 (net salary and regional determination) and 2 (direct payment).
// This contract deliberately does not assert an unverified regional 2026 rate.
const page = metadata['tassa-salute-frontalieri'];
const blocks = page.structuredData as Array<Record<string, unknown>>;
const faq = blocks.find(block => block['@type'] === 'FAQPage')!;
const questions = faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>;
const editorial = SECTION_EDITORIAL['/guida-frontaliere/tassa-salute-frontalieri'];

describe('health contribution factual consistency', () => {
  it('does not emit the obsolete Swiss withholding calculation procedure', () => {
    expect(blocks.some(block => block['@type'] === 'HowTo')).toBe(false);
    expect(page.description).toContain('salario netto');
    expect(page.description).not.toContain('Cantone Ticino');
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('keeps %s FAQ and visible body aligned', locale => {
    const answers = questions.map(question => locale === 'it'
      ? question.acceptedAnswer.text
      : FAQ_TRANSLATIONS[question.name][locale].a);
    // cron-count-ok: six authored health FAQ topics; not a count from the transitive exchange-rate snapshot.
    expect(answers).toHaveLength(6);
    const visible = editorial[locale].join('\n');
    for (const answer of answers) expect(visible).toContain(answer);
    expect(answers[0]).toContain('213/2023');
    expect(answers[1]).toContain('3–6%');
    expect(answers[1]).toContain('30–200');
    expect(visible).toContain('25A06706');
  });

  it.each([
    ['it', '22 dicembre', 'una proposta'],
    ['en', '22 December', 'a proposal'],
    ['de', '22. Dezember', 'des Haushaltsentwurfs 2027'],
    ['fr', '22 décembre', 'une proposition'],
  ] as const)('keeps %s budget proposal separate from the published decree', (locale, date, proposal) => {
    const visible = editorial[locale].join('\n');
    expect(visible).toContain(date);
    expect(visible).toContain(proposal);
    expect(visible).toContain('documenti.camera.it/leg19/dossier/testi/ID0016d.htm');
    expect(visible).toContain('gazzettaufficiale.it/eli/id/2025/12/18/25A06706/sg');
  });

  it('does not exempt old workers or promise an automatic foreign-tax credit', () => {
    const oldWorkers = questions.find(question => question.name.startsWith('I vecchi'))!.acceptedAnswer.text;
    expect(oldWorkers).toContain('non sono esclusi');
    expect(oldWorkers).toContain("diritto d'opzione");
    const deduction = questions.find(question => question.name.startsWith('La tassa salute è detraibile'))!.acceptedAnswer.text;
    expect(deduction).toContain('Non va inserito automaticamente');
  });
});


it('calculator static FAQ does not promise a flat SSN premium', () => {
  const source = readFileSync(new URL('../build-plugins/staticPagesPlugin.ts', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('const CALCULATOR_SEO_BLOCK_HTML'), source.indexOf('function injectCalculatorSeoContent'));
  expect(block).not.toContain('EUR 8-15');
  expect(block.match(/3–6%/g)).toHaveLength(4);
  expect(block.match(/30–200 EUR|EUR 30–200/g)).toHaveLength(4);
});

describe('stato regionale della tassa salute', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('%s nomina Lombardia e Piemonte con le fonti ufficiali', locale => {
    const visible = editorial[locale].join('\n');
    expect(visible).toMatch(/Lombardia|Lombardy|Lombardei|Lombardie/);
    expect(visible).toMatch(/Piemonte|Piedmont|Piemont|Piémont/);
    expect(visible).toContain('lombardianotizie.online/medici-svizzera-stipendio/');
    expect(visible).toContain('cr.piemonte.it/mzodgfo/legislatura/12/atto/260/');
  });

  it('collega gli articoli del tema con trailing slash', () => {
    const links = editorial.it.join('\n').match(/href="\/articoli-frontaliere\/[^"]+"/g) ?? [];
    expect(links.length).toBeGreaterThanOrEqual(4);
    for (const link of links) expect(link.endsWith('/"')).toBe(true);
  });
});
