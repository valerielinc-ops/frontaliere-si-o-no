import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { processSlice } from '../scripts/backfill-expired-from-history.mjs';

describe('Identità delle schede scadute', () => {
  it.each([
    { name: 'senza ID e stessa sede', legacyId: undefined, location: 'Chiasso', merged: true },
    { name: 'senza ID presente solo nella storia', legacyId: undefined, location: 'Chiasso', merged: true, historical: true },
    { name: 'con ID diverso', legacyId: 'acme-old', location: 'Chiasso', merged: false },
    { name: 'senza ID e sede diversa', legacyId: undefined, location: 'Mendrisio', merged: false },
    { name: 'senza ID e rotte diverse', legacyId: undefined, location: 'Chiasso', merged: false, differentRoutes: true },
  ])('verifica la deduplicazione dell’archivio: $name', ({ legacyId, location, merged, historical, differentRoutes }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'backfill-legacy-owner-'));
    const activePath = path.join(root, 'data/jobs/by-crawler/acme.json');
    const expiredPath = path.join(root, 'data/jobs/expired/by-crawler/acme.json');
    const git = (args: string[]) => execFileSync('git', args, {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    });
    const now = Date.now();
    const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
    try {
      mkdirSync(path.dirname(activePath), { recursive: true });
      mkdirSync(path.dirname(expiredPath), { recursive: true });
      git(['init', '-q', '-b', 'main']);
      const slug = 'gestore-immobiliare-chiasso';
      const identified = {
        id: 'acme-9', slug, title: 'Posting 9', companyKey: 'acme',
        location: 'Chiasso', canton: 'TI', firstSeenAt: daysAgo(35), expiredAt: daysAgo(30),
        slugByLocale: { it: slug, en: 'property-manager-chiasso', de: 'immobilienverwalter-chiasso', fr: 'gestionnaire-immobilier-chiasso' },
      };
      const legacy = {
        ...identified,
        id: legacyId,
        sourceIdentity: undefined,
        title: '  POSTING   9 ',
        location,
        previousSlugs: differentRoutes ? ['gestore-immobiliare'] : undefined,
        firstSeenAt: daysAgo(60),
        expiredAt: daysAgo(50),
      };
      writeFileSync(activePath, '[]');
      writeFileSync(expiredPath, JSON.stringify([identified, legacy]));
      git(['add', '-A']);
      git(['commit', '-qm', 'archivio iniziale']);
      if (historical) {
        writeFileSync(expiredPath, JSON.stringify([identified]));
        git(['commit', '-qam', 'archivio corrente']);
      }
      const before = readFileSync(expiredPath, 'utf8');

      const result = processSlice('acme.json', { rootDir: root, includeRouteSnapshots: true });

      expect(result).toMatchObject({ lost: 0, lostJobs: 0 });
      if (merged) {
        expect(result).toMatchObject({ ambiguousRoutes: 0, refusedRoutes: 0, ownerChanged: 0 });
        const archive = JSON.parse(readFileSync(expiredPath, 'utf8'));
        expect(archive).toHaveLength(1);
        expect(archive[0]).toMatchObject({ id: 'acme-9', firstSeenAt: daysAgo(60) });
        expect(result?.routesAfter?.map((route) => route.routeKey))
          .toEqual(result?.routesBefore?.map((route) => route.routeKey));
      } else {
        expect(result?.ambiguousRoutes).toBeGreaterThan(0);
        expect(readFileSync(expiredPath, 'utf8')).toBe(before);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
