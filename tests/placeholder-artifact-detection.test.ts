// @vitest-environment node
/**
 * What counts as a program value printed where a word should be
 * (scripts/lib/placeholder-artifact.mjs), and the name an address can give.
 * The writer that applies it: tests/placeholder-artifact-guard.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  slugHasPlaceholderArtifact,
  stripPlaceholderArtifacts,
  textHasPlaceholderArtifact,
  titleFromPostingUrl,
} from '../scripts/lib/placeholder-artifact.mjs';

describe('placeholder detection stays narrow', () => {
  it.each([
    ['F[object Object]B and Events Intern', false],
    ['Website [object] Digital Platforms Assistant', false],
    ['Verkäufer NaN%', false],
    ['• undefined\n\nCompetencies', true],
    ['financial policies.undefined\n\nPeople come first', true],
  ])('flags %j', (text, prose) => {
    expect(textHasPlaceholderArtifact(text, { prose })).toBe(true);
    expect(textHasPlaceholderArtifact(stripPlaceholderArtifacts(text, { prose }), { prose })).toBe(false);
  });

  it.each([
    'Ein Arbeitsplatz mit null Toleranz für Belästigung.',
    'Responsabile Objektschutz e Object Manager',
    'The role is offered for an undefined period.',
    'Banane e nanotecnologie',
  ])('leaves %j alone', (text) => {
    expect(textHasPlaceholderArtifact(text, { prose: true })).toBe(false);
  });

  it('keeps the slug of an employer whose own name is the token', () => {
    expect(slugHasPlaceholderArtifact('contabile-nan-sa-lugano', { company: 'Nan SA' })).toBe(false);
    expect(slugHasPlaceholderArtifact('netto-null-kooperationen', null)).toBe(false);
  });
});

describe('the name the source address gives a posting', () => {
  it.each([
    ['https://x.invalid/axus/fachkraft-fur-entsorgung-recycling-wmd/15c6429b-bed1-4f22-ac1d-d8eaba462bf7', 'Fachkraft fur entsorgung recycling'],
    ['https://x.invalid/stellen/tecnico-luci-e-suono/4471', 'Tecnico luci e suono'],
  ])('reads %s', (url, title) => {
    expect(titleFromPostingUrl(url)).toBe(title);
  });

  it.each([
    'https://x.invalid/Vacancies/416/Description/1',
    'https://x.invalid/offene-stellen/c17e42b0-3e6d-4665-a2f8-bc51fb4c5fd0',
    'https://x.invalid/job/917',
    'not a url',
  ])('gives nothing for %s', (url) => {
    expect(titleFromPostingUrl(url)).toBe('');
  });
});
