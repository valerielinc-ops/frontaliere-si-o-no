import { describe, expect, it } from 'vitest';
import {
  CLOUD_RUN_CALLER_REPOSITORY,
  isCloudRunCaller,
  isCrawlerCallerRepository,
} from '../scripts/lib/crawler-generation-caller.mjs';
import { validateCrawlerGenerationLedgerEntry } from '../scripts/lib/crawler-generation-ledger.mjs';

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

  it('la riga di ledger con il chiamante Cloud Run non e\' scartata per il chiamante', () => {
    const errors = (callerRepository: string) => (validateCrawlerGenerationLedgerEntry({ callerRepository } as never) as { errors: string[] }).errors;
    const read = (value: string[]) => value;
    expect(read(errors(CLOUD_RUN_CALLER_REPOSITORY))).not.toContain('invalid_caller_repository');
    expect(read(errors('cloud-run:altro/job'))).toContain('invalid_caller_repository');
  });
});
