import { describe, expect, it } from 'vitest';
import { estimateCarImportCosts } from '../services/carImportCosts';
import { FAQ_TRANSLATIONS } from '../services/seo/faq-translations';
import seoPages from '../services/seo/seo-pages';
import itCore from '../services/locales/it-core';
import enCore from '../services/locales/en-core';
import deCore from '../services/locales/de-core';
import frCore from '../services/locales/fr-core';
import itGuide from '../services/locales/it-guide';
import enGuide from '../services/locales/en-guide';
import deGuide from '../services/locales/de-guide';
import frGuide from '../services/locales/fr-guide';

describe('Swiss car import cost estimate', () => {
  it('uses zero customs duty, the 4% motor vehicle tax, 8.1% VAT and CHF 20 proof fee', () => {
    expect(estimateCarImportCosts({ vehicleValueChf: 20_000 })).toEqual({
      vehicleValueChf: 20_000,
      customsDutyChf: 0,
      motorVehicleTaxChf: 800,
      assessmentProofFeeChf: 20,
      vatBaseChf: 20_820,
      importVatChf: 1_686,
      totalChf: 2_506,
    });
  });

  it('adds known costs up to the Swiss destination to the VAT base', () => {
    const estimate = estimateCarImportCosts({
      vehicleValueChf: 20_000,
      costsToSwissDestinationChf: 150,
    });

    expect(estimate.vatBaseChf).toBe(20_970);
    expect(estimate.importVatChf).toBe(1_699);
    expect(estimate.totalChf).toBe(2_519);
  });

  it('applies the moving-effects exemption only when selected and retains the proof fee', () => {
    const estimate = estimateCarImportCosts({
      vehicleValueChf: 20_000,
      qualifiesAsMovingEffects: true,
    });

    expect(estimate).toMatchObject({
      customsDutyChf: 0,
      motorVehicleTaxChf: 0,
      vatBaseChf: 0,
      importVatChf: 0,
      assessmentProofFeeChf: 20,
      totalChf: 20,
    });
  });
});

describe('car import content and translations', () => {
  const question = "Quanto costa sdoganare un'auto in Svizzera?";
  const guides = [itGuide, enGuide, deGuide, frGuide];
  const calculatorLocales = [itCore, enCore, deCore, frCore];

  it('keeps rates, tax base and the move exemption aligned in all guide locales', () => {
    for (const guide of guides) {
      expect(guide['carTransfer.customs.taxDesc']).toMatch(/4\s?%/u);
      expect(guide['carTransfer.customs.taxDesc']).toMatch(/8[.,]1\s?%/u);
      expect(guide['carTransfer.customs.ivaNote']).toMatch(/destin|Bestimmungsort|destination/u);
      expect(guide['carTransfer.customs.dutyNote']).toMatch(/2024/u);
      expect(guide['carTransfer.customs.exemption1']).toMatch(/6/u);
      expect(guide['carTransfer.customs.exemption3']).toMatch(/use|usar|nutzen|utilis|usar|usare|utilizz/u);
      expect(guide['carTransfer.costs.vehicleTaxItem']).toBeTruthy();
      expect(guide['carTransfer.costs.importVatItem']).toBeTruthy();
      expect(guide['carTransfer.costs.assessmentProofAmount']).toBe('CHF 20');
      expect(guide['carTransfer.costs.noUniversalTotal']).toBeTruthy();
      expect(guide['carTransfer.faq.a4']).toMatch(/6/u);
    }
  });

  it('keeps the calculator formula and exemption conditions translated in all locales', () => {
    for (const locale of calculatorLocales) {
      expect(locale['carCost.sdoganamentoDesc']).toMatch(/4\s?%/u);
      expect(locale['carCost.sdoganamentoDesc']).toMatch(/8[.,]1\s?%/u);
      expect(locale['carCost.estimatedImportTotal']).toBeTruthy();
      expect(locale['carCost.importVatBase']).toBeTruthy();
      expect(locale['carCost.destinationCosts']).toBeTruthy();
      expect(locale['carCost.importVatBaseNote']).toMatch(/BAZG|UDSC|OFDF/u);
      expect(locale['carCost.movingEffectsConditions']).toMatch(/6/u);
      expect(locale['carCost.sdoganamentoDesc']).not.toMatch(/0\s*[-–]\s*15\s*%/u);
    }
  });

  it('removes the stale weight duty and unsupported total from localized and structured FAQs', () => {
    for (const locale of ['en', 'de', 'fr'] as const) {
      const answer = FAQ_TRANSLATIONS[question]?.[locale].a;
      expect(answer).toBeTruthy();
      expect(answer).toMatch(/4\s?%/u);
      expect(answer).toMatch(/8[.,]1\s?%/u);
      expect(answer).toMatch(/CHF 20/u);
      expect(answer).not.toMatch(/12\s*[-–]\s*15/u);
      expect(answer).not.toMatch(/1[., ]?800.*2[., ]?000/u);
    }

    type FaqSchema = {
      '@type'?: string;
      mainEntity?: Array<{ name?: string; acceptedAnswer?: { text?: string } }>;
    };
    const faq = (seoPages.carTransfer.structuredData as FaqSchema[])
      .find((schema) => schema['@type'] === 'FAQPage');
    const answer = faq?.mainEntity?.find((item) => item.name === question)?.acceptedAnswer?.text;

    expect(answer).toContain('4%');
    expect(answer).toContain('8.1%');
    expect(answer).toContain('CHF 20');
    expect(answer).not.toMatch(/12\s*[-–]\s*15/u);
    expect(answer).not.toMatch(/1[., ]?800.*2[., ]?000/u);
  });
});
