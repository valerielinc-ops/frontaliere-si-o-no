import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exactVacancyPath, isExactVacancyOwnerId } from './job-canton-detail-path.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';

/**
 * The attested old addresses, by owner. A malformed file throws on purpose: it
 * is versioned and reviewed, the Worker bundles the same JSON, and no crawl
 * writes it, so tests/job-canon-redirect-map.test.ts stops the defect before the
 * merge. A route that only today's vacancies contradict is left out by
 * `planHistoricalJobRoutes` instead, without stopping the build.
 */
export function loadHistoricalJobRouteSeeds(rootDir) {
  const file = join(rootDir, 'data', 'job-historical-routes.json');
  if (!existsSync(file)) return new Map();
  const { routes } = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(routes)) throw new Error('Invalid historical job route seeds');
  const byOwner = new Map();
  const seenPaths = new Set();
  for (const entry of routes) {
    if (!entry || exactVacancyPath(entry.path).locale !== entry.locale
      || !isExactVacancyOwnerId(entry.ownerId)
      || sourcePostingUrlHref(entry.sourcePostingUrlHref) !== entry.sourcePostingUrlHref
      || seenPaths.has(entry.path)) throw new Error('Invalid or duplicate historical job route seed');
    seenPaths.add(entry.path);
    const group = byOwner.get(entry.ownerId) ?? [];
    group.push(entry);
    byOwner.set(entry.ownerId, group);
  }
  return byOwner;
}
