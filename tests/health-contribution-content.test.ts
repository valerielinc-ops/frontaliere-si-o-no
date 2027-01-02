import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import metadata from '../services/seo/seo-pages';
import { FAQ_TRANSLATIONS } from '../services/seo/faq-translations';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';
import { visibleFaqLimit } from '../build-plugins/staticPagesPlugin';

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
    ['it', '29 dicembre 2026', 'in via definitiva', 'pubblicata nella Gazzetta Ufficiale', 'tra 30 e 150 euro', '50 euro per i familiari a carico', '100% della quota non versata', /non (?:è )?ancora legge|cosa cambierebbe/],
    ['en', '29 December 2026', 'finally approved', 'was published in the Official Gazette', '€30–150', '€50 for dependent family members', '100% of the unpaid contribution', /not yet law|what would change/],
    ['de', '29. Dezember 2026', 'endgültig verabschiedet', 'veröffentlicht', '30 bis 150 Euro', '50 Euro für unterhaltsberechtigte Angehörige', '100 % des nicht gezahlten Beitrags', /noch nicht in Kraft|was sich ändern würde/],
    ['fr', '29 décembre 2026', 'adopté définitivement', 'publiée le même jour au', '30 à 150 euros', '50 euros pour les personnes à charge', '100 % de la somme non versée', /pas encore en vigueur|ce qui changerait/],
  ] as const)('%s states the published 2027 budget law, its amounts and penalty', (locale, date, approved, published, range, familyCap, penalty, stale) => {
    const visible = editorial[locale].join('\n');
    for (const phrase of [date, approved, published, range, familyCap, penalty, '26G00262']) expect(visible).toContain(phrase);
    expect(visible).not.toMatch(stale);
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
  // Fixed regional amount from 1 January 2027 (2027 budget law, art. 1(386)).
  expect(block.match(/30–150 EUR|EUR 30–150/g)).toHaveLength(4);
});

// Who pays, per art. 1(237) of Law 213/2023, art. 6 of D.L. 113/2024 and the
// Chamber dossier on the 2027 budget law (vol. II, pp. 156-161), approved on 29 December 2026.
describe('tassa salute: chi paga e chi no', () => {
  const excluded = {
    it: ['Non pagano i nuovi frontalieri', '17 luglio 2023', 'comuni elencati dalla legge', 'retroattiva', '100%', 'non è prevista', 'aprile 2027', '50,2 milioni', 'rsi.ch/s/4327111', 'cdt.ch/news/ticino/'],
    en: ['do not pay', '17 July 2023', 'municipalities listed by law', 'retroactively', '100%', 'not currently planned', 'April 2027', 'CHF 50.2 million', 'rsi.ch/s/4327111', 'cdt.ch/news/ticino/'],
    de: ['zahlen nicht', '17. Juli 2023', 'gesetzlich aufgeführten Gemeinden', 'rückwirkende', '100 %', 'nicht vorgesehen', 'April 2027', '50,2 Millionen', 'rsi.ch/s/4327111', 'cdt.ch/news/ticino/'],
    fr: ['ne paient pas', '17 juillet 2023', 'communes énumérées par la loi', 'rétroactive', '100 %', 'pas prévue', 'avril 2027', '50,2 millions', 'rsi.ch/s/4327111', 'cdt.ch/news/ticino/'],
  } as const;

  it.each(['it', 'en', 'de', 'fr'] as const)('%s states the exclusions, the 2027 penalty and the latest regional positions', (locale) => {
    const visible = editorial[locale].join('\n');
    for (const phrase of excluded[locale]) expect(visible, phrase).toContain(phrase);
    expect(visible).toContain('documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf');
    expect(visible).toContain('lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/');
  });

  it('says new daily cross-border workers are not among those liable', () => {
    const lamal = questions.find(question => question.name.startsWith('Tassa salute e LAMal'))!.acceptedAnswer.text;
    expect(lamal).toContain('non sono tra chi deve il contributo');
  });
});

describe('tassa salute: revisione del 24 dicembre', () => {
  it('rende visibili tutte le domande dei dati strutturati', () => {
    expect(visibleFaqLimit('/guida-frontaliere/tassa-salute-frontalieri/')).toBeGreaterThanOrEqual(questions.length);
  });

  // Art. 221(1)(b) and (7) of D.Lgs. 117/2026, then art. 1(385)-(387) of the 2027 budget law.
  it.each([
    ['it', 'Grigioni, Ticino o Vallese', 'la legge in vigore', 'cosa cambia</h2>', 'Il Senato ha approvato'],
    ['en', 'Graubünden, Ticino or Valais', 'the law in force', 'what changes</h2>', 'The Senate finally approved'],
    ['de', 'Graubünden, Tessin oder Wallis', 'das geltende Recht', 'was sich ändert</h2>', 'Der Senat hat das Haushaltsgesetz'],
    ['fr', 'des Grisons, du Tessin ou du Valais', 'la loi en vigueur', 'ce qui change</h2>', 'Le Sénat a adopté définitivement'],
  ] as const)('%s keeps the 20%% deduction with the law in force, not with the bill', (locale, cantons, law, bill, senate) => {
    const visible = editorial[locale].join('\n');
    for (const phrase of [cantons, law, bill, senate]) expect(visible).toContain(phrase);
    const lawSection = visible.slice(visible.indexOf(law), visible.indexOf(bill));
    expect(lawSection).toMatch(/20 ?%/);
    expect(visible.slice(visible.indexOf(bill), visible.indexOf(bill) + 1200)).not.toMatch(/(?<![\d.])20 ?%/);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('%s reports the conflicting press account about Lombardy', (locale) => {
    expect(editorial[locale].join('\n')).toMatch(/regolarmente applicato|regularly applied|regulär angewandt|régulièrement appliqué/);
  });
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

describe('the page opens with the answer', () => {
  it.each([
    ['it', 'Chi paga, quanto e da quando', /non paga/, 'da 30 a 200 euro', 'da 30 a 150 euro', 'nessuna Regione'],
    ['en', 'Who pays, how much and from when', /do not pay/, '€30 to €200', '€30 to €150', 'no region'],
    ['de', 'Wer zahlt, wie viel und ab wann', /zahlt nicht/, '30 bis 200 Euro', '30 bis 150 Euro', 'keine Region'],
    ['fr', 'Qui paie, combien et à partir de quand', /ne paient pas/, 'de 30 à 200 euros', 'de 30 à 150 euros', 'aucune région'],
  ] as const)('%s: who, how much and when come before the law', (locale, heading, exempt, inForce, budget2027, notYet) => {
    const [title, answer, next] = editorial[locale];
    expect(title).toContain(heading);
    expect(answer.match(/<li>/g)).toHaveLength(3);
    expect(answer).toMatch(exempt);
    for (const value of ['2023', '3', '6', inForce, budget2027, notYet]) expect(answer).toContain(value);
    expect(next).toContain('<h2');
  });
});
