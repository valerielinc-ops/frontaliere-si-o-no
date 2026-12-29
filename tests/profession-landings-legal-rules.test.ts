import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emitProfessionLandingPages } from '../build-plugins/professionLandingsPlugin';
import { _resetProfessionJobsAggregateCache } from '../build-plugins/professionJobsAggregate';
import { buildProfessionLandingPath, PROFESSION_LOCALES } from '../build-plugins/professionLandingsData';
import { SECO_AGREEMENTS_URL } from '../build-plugins/shared/professionReferences';
import { professionSalarySource } from '../build-plugins/shared/professionSalarySource';

const priorityProfessions = ['educatore', 'autista', 'muratore', 'elettricista'] as const;
const tempRoots: string[] = [];

const ruleMarkers = {
  educatore: {
    it: 'cantonale eterogenea',
    en: 'heterogeneous cantonal regulation',
    de: 'heterogener kantonaler Reglementierung',
    fr: 'réglementation cantonale hétérogène',
  },
  autista: {
    it: 'OAut, RS 741.521',
    en: 'OAut, SR 741.521',
    de: 'OAut, SR 741.521',
    fr: 'OAut, RS 741.521',
  },
  muratore: {
    it: 'maggio 2025',
    en: 'May 2025',
    de: 'Mai 2025',
    fr: 'mai 2025',
  },
  elettricista: {
    it: 'ESTI',
    en: 'ESTI',
    de: 'ESTI',
    fr: 'ESTI',
  },
} as const;

function countVisibleWords(html: string): number {
  const text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, ' ')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return text ? text.split(' ').length : 0;
}

afterEach(() => {
  _resetProfessionJobsAggregateCache();
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe('fonti e perimetro delle regole nelle landing professionali', () => {
  it('emette le quattro professioni prioritarie in tutte le lingue senza assottigliare le pagine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'profession-legal-rules-'));
    tempRoots.push(root);
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'data', 'jobs.json'), '[]', 'utf8');
    writeFileSync(join(root, 'data', 'expired-jobs.json'), '[]', 'utf8');

    const result = await emitProfessionLandingPages({
      rootDir: root,
      distDir: join(root, 'dist'),
      now: Date.now(),
    });

    for (const id of priorityProfessions) {
      for (const locale of PROFESSION_LOCALES) {
        const landingPath = buildProfessionLandingPath(locale, id);
        expect(result.emittedPaths).toContain(landingPath);

        const html = readFileSync(join(root, 'dist', landingPath, 'index.html'), 'utf8');
        expect(countVisibleWords(html), `${locale}/${id} should remain indexable`).toBeGreaterThanOrEqual(50);
        expect(html).toContain(ruleMarkers[id][locale]);
        expect(html).toContain(SECO_AGREEMENTS_URL[locale]);

        const salary = professionSalarySource(locale, id);
        expect(html).toContain(String(salary.year));
        expect(html).toContain(salary.sourceUrl);
      }
    }

    const driverPath = buildProfessionLandingPath('it', 'autista');
    const driverHtml = readFileSync(join(root, 'dist', driverPath, 'index.html'), 'utf8');
    expect(driverHtml).toContain('art. 2 cpv. 3');
    expect(driverHtml).toContain('art. 5');
    expect(driverHtml).toContain('art. 42 cpv. 3bis');
    expect(driverHtml).not.toContain('conversione OAut entro 12 mesi dal primo impiego');

    const masonHtml = readFileSync(
      join(root, 'dist', buildProfessionLandingPath('it', 'muratore'), 'index.html'),
      'utf8',
    );
    expect(masonHtml).toContain('Decreto CNM del 4 novembre 2025');
    expect(masonHtml).not.toContain('applicati senza deroghe');
  });
});
