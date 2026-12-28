import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const CORPUS_OBSERVER_FILES = [
  {
    source: 'observers/generator/tests/crawler-cross-repo-artifacts.test.mjs',
    target: 'generator/tests/crawler-cross-repo-artifacts.test.mjs',
  },
  {
    source: 'observers/workflows/crawler-generation-observer-shadow.yml',
    target: '.github/workflows/crawler-generation-observer-shadow.yml',
  },
  {
    source: 'observers/scripts/crawler-generation-observer-selector.mjs',
    target: 'scripts/ci/crawler-generation-observer-selector.mjs',
  },
  {
    source: 'observers/scripts/lib/canonical-json-digest.mjs',
    target: 'scripts/ci/lib/canonical-json-digest.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-observer-report.mjs',
    target: 'scripts/ci/lib/crawler-generation-observer-report.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-group-ids.mjs',
    target: 'scripts/ci/lib/crawler-generation-group-ids.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-token.mjs',
    target: 'scripts/ci/lib/crawler-generation-token.mjs',
  },
  {
    source: 'observers/scripts/lib/github-actions-read-client.mjs',
    target: 'scripts/ci/lib/github-actions-read-client.mjs',
  },
];

/** Read the complete declared observer export and prove its exact bytes. */
export function readVerifiedCrawlerObservers(sourceDir, contract) {
  const observers = contract?.observers;
  if (!Array.isArray(observers) || observers.length !== CORPUS_OBSERVER_FILES.length) {
    throw new Error('crawler transport contract must name exactly the dedicated observers');
  }
  return new Map(CORPUS_OBSERVER_FILES.map(({ source, target }, index) => {
    const entry = observers[index];
    if (entry?.source !== source || entry.target !== target || Object.keys(entry).length !== 3) {
      throw new Error('crawler transport contract must name exactly the dedicated observers');
    }
    const file = path.join(sourceDir, source);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`required crawler transport input missing: ${file}`);
    }
    const content = fs.readFileSync(file);
    const hash = createHash('sha256').update(content).digest('hex');
    if (entry.sha256 !== hash) {
      throw new Error(`${source}: content does not match transport contract`);
    }
    return [target, content];
  }));
}
