// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dedupHeuristicKey, mergeAndDeduplicate } from '../scripts/lib/dedicated-crawler-common.mjs';

// #23363: two openings with one title and one text under two Arca24 ids were
// merged into one, and the source-coverage check failed the crawler.
const posting = (id: number, language = 'it') => ({
  title: 'Junior Internal Auditor',
  company: 'Banca di Prova SA',
  location: 'Lugano',
  canton: 'TI',
  contract: 'full-time',
  url: `https://careers.banca-di-prova.ch/job/view-job.php?id=${id}-junior-internal-auditor&language=${language}`,
  description: 'Il revisore interno junior verifica i processi della banca, prepara le note di lavoro e segue con il responsabile le azioni concordate con i servizi controllati.',
});

describe('Arca24 postings in the dedup pass', () => {
  it('keeps two ids apart and reads one id the same in every language', () => {
    expect(dedupHeuristicKey(posting(32))).not.toBe(dedupHeuristicKey(posting(33)));
    expect(dedupHeuristicKey(posting(32, 'de'))).toBe(dedupHeuristicKey(posting(32)));
  });

  afterEach(() => vi.unstubAllEnvs());

  it('keeps both openings through the merge', () => {
    // the merge saves the slug registry: never the tracked one
    vi.stubEnv('SLUG_REGISTRY_PATH_OVERRIDE', path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arca24-')), 'registry.json'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = mergeAndDeduplicate([], [posting(32), posting(33)], { minQualityScore: 0, minDescriptionChars: 0 });
    expect(result.merged).toHaveLength(2);
  });
});
