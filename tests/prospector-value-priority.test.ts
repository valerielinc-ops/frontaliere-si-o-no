import { describe, expect, it } from 'vitest';
import { candidateValue } from '../scripts/lib/prospector/coverage-priority.mjs';
import { selectForPromotion } from '../scripts/lib/prospector/promotion-gate.mjs';
import { CURRENT_QUALITY_CONTRACT_VERSION } from '../scripts/lib/prospector/quality-contract.mjs';
import { prioritizeSynthesisCandidates } from '../scripts/lib/prospector/synthesis-schedule.mjs';
import { prioritizeTraceCandidates } from '../scripts/lib/prospector/trace-priority.mjs';
import { prioritizeValidationSpecs } from '../scripts/lib/prospector/validation-schedule.mjs';

const now = Date.now();
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

function candidate(key: string, canton: string, count: number, age = 0) {
  return { key, canton, vacancyCount: count, firstSeenAt: daysAgo(age), domain: `${key}.test` };
}

function graded(key: string, canton: string, count: number, days = 2) {
  const qualityContractVersion = CURRENT_QUALITY_CONTRACT_VERSION;
  return {
    ...candidate(key, canton, count),
    status: 'promoted',
    crawlerKey: key,
    qualityContractVersion,
    validationHistory: Array.from({ length: days }, (_, index) => ({
      at: daysAgo(days - index),
      score: 0.97,
      verdict: 'good',
      qualityContractVersion,
      sampled: 4,
      reachableRate: 1,
      titleMatchRate: 1,
      contentfulRate: 1,
      locationSourceRate: 1,
      distinctRate: 1,
      jobLikeRate: 1,
      jobLikeEvidenceRate: 1,
      employerIdentityRate: 1,
      logoFound: true,
      vacancyCount: 6,
    })),
  };
}

describe('prospector value priority', () => {
  it('counts overlapping inventory once and attributes freshness to its evidence', () => {
    const mixed = {
      ...candidate('mixed', 'TI', 6),
      platform: 'example.test',
      adCount: 8,
      sourceSeenAt: { seco: daysAgo(91), 'tenant:example.test': daysAgo(2) },
    };
    expect(candidateValue(mixed, now)).toMatchObject({
      score: 20, count: 8, freshness: 0.5, freshnessEvidence: 'source_observation', sourceWeight: 1,
    });
    expect(candidateValue({ ...mixed, lastJobPostedAt: daysAgo(1) }, now))
      .toMatchObject({ score: 50, freshnessEvidence: 'posted' });
    expect(candidateValue({ canton: 'GR', vacancyCount: '6', lastJobPostedAt: daysAgo(-1), updatedAt: daysAgo(0) }, now))
      .toMatchObject({ score: 24, freshness: 1, freshnessEvidence: 'unknown' });
    expect(candidateValue({ canton: 'TI', vacancyCount: '6.5', adCount: -1 }, now).score).toBe(0);
    expect(candidateValue({ canton: 'TI', adCount: 100 }, now).score).toBe(0);
    expect(candidateValue({ canton: 'TI', adCount: 8, sources: ['seco'] }, now))
      .toMatchObject({ score: 40, freshness: 1, freshnessEvidence: 'unknown' });
  });

  it('uses demand in TRACE and SYNTH while preserving the oldest synthesis slot', () => {
    const low = candidate('low', 'TI', 1, 9);
    const other = candidate('other', 'TI', 2, 7);
    const high = { ...candidate('high', 'TI', 0), adCount: 8, sources: ['seco'] };
    expect(prioritizeTraceCandidates([low, other, high], 2, now).map(({ key }) => key))
      .toEqual(['high', 'other']);
    expect(prioritizeSynthesisCandidates([low, other, high], 2, now).map(({ key }) => key))
      .toEqual(['low', 'high']);
  });

  it('counts preselected synthesis recovery towards both total slots and geographic quota', () => {
    const rekey = candidate('rekey', 'TI', 0);
    const family = candidate('family', 'ZH', 0);
    const legacy = candidate('legacy', 'TI', 0);
    const frontier = candidate('frontier', 'TI', 10);
    const rest = candidate('rest', 'ZH', 100);
    expect(prioritizeSynthesisCandidates([frontier, rest], 4, now, [rekey, family, legacy]))
      .toEqual([frontier]);
    expect(prioritizeSynthesisCandidates([frontier, rest], 3, now, [rekey, family, legacy]))
      .toEqual([]);
  });

  it('counts second-day seats in the total validation quota and fills when a pool is exhausted', () => {
    const secondDay = Array.from({ length: 3 }, (_, i) => graded(`second-${i}`, 'TI', 2, 1));
    const frontier = Array.from({ length: 10 }, (_, i) => candidate(`ti-${i}`, 'TI', i + 1));
    const rest = Array.from({ length: 4 }, (_, i) => candidate(`zh-${i}`, 'ZH', i + 1));
    const select = (pool: unknown[]) => prioritizeValidationSpecs(pool, (item) => item, { limit: 6, date: now });
    const ranked = select([...secondDay, ...frontier, ...rest]);
    expect(ranked.slice(0, 2).map(({ key }) => key)).toEqual(['second-0', 'second-1']);
    expect(ranked.filter(({ canton }) => canton === 'ZH').map(({ key }) => key)).toEqual(['zh-3', 'zh-2']);
    expect(ranked).toHaveLength(6);
    expect(select([...secondDay, ...frontier])).toHaveLength(6);
  });

  it('ranks eligible promotions, preserves the two-day gate and reserves two seats of six', () => {
    const frontier = Array.from({ length: 8 }, (_, i) => graded(`ti-${i}`, 'TI', i + 1));
    const rest = Array.from({ length: 5 }, (_, i) => graded(`zh-${i}`, 'ZH', i + 1));
    const waiting = graded('waiting', 'TI', 100, 1);
    const result = selectForPromotion([...frontier, ...rest, waiting], {}, { maxPerRun: 6 });
    expect(result.blocked.map(({ candidate }) => candidate.key)).toEqual(['waiting']);
    expect(result.promotable.map(({ key }) => key)).toEqual(['ti-7', 'ti-6', 'ti-5', 'ti-4', 'zh-4', 'zh-3']);
    expect(result.capped).toBe(7);
  });
});
