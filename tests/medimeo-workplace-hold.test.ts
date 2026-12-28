// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  isMedimeoWorkplaceContinuityHtml, medimeoWorkplaceContinuityRoutes, prepareMedimeoWorkplaceHolds,
} from '../scripts/lib/medimeo-workplace-hold.mjs';
import { isExactMedimeoDirectDetail, medimeoUnresolvedWorkplaceUrl } from '../scripts/lib/medimeo-job-parser.mjs';
import {
  canPublishIgnoringTranslationHold, partitionHeldFromPublication,
} from '../scripts/lib/translation-publication-hold.mjs';

const owner = {
  id: 'medimeo-edd2b251dd18',
  url: 'https://medimeo.ch/job/oberaerztin-oberarzt-psychiatrie-privatklinik-80-100-eine-neue-klinik-von-anfang-an-mitpraegen-3858/',
  companyKey: 'medimeo',
  slug: 'psychiatrie-vakanz',
  slugByLocale: { it: 'psichiatria', en: 'psychiatry', de: 'psychiatrie', fr: 'psychiatrie-fr' },
  canton: 'BS',
};
const competing = { ...owner, id: 'medimeo-6d9e16488b36', url: 'https://medimeo.ch/job/3869/', canton: 'NE' };
const richBody = 'Die Klinik sucht eine erfahrene medizinische Fachperson. Sie begleiten die Patientinnen und Patienten im ambulanten und stationären Alltag, beraten Familien und arbeiten eng mit den Fachpersonen aus Pflege und Therapie zusammen. Sie dokumentieren den Verlauf, planen Weiterbildungen und unterstützen das Team bei der Einarbeitung. Die Klinik bietet regelmässige Supervision und faire Arbeitsbedingungen.';
const detail = { description: richBody, unresolvedDeclaredWorkplace: true, workplaceEvidenceUrl: owner.url };

describe('Medimeo workplace verification hold', () => {
  it('requires the same successful detail identity and sufficient source body', () => {
    const direct = { ok: true, status: 200, url: owner.url };
    expect(isExactMedimeoDirectDetail(direct, owner.url)).toBe(true);
    expect(isExactMedimeoDirectDetail({ ...direct, proxiedBy: 'jina' }, owner.url)).toBe(false);
    expect(isExactMedimeoDirectDetail({ ...direct, status: 403 }, owner.url)).toBe(false);
    expect(isExactMedimeoDirectDetail({ ...direct, url: competing.url }, owner.url)).toBe(false);
    expect(medimeoUnresolvedWorkplaceUrl({ row: owner, detail })).toBe(owner.url);
    expect(medimeoUnresolvedWorkplaceUrl({ row: owner, detail: { ...detail, description: 'Bewerben' } })).toBeNull();
    expect(medimeoUnresolvedWorkplaceUrl({ row: owner, detail: { ...detail, workplaceEvidenceUrl: competing.url } })).toBeNull();
    expect(medimeoUnresolvedWorkplaceUrl({ row: owner, detail, decision: { explicitlyForeign: true } })).toBeNull();
  });

  it('keeps one exact prior owner and its routes while excluding it from publication and translation override', () => {
    const rows = prepareMedimeoWorkplaceHolds([owner, competing], { unresolved: [owner.url, competing.url] });
    expect(rows[1]).toBe(competing);
    expect(partitionHeldFromPublication(rows)).toEqual({ published: [competing], held: [rows[0]] });
    expect(rows.filter(canPublishIgnoringTranslationHold)).toEqual([competing]);
    const routes = medimeoWorkplaceContinuityRoutes(rows);
    expect(new Set(routes.map(({ locale }) => locale))).toEqual(new Set(['it', 'en', 'de', 'fr']));
    expect(routes.every((route) => route.ownerId === owner.id && route.sourceUrl === owner.url)).toBe(true);
    expect(() => medimeoWorkplaceContinuityRoutes([rows[0], { ...owner, id: 'duplicate-id' }]))
      .toThrow('ambiguous posting ownership');
  });

  it('requires exact positive evidence and a matching existing route set before release', () => {
    const [held] = prepareMedimeoWorkplaceHolds([owner], { unresolved: [owner.url] });
    expect(prepareMedimeoWorkplaceHolds([held])).toEqual([held]);
    expect(prepareMedimeoWorkplaceHolds([held], { confirmed: [{ ...owner, canton: 'BL' }] })).toEqual([held]);
    expect(prepareMedimeoWorkplaceHolds([held], { confirmed: [{ ...owner, id: 'other' }] })).toEqual([held]);
    expect(prepareMedimeoWorkplaceHolds([held], { confirmed: [{ ...owner, slug: 'different-slug' }] })).toEqual([held]);
    expect(prepareMedimeoWorkplaceHolds([held], { confirmed: [owner] })).toEqual([owner]);
  });

  it('recognises only the neutral exact owner page for fast-publish parity', () => {
    const [held] = prepareMedimeoWorkplaceHolds([owner], { unresolved: [owner.url] });
    const [route] = medimeoWorkplaceContinuityRoutes([held]);
    const page = `<meta name=robots content=noindex,follow><link rel=canonical href="https://frontaliereticino.ch${route.path}"><main data-workplace-hold-owner="${owner.id}"><a href="${owner.url}">Offizielle Stelle</a></main>`;
    expect(isMedimeoWorkplaceContinuityHtml(page, route)).toBe(true);
    expect(isMedimeoWorkplaceContinuityHtml(page + '{"@type":"JobPosting"}', route)).toBe(false);
    expect(isMedimeoWorkplaceContinuityHtml(page, { ...route, ownerId: competing.id })).toBe(false);
  });
});
