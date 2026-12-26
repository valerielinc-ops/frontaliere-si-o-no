import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildChecklist, type ChecklistLocale } from '@/components/shared/leadMagnetChecklists';
import type { LeadMagnetVariant } from '@/components/shared/LeadMagnetCTA';
import { ITALIAN_TAX_DEADLINES, currentDeclarationYear, formatDeadline } from '@/services/italianTaxDeadlines';
import { ticinoTariffRateForMonthly } from '@/services/withholdingTariffTi';
import { findFiscalFactIssues } from '../scripts/ci/lib/fiscalFactRules.mjs';

const VARIANTS: LeadMagnetVariant[] = ['tax_checklist', 'salary_guide', 'relocation', 'insurance', 'pension', 'generic'];
const LOCALES: ChecklistLocale[] = ['it', 'en', 'de', 'fr'];
const NOW = new Date();

const sentences = (variant: LeadMagnetVariant, locale: ChecklistLocale): string[] => {
  const c = buildChecklist(variant, locale, NOW);
  return [c.title, c.subtitle, ...c.sections.flatMap((s) => [s.heading, ...s.items]), ...c.nextSteps];
};

describe('checklist PDF: stessi contenuti nelle quattro lingue', () => {
  it.each(VARIANTS)('%s ha le stesse sezioni e lo stesso numero di voci in ogni lingua', (variant) => {
    const shape = (locale: ChecklistLocale) => {
      const c = buildChecklist(variant, locale, NOW);
      return { sections: c.sections.map((s) => s.items.length), next: c.nextSteps.length };
    };
    const italian = shape('it');
    expect(italian.sections.length).toBeGreaterThan(0);
    for (const locale of LOCALES) expect(shape(locale), locale).toEqual(italian);
  });

  it('nessuna lingua ricade sull’italiano', () => {
    for (const variant of VARIANTS) {
      const italian = new Set(sentences(variant, 'it').filter((t) => t.split(/\s+/).length > 4));
      for (const locale of ['en', 'de', 'fr'] as const) {
        for (const text of sentences(variant, locale)) expect(italian.has(text), `${variant} ${locale}: ${text}`).toBe(false);
      }
    }
  });
});

describe('checklist PDF: cifre e regole', () => {
  it('non contiene frasi fiscali già smentite', () => {
    for (const variant of VARIANTS) {
      for (const locale of LOCALES) {
        for (const text of sentences(variant, locale)) {
          expect(findFiscalFactIssues(text), `${variant} ${locale}: ${text}`).toEqual([]);
        }
      }
    }
  });

  it('le scadenze italiane arrivano dal modulo delle scadenze', () => {
    const deadlines = ITALIAN_TAX_DEADLINES[currentDeclarationYear(NOW)];
    for (const locale of LOCALES) {
      const text = sentences('tax_checklist', locale).join('\n').replace(/\u00a0/g, ' ');
      expect(text, locale).toContain(formatDeadline(deadlines.modello730, locale).replace(/\u00a0/g, ' '));
    }
  });

  it('le aliquote arrivano dalla tariffa del Ticino', () => {
    const year = NOW.getFullYear() >= 2027 ? 2027 : 2026;
    const rate = ticinoTariffRateForMonthly('A0', 5000, year);
    const shown = (rate < 1 ? rate * 100 : rate).toFixed(1);
    for (const locale of LOCALES) {
      const text = sentences('salary_guide', locale).join('\n');
      expect(text.includes(shown) || text.includes(shown.replace('.', ',')), `${locale}: ${shown}`).toBe(true);
    }
  });

  it('usa solo caratteri che il font del PDF sa scrivere', () => {
    const allowedBeyondLatin1 = new Set('’‘“”–—€…•');
    for (const variant of VARIANTS) {
      for (const locale of LOCALES) {
        const odd = [...sentences(variant, locale).join('')].filter((ch) => ch.codePointAt(0)! > 0xff && !allowedBeyondLatin1.has(ch));
        expect(odd, `${variant} ${locale}`).toEqual([]);
      }
    }
  });
});

describe('niente numeri di iscritti o di download senza una fonte', () => {
  const INVENTED = /\b\d{1,2}[.,’'\u00a0\u202f ]?[05]00\s?\+\s?(?:\w+\s){0,2}(?:frontal|cross-border|Grenzg)|(?:oltre|über|plus de) \d{1,2}[.,’'\u00a0\u202f ][05]00 (?:frontal|Grenzg)/i;

  it.each([
    'components/pages/SubscribePage.tsx',
    'components/shared/SubscriptionCTA.tsx',
    'components/shared/LeadMagnetCTA.tsx',
    'services/locales/it-core.ts',
    'services/locales/en-core.ts',
    'services/locales/de-core.ts',
    'services/locales/fr-core.ts',
  ])('%s', (rel) => {
    expect(readFileSync(rel, 'utf8')).not.toMatch(INVENTED);
  });

  it('la regola riconosce le frasi tolte', () => {
    for (const old of [
      '2.500+ frontalieri iscritti', '2,500+ cross-border workers subscribed', '2 500+ frontaliers abonnés',
      'Unisciti a 5.000+ frontalieri', 'Sostenuto da una community di oltre 2.500 frontalieri',
      'Unterstützt von einer Community von über 2.500 Grenzgängern',
    ]) expect(old).toMatch(INVENTED);
  });
});

it.each([
  ['it', 'https://www.sem.admin.ch/it/procedura-di-notifica/',
    'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera/'],
  ['en', 'https://www.sem.admin.ch/en/notification-procedure/',
    'https://www.bag.admin.ch/en/health-insurance-cross-border-commuters-working-in-switzerland/'],
  ['de', 'https://www.sem.admin.ch/de/meldeverfahren/',
    'https://www.bag.admin.ch/de/krankenversicherung-grenzgaengerinnen-und-grenzgaenger-in-der-schweiz/'],
  ['fr', 'https://www.sem.admin.ch/fr/procedure-d-annonce/',
    'https://www.bag.admin.ch/fr/assurance-maladie-travailleurs-frontaliers-en-suisse/'],
] as const)('includes official start-date deadlines in %s', (locale, semUrl, bagUrl) => {
  const checklist = buildChecklist('salary_guide', locale, NOW);
  const items = checklist.sections.flatMap((section) => section.items);
  expect(items).toContain(semUrl);
  expect(items).toContain(bagUrl);
});
