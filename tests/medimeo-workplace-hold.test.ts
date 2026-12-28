// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  medimeoWorkplaceContinuityRoutes, prepareMedimeoWorkplaceHolds, restoreConfirmedMedimeoWorkplaceRows,
} from '../scripts/lib/medimeo-workplace-hold.mjs';
import { archiveRemovedJobsToSlice, readExpiredSlice } from '../scripts/lib/expired-jobs-archive.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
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

  it('releases only an observed same-canton source row after preserving every exact stored slug through normal merge', () => {
    const [held] = prepareMedimeoWorkplaceHolds([owner], { unresolved: [owner.url] });
    const fresh = {
      ...owner,
      sourceLang: 'de',
      slug: 'neu-aus-der-quelle',
      slugByLocale: { de: 'neu-aus-der-quelle' },
      title: 'Fachärztin Psychiatrie',
      description: richBody,
    };
    const release = (job: typeof fresh, evidence = { confirmed: [job], unresolved: [] as string[] }) =>
      restoreConfirmedMedimeoWorkplaceRows([held], [job], evidence)[0];
    expect(prepareMedimeoWorkplaceHolds([held], { confirmed: [fresh] })).toEqual([held]);
    expect(release(fresh, { confirmed: [], unresolved: [] })).toBe(fresh);
    expect(release(fresh, { confirmed: [fresh], unresolved: [owner.url] })).toBe(fresh);
    expect(release(fresh, { confirmed: [fresh, fresh], unresolved: [] })).toBe(fresh);
    const wrongCanton = { ...fresh, canton: 'BL' };
    expect(release(wrongCanton)).toBe(wrongCanton);
    const released = release(fresh);
    expect(released).toMatchObject({ id: owner.id, slug: owner.slug, slugByLocale: owner.slugByLocale, workplaceVerificationHold: null });
    const [merged] = mergePreserveLocaleData([held], [released]);
    expect(partitionHeldFromPublication([merged])).toEqual({ published: [merged], held: [] });
    expect(jobDetailOwnershipRouteClaimsFor(merged, { expired: false }))
      .toEqual(jobDetailOwnershipRouteClaimsFor(owner, { expired: false }));
  });

  it('archives verified previously public Medimeo paths on removal while ordinary holds remain excluded', () => {
    const [held] = prepareMedimeoWorkplaceHolds([{
      ...owner, title: 'Fachärztin Psychiatrie', location: 'Unverified locality',
      addressLocality: 'Unverified locality', postalCode: '4001',
    }], { unresolved: [owner.url] });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'medimeo-verified-retirement-'));
    try {
      expect(archiveRemovedJobsToSlice([{ ...held, employerAttributionHold: true }], 'medimeo', { dir })).toBe(0);
      expect(archiveRemovedJobsToSlice([{
        ...held, workplaceVerificationHold: { ...held.workplaceVerificationHold, routes: [] },
      }], 'medimeo', { dir })).toBe(0);
      expect(archiveRemovedJobsToSlice([held], 'medimeo', { dir })).toBe(1);
      const [archived] = readExpiredSlice('medimeo', { dir });
      expect(archived).toMatchObject({ id: owner.id, location: '', addressLocality: '' });
      expect(archived.postalCode).toBeUndefined();
      const paths = new Set(jobDetailOwnershipRouteClaimsFor(archived, { expired: true })
        .map(({ path }) => path && path.replace(/\/?$/u, '/')));
      for (const { path } of medimeoWorkplaceContinuityRoutes([held])) expect(paths.has(path)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
