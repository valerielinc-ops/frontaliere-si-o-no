import { describe, expect, it } from 'vitest';
import {
  countryCodeOfLabel,
  formatInternationalPhone,
  formatPhoneForField,
  normalizePhone,
  phoneCountryCode,
  phoneCountryLabel,
  phoneDialCode,
  phoneFieldRequiresDigitsOnly,
  phoneNationalPart,
} from '../functions/src/lib/phoneNormalization.js';
import { candidateAnswerForField, guardPlan, questionTopic } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { applyActions, numericInputValue, phoneCountryOptionLabel, searchHolds } from '../scripts/assisted-application/lib/portal/fill.mjs';

describe('canonical phone normalisation', () => {
  it('normalises and formats an Italian number without changing its country', () => {
    expect(normalizePhone('+39 324 0753275')).toBe('+393240753275');
    expect(formatInternationalPhone('+39 324 0753275')).toBe('+39 324 0753275');
    expect(formatPhoneForField('+39 324 0753275', { countryPrefix: '+39', separateCountryCode: true })).toBe('324 0753275');
    expect(phoneCountryLabel('+39 324 0753275', 'de')).toBe('Italien');
  });

  it('recognises translated country options and does not guess a country for a national number', () => {
    expect(countryCodeOfLabel('Schweiz (CH)')).toBe('CH');
    expect(countryCodeOfLabel('Land/Region des Wohnorts: Italien')).toBe('IT');
    expect(countryCodeOfLabel('324 0753275')).toBe('');
    expect(countryCodeOfLabel('Option 1')).toBe('');
  });

  it('supports extended ITU calling codes and strips domestic trunk zero only where ITU rules require it', () => {
    expect(phoneCountryCode('+48 501 234 567')).toBe('PL');
    expect(phoneDialCode('+48 501 234 567')).toBe('48');
    expect(phoneCountryCode('+1 415 555 0199')).toBe('US');
    expect(countryCodeOfLabel('Polonia (+48)')).toBe('PL');
    expect(countryCodeOfLabel('Stati Uniti (+1)')).toBe('US');

    expect(phoneNationalPart('079 123 45 67', '+41')).toBe('791234567');
    expect(formatPhoneForField('079 123 45 67', { countryPrefix: '+41', separateCountryCode: true })).toBe('79 123 45 67');
    expect(phoneNationalPart('+39 02 1234567', '+39')).toBe('021234567');
    expect(phoneNationalPart('+34 617 865 489', '+34')).toBe('617865489');
  });
});

describe('Workday Italian phone code search and combobox helpers (ported from freehire)', () => {
  it('classifies Prefisso internazionale as phone_country and plans +34 search query', () => {
    expect(questionTopic('Prefisso internazionale *')).toBe('phone_country');
    expect(questionTopic('Como você conheceu esta vaga?')).toBe('referral_source');
    const answer = candidateAnswerForField(
      { identity: { email: 'a@b.test', firstName: 'A', lastName: 'B', phone: '+34617865489' }, profile: {}, answers: {} },
      { id: 'f1', label: 'Prefisso internazionale *', kind: 'text', search: true, required: true, options: [] },
    );
    expect(answer).toEqual({ value: '+34', source: 'identity' });
  });

  it('matches dial code boundaries in searchHolds and extracts bare numeric figures', () => {
    expect(searchHolds('United States (+1)', '+1')).toBe(true);
    expect(searchHolds('Bahamas (+1242)', '+1')).toBe(false);
    expect(searchHolds('Spagna (+34)', '+34')).toBe(true);
    expect(numericInputValue('5000 USD/month')).toBe('5000');
    expect(numericInputValue('60k')).toBe('60000');
    expect(numericInputValue('€60,000')).toBe('60000');
    expect(numericInputValue('CHF 80’000')).toBe('80000');
    expect(numericInputValue("CHF 80'000.50")).toBe('80000.5');
  });
});

describe('digits-only phone formatting and validation error recovery', () => {
  it('strips formatting spaces when digitsOnly is enabled without breaking default formatting', () => {
    expect(formatPhoneForField('+39 340 1234567', { countryPrefix: '+39', separateCountryCode: true })).toBe('340 1234567');
    expect(formatPhoneForField('+39 340 1234567', { countryPrefix: '+39', separateCountryCode: true, digitsOnly: true })).toBe('3401234567');
    expect(formatPhoneForField('079 123 45 67', { countryPrefix: '+41', separateCountryCode: true, digitsOnly: true })).toBe('791234567');
    expect(formatPhoneForField('+39 340 1234567', { digitsOnly: true })).toBe('393401234567');
  });

  it('detects numeric-only requirements from DOM constraints and multilingual validation errors', () => {
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', inputType: 'number', label: 'Phone' })).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', inputMode: 'numeric', label: 'Phone' })).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', pattern: '^\\d+$', label: 'Phone' })).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', pattern: '^\\d\\d+$', label: 'Phone' })).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', pattern: '^[+0-9\\s-]+$', label: 'Phone' })).toBe(false);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: '*N° di telefono', value: '340 1234567' }, [
      '*N° di telefono Per favore inserisci solo valori numerici',
    ])).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: '*Phone number', value: '79 123 45 67' }, [
      'Must be numeric',
    ])).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: 'Telefonnummer', invalid: true }, [
      'Bitte nur Ziffern eingeben',
    ])).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: 'Téléphone', invalid: true }, [
      'Valeurs numériques',
    ])).toBe(true);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: 'Phone', value: '340 1234567' }, [
      'Age must be numeric',
    ])).toBe(false);
    expect(phoneFieldRequiresDigitsOnly({ kind: 'text', label: '*N° di telefono', value: '340 1234567' }, [])).toBe(false);
  });

  it('keeps phone digits recovery active in guardPlan and applies bare digits + blur in applyActions', async () => {
    const fields = [
      { id: 'f7', kind: 'text', inputType: 'text', label: '*Prefisso telefonico', value: '+39', required: true },
      { id: 'f8', kind: 'text', inputType: 'text', label: '*N° di telefono', value: '340 1234567', required: true },
    ];
    const candidate = {
      identity: { email: 'a@b.test', firstName: 'Mario', lastName: 'Rossi', phone: '+39 340 1234567' },
      profile: {},
      answers: {},
    };
    const errs = ['*N° di telefono Per favore inserisci solo valori numerici'];
    const plan = guardPlan({
      actions: [{ fieldId: 'f8', action: 'skip', value: '', document: 'none', source: 'identity', evidence: '' }],
      missingRequired: [],
    }, fields, candidate, { errors: errs });
    expect(plan.actions).toContainEqual(
      expect.objectContaining({ fieldId: 'f8', action: 'fill', source: 'identity' }),
    );

    let filledValue = '';
    let blurred = false;
    const fakeLocator = {
      first() { return this; },
      allInnerTexts: async () => [],
      async fill(val) { filledValue = val; },
      async inputValue() { return filledValue; },
      async blur() { blurred = true; },
    };
    const fakeFrame = { locator: () => fakeLocator };
    const fakePage = {
      frames: () => [fakeFrame],
      mainFrame: () => fakeFrame,
      waitForTimeout: async () => {},
      locator: () => fakeLocator,
    };

    const results = await applyActions(fakePage as any, fields, plan.actions, {}, { pause: async () => {}, errors: errs });
    expect(results).toEqual([{ fieldId: 'f8', ok: true }]);
    expect(filledValue).toBe('3401234567');
    expect(blurred).toBe(true);
  });

  it('never false-matches substring ISO tokens like CH in French Guiana or Frankreich and plans companion optional phone prefix', () => {
    expect(countryCodeOfLabel('CH (41)')).toBe('CH');
    expect(countryCodeOfLabel('US (1)')).toBe('US');
    expect(countryCodeOfLabel('French Guiana (+594)')).toBe('');
    expect(countryCodeOfLabel('Französisch-Guayana (+594)')).toBe('');
    expect(countryCodeOfLabel('Frankreich (+33)')).toBe('FR');
    expect(countryCodeOfLabel('Canada (+1)')).toBe('CA');
    expect(countryCodeOfLabel('United States (+1)')).toBe('US');

    expect(phoneCountryOptionLabel('+33 6 12 34 56 78', [
      'French Guiana (+594)',
      'France (+33)',
      'Switzerland (+41)',
    ])).toBe('France (+33)');
    expect(phoneCountryOptionLabel('+33 6 12 34 56 78', [
      'Französisch-Guayana (+594)',
      'Frankreich (+33)',
      'Schweiz (+41)',
    ])).toBe('Frankreich (+33)');

    const splitFields = [
      { id: 'f7', name: 'phonePrefix', label: 'phonePrefix', kind: 'select', required: false, section: 'Contact', options: ['Französisch-Guayana (+594)', 'Frankreich (+33)', 'Schweiz (+41)'] },
      { id: 'f8', name: 'phone', label: 'phone', kind: 'text', required: false, section: 'Contact' },
    ];
    const plan = guardPlan({ actions: [], missingRequired: [] }, splitFields, {
      identity: { email: 'a@b.test', firstName: 'Alex', lastName: 'Test', phone: '+33 6 12 34 56 78' },
      profile: {},
      answers: {},
    });
    expect(plan.actions).toEqual([
      expect.objectContaining({ fieldId: 'f7', action: 'select', value: 'Frankreich (+33)', source: 'identity' }),
      expect.objectContaining({ fieldId: 'f8', action: 'fill', source: 'identity' }),
    ]);
  });
});
