#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mergeHistoricalJobRoutes } from './lib/job-canton-relocation-plan.mjs';
import { activeJobPersistedSlugForLocale } from './lib/active-job-route-slug.mjs';
import { exactVacancyPath } from './lib/job-canon-exact-vacancy-paths.mjs';

const [historicalRef = 'dfe11149d85^', currentRef = 'dfe11149d85'] = process.argv.slice(2);
const file = 'data/jobs/by-crawler/jysk.json';
const at = ref => JSON.parse(execFileSync('git', ['show', ref + ':' + file], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })).jobs;
const moves = JSON.parse(readFileSync('data/job-canton-relocations.json', 'utf8'));
const historical = at(historicalRef);
const current = at(currentRef);
const routes = [];
for (const { ownerId, sourcePostingUrl, fromCanton, toCanton, sources } of moves) {
  const before = historical.filter(job => job.id === ownerId && job.url === sourcePostingUrl && job.canton === fromCanton);
  const after = current.filter(job => job.id === ownerId && job.url === sourcePostingUrl && job.canton === toCanton);
  if (before.length !== 1 || after.length !== 1) throw new Error('Inconsistent native posting: ' + ownerId);
  const expected = new Set(sources.map(({ path }) => path));
  const paths = mergeHistoricalJobRoutes(before[0], after[0]);
  if (paths?.length !== expected.size || paths.some(({ path }) => !expected.has(path))) {
    throw new Error('Historical census disagrees with relocation evidence: ' + ownerId);
  }
  routes.push(...paths.filter(({ locale, path }) => exactVacancyPath(path).slug !== activeJobPersistedSlugForLocale(before[0], locale)));
}
if (moves.length !== 4 || routes.length !== 28 || new Set(routes.map(({ path }) => path)).size !== 28) {
  throw new Error('Expected 28 variants for four Limmattal postings');
}
const result = { provenance: { file, historicalRef, currentRef }, routes };
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
