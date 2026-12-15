import { describe, expect, it } from 'vitest';
import {
  countryCodeOfLabel,
  formatInternationalPhone,
  formatPhoneForField,
  normalizePhone,
  phoneCountryCode,
  phoneCountryLabel,
  phoneDialCode,
  phoneNationalPart,
} from '../functions/src/lib/phoneNormalization.js';
import { candidateAnswerForField, questionTopic } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { numericInputValue, searchHolds } from '../scripts/assisted-application/lib/portal/fill.mjs';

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
