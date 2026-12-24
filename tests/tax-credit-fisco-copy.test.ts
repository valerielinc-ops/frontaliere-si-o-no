import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL } from '@/build-plugins/editorialContent';
import { resolveFiscoLocaleSeoByPath } from '@/build-plugins/shared/fiscoLocaleSeo';
import { ristorniEstimate } from '@/components/fisco/RistorniTracker';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { DEFAULT_INPUTS } from '@/constants';
import deFisco from '@/services/locales/de-fisco';
import enFisco from '@/services/locales/en-fisco';
import frFisco from '@/services/locales/fr-fisco';
import itFisco from '@/services/locales/it-fisco';

const TRANSLATED = ['en', 'de', 'fr'] as const;

describe('credito d\'imposta: un vecchio frontaliere non ha nulla da accreditare in Italia', () => {
  const entry = SECTION_EDITORIAL['/tasse-e-pensione/credito-imposta'] as Record<string, string[]>;

  it.each(TRANSLATED)('%s: niente «credito intero» del vecchio accordo, credito ridotto in proporzione', (locale) => {
    const text = entry[locale].join(' ');
    expect(text).not.toMatch(/full credit|voller Anrechnung|crédit intégral|exact recoverable|genauen erstattungsfähigen|montant exact/i);
    expect(text).toMatch(/in proportion|anteilig|en proportion/);
  });

  it.each([
    ['it', itFisco, /in proporzione/, /solo in Svizzera/],
    ['en', enFisco, /in proportion/, /only in Switzerland/],
    ['de', deFisco, /anteilig/, /nur in der Schweiz/],
    ['fr', frFisco, /en proportion/, /uniquement en Suisse/],
  ] as const)('%s: il calcolatore spiega la riduzione proporzionale e chi riguarda', (_locale, messages, proportion, onlyCh) => {
    const text = messages as Record<string, string>;
    expect(text['taxCredit.explanation']).toMatch(proportion);
    expect(text['taxCredit.info']).toMatch(onlyCh);
  });
});

describe('metadati fiscali en/de/fr', () => {
  it.each(TRANSLATED)('%s: la data di assunzione da sola non fa il nuovo frontaliere', (locale) => {
    const sim = resolveFiscoLocaleSeoByPath('/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/', locale)!;
    expect(sim.description).not.toMatch(/17[./]07/);
  });

  it.each(TRANSLATED)('%s: l\'accordo non si chiama «2026» e i ristorni non promettono dati per comune', (locale) => {
    const fisco = resolveFiscoLocaleSeoByPath('/tasse-e-pensione/', locale)
      ?? resolveFiscoLocaleSeoByPath('/fisco/', locale)!;
    expect(fisco.description).not.toMatch(/2026 new agreement|neues Abkommen 2026|nouvel accord 2026/i);
    const ristorni = resolveFiscoLocaleSeoByPath('/tasse-e-pensione/ristorni-fiscali/', locale)!;
    expect(ristorni.description).not.toMatch(/municipality|Gemeinde|commune/i);
  });
});

describe('ristorni: il 40% si calcola sull\'imposta del calcolatore, non su un 7% fisso', () => {
  it.each([4000, 6000, 8000, 10000])('CHF %i al mese', (grossMonthlyCHF) => {
    const estimate = ristorniEstimate(grossMonthlyCHF);
    // L'imposta di un vecchio frontaliere nel calcolatore e' la sola ritenuta svizzera.
    const simulation = calculateSimulation({
      ...DEFAULT_INPUTS,
      annualIncomeCHF: grossMonthlyCHF * 12,
      monthsBasis: 12,
      frontierWorkerType: 'OLD',
      distanceZone: 'WITHIN_20KM',
      maritalStatus: 'SINGLE',
      children: 0,
      ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
    });
    const swissTaxCHF = simulation.itResident.taxes;
    expect(Math.abs(estimate.annualSwissTax - swissTaxCHF)).toBeLessThanOrEqual(1);
    expect(Math.abs(estimate.ristorniToItaly - swissTaxCHF * 0.4)).toBeLessThanOrEqual(1);
    expect(estimate.ristorniToItaly).not.toBe(Math.round(grossMonthlyCHF * 12 * 0.07 * 0.4));
  });

  it.each([
    ['it', itFisco, /A0/, /vecchi frontalieri/, /Comuni di confine, non al lavoratore/],
    ['en', enFisco, /A0/, /old cross-border workers/, /border municipalities, not to the worker/],
    ['de', deFisco, /A0/, /alten Grenzgänger/, /Grenzgemeinden zuweist, nicht den Arbeitnehmenden/],
    ['fr', frFisco, /A0/, /anciens frontaliers/, /communes frontalières, et non au travailleur/],
  ] as const)('%s: ipotesi dichiarate accanto alla cifra', (_locale, messages, tariff, who, where) => {
    const text = (messages as Record<string, string>)['ristorni.disclaimer'];
    for (const pattern of [tariff, who, where, /2033/]) expect(text).toMatch(pattern);
    expect((messages as Record<string, string>)['taxCredit.source']).toContain('25/E');
  });
});
