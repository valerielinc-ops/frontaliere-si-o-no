import { describe, expect, it } from 'vitest';
import { COPY, buildTemplateIntro } from '../../build-plugins/relatedSearchClustersData';
import {
  balanceBrackets,
  capForTitle,
  clusterKeywordFromCandidate,
} from '../../build-plugins/relatedSearchClustersPlugin';
import { isJunkSearchKeyword } from '../../services/relatedSearchJunkTerms.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('related search wording', () => {
  it('counts one listing in the singular and keeps German nouns capitalised', () => {
    expect(LOCALES.map((l) => COPY[l].openCount(1))).toEqual([
      '1 offerta aperta', '1 open position', '1 offene Stelle', '1 poste ouvert',
    ]);
    expect(LOCALES.map((l) => COPY[l].openCount(12))).toEqual([
      '12 offerte aperte', '12 open positions', '12 offene Stellen', '12 postes ouverts',
    ]);
  });

  it('has no plural after a count of one in any sentence of the page', () => {
    for (const locale of LOCALES) {
      const copy = COPY[locale];
      const text = [
        copy.taglineSingular(1, 'cuoco', 'Lugano'),
        copy.taglineSingular(1, 'cuoco', null),
        copy.publicTender.h1('Lugano', 1),
        copy.publicTender.description('Lugano', 1),
        copy.publicTender.intro('Lugano', 1),
        copy.publicTender.bridgeDescription('Lugano', 1),
        copy.publicTender.bridgeBody('Lugano', 1),
        buildTemplateIntro({ locale, jobCount: 1, keyword: 'cuoco', city: 'Lugano', topCompanies: [] }),
      ].join('\n');
      expect(text, locale).not.toMatch(
        /(?<!\d)1 (offerte|annunci|jobs|listings|open positions|public employer listings|Stellen|offene Stellen|Inserate|ausgewählte|offres|annonces)(?![\p{L}])/u,
      );
    }
  });

  it('writes the French city with its accent', () => {
    const intro = buildTemplateIntro({ locale: 'fr', jobCount: 4, keyword: 'cuisinier', city: 'Lugano', topCompanies: [] });
    expect(intro).toContain('pour cuisinier à Lugano');
  });

  it.each([
    ['Senior physician (80%', 'Senior physician (80%)'],
    ['Jardinier ère (aide', 'Jardinier ère (aide)'],
    ['Infirmier ( Hôpital de La Tour', 'Infirmier Hôpital de La Tour'],
    ['Infirmier (', 'Infirmier'],
    ['Infirmière diplômée a)', 'Infirmière diplômée'],
    ['Addetto vendite (part time)', 'Addetto vendite (part time)'],
    ['C (80%) a)', 'C (80%)'],
    ['Pflegefachperson (HF) 80%) Bern', 'Pflegefachperson (HF) 80% Bern'],
    ['Cuoco) (stagione', 'Cuoco (stagione)'],
    ['Verkäufer (m/w (80%', 'Verkäufer (m/w (80%))'],
    ['Role (80% [remote)', 'Role (80% [remote])'],
    ['Role [80% (remote]', 'Role [80% (remote)]'],
    ['Role (80% [remote', 'Role (80% [remote])'],
    ['Role (80% [ )', 'Role (80% )'],
    ['Role (team [A])', 'Role (team [A])'],
    ['Role (team] 80%)', 'Role (team 80%)'],
    ['Data Center Technician', 'Data Center Technician'],
  ])('shows balanced brackets: %s', (raw, shown) => {
    expect(balanceBrackets(raw)).toBe(shown);
  });

  it('applies it to the keyword of a harvested candidate', () => {
    const candidate = {
      slug: 'search-senior-physician-80', locale: 'en', jobCount: 16,
      sampleTerms: ['Senior physician (80%'], editorialCollision: null,
    } as Parameters<typeof clusterKeywordFromCandidate>[0];
    expect(clusterKeywordFromCandidate(candidate)?.keyword).toBe('Senior physician (80%)');
  });

  it('never leaves a shortened title inside a bracket', () => {
    const long = 'Software Engineer (Python, Go, Kubernetes and distributed systems) in Zürich';
    expect(capForTitle(long, 46)).toBe('Software Engineer');
    expect(capForTitle(long, 70)).toBe('Software Engineer (Python, Go, Kubernetes and distributed systems)');
  });

  it('treats a CSS class fragment as noise', () => {
    expect(isJunkSearchKeyword('&]:pt')).toBe(true);
    expect(isJunkSearchKeyword('&]:pt Frutiger AG')).toBe(true);
    expect(isJunkSearchKeyword('[&_li]:pt manager')).toBe(true);
    expect(isJunkSearchKeyword('pt manager')).toBe(false);
    expect(isJunkSearchKeyword('Software Engineer [AWS]: Cloud')).toBe(false);
  });
});
