import { describe, expect, it } from 'vitest';
import {
  CLOUD_RUN_CALLER_REPOSITORY,
  isCloudRunCaller,
  isCrawlerCallerRepository,
} from '../scripts/lib/crawler-generation-ledger.mjs';
import { createCrawlerGenerationLedgerEntry, validateCrawlerGenerationLedgerEntry } from '../scripts/lib/crawler-generation-ledger.mjs';

describe('chiamante cloud-run delle generazioni crawler', () => {
  it('accetta owner/repo e il chiamante Cloud Run, nient\'altro', () => {
    expect(isCrawlerCallerRepository('valerielinc-ops/frontaliere-si-o-no')).toBe(true);
    expect(isCrawlerCallerRepository(CLOUD_RUN_CALLER_REPOSITORY)).toBe(true);
    expect(isCloudRunCaller(CLOUD_RUN_CALLER_REPOSITORY)).toBe(true);
    for (const bad of ['', null, undefined, 'cloud-run:altro/job', 'cloud-run:frontaliere-ticino/crawler-wave/x', 'a b/c', 'solo']) {
      expect(isCrawlerCallerRepository(bad as string)).toBe(false);
    }
    expect(isCloudRunCaller('valerielinc-ops/frontaliere-si-o-no')).toBe(false);
  });

  it('la riga di ledger con il chiamante Cloud Run e\' valida, con un altro chiamante no', () => {
    const manifest = (callerRepository: string) => ({
      group: '07',
      generationToken: '1797236113-1',
      callerRepository,
      callerRunId: '1797236113',
      callerRunAttempt: 1,
      checkedAt: '2026-12-14T21:00:00.000Z',
      remote: { commit: 'a'.repeat(40) },
      digest: `sha256:${'b'.repeat(64)}`,
      valid: true,
      reasons: [],
      expectedCrawlerIds: ['acme'],
    });
    const ok = validateCrawlerGenerationLedgerEntry(createCrawlerGenerationLedgerEntry(manifest(CLOUD_RUN_CALLER_REPOSITORY)) as never);
    expect(ok).toMatchObject({ valid: true });
    const bad = validateCrawlerGenerationLedgerEntry(createCrawlerGenerationLedgerEntry(manifest('cloud-run:altro/job')) as never);
    expect(bad).toMatchObject({ valid: false });
    expect((bad as { errors: string[] }).errors).toContain('invalid_caller_repository');
  });
});
