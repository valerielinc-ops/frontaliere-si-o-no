/**
 * The profession × city addresses cover every municipality: browser code and the
 * plain-node audits recognise them by shape, the build by the registry, and the
 * legacy-URL resolver only by the files really written.
 */
import { describe, expect, it } from 'vitest';

import { buildCityHubPath, type CityHubKey } from '@/build-plugins/cityJobsHub';
import { PROFESSION_CANTON_KEYS } from '@/build-plugins/professionCantonData';
import { professionCityHubPath } from '@/build-plugins/professionCityLandings';
import {
  PROFESSION_CITY_DEFS,
  PROFESSION_CITY_IDS,
  buildProfessionCityPath,
  isWrittenProfessionCityPath,
  parseProfessionCityPath,
  recordProfessionCityWrittenPaths,
} from '@/build-plugins/professionCityData';
import { PROFESSION_LOCALES, professionRoleKeywordAny } from '@/build-plugins/professionLandingsData';
import { resolveSearchConsoleCompatTarget } from '@/build-plugins/searchConsoleCompat';
import { classifyAdPageTemplate } from '@/services/adPageTemplate';
import { parsePath } from '@/services/router';
import { PROFESSION_CITY_ROLE_SLUGS, matchProfessionCityShape } from '@/scripts/lib/professionCityShape.mjs';
import { classifyProfessionLandingFeature } from '@/scripts/lib/professionLandingsSections.mjs';

describe('profession × city address shape', () => {
  it('carries the same role slugs as the profession data', () => {
    for (const locale of PROFESSION_LOCALES) {
      expect(PROFESSION_CITY_ROLE_SLUGS[locale]).toEqual(
        PROFESSION_CITY_IDS.map((id) => professionRoleKeywordAny(locale, id)),
      );
    }
  });

  it('reads back every municipality and every profession', () => {
    for (const locale of PROFESSION_LOCALES) {
      for (const def of PROFESSION_CITY_DEFS) {
        const path = buildProfessionCityPath(locale, def.key, 'infermiere');
        expect(parseProfessionCityPath(path)).toEqual({ locale, cityKey: def.key, id: 'infermiere', path });
      }
      for (const id of PROFESSION_CITY_IDS) {
        const path = buildProfessionCityPath(locale, 'wil-sg', id);
        expect(parseProfessionCityPath(path)).toEqual({ locale, cityKey: 'wil-sg', id, path });
      }
    }
  });

  it('gives every municipality and profession an address of its own', () => {
    const seen = new Set<string>();
    for (const locale of PROFESSION_LOCALES) {
      for (const def of PROFESSION_CITY_DEFS) {
        for (const id of PROFESSION_CITY_IDS) seen.add(buildProfessionCityPath(locale, def.key, id));
      }
    }
    expect(seen.size).toBe(PROFESSION_LOCALES.length * PROFESSION_CITY_DEFS.length * PROFESSION_CITY_IDS.length);
  });

  it('points every municipality at a canton family and the first Ticino hubs where they were', () => {
    for (const def of PROFESSION_CITY_DEFS) {
      if (def.cantonUrlKey !== 'TI') expect(PROFESSION_CANTON_KEYS, def.key).toContain(def.cantonUrlKey);
      if (!def.isLegacyTi) continue;
      for (const locale of PROFESSION_LOCALES) {
        expect(professionCityHubPath(locale, def)).toBe(buildCityHubPath(locale, def.key as CityHubKey));
      }
    }
  });

  it('keeps the longest role and refuses anything that does not end in a role', () => {
    expect(matchProfessionCityShape('/en/jobs-lugano-social-worker/')).toEqual({ locale: 'en', citySlug: 'lugano', role: 'social-worker' });
    expect(matchProfessionCityShape('/lavoro-lugano-mercato-annunci/')).toBeNull();
    expect(matchProfessionCityShape('/lavoro-lugano-infermiere/metodo/')).toBeNull();
    expect(parseProfessionCityPath('/lavoro-atlantide-infermiere/')).toBeNull();
  });
});

describe('profession × city in the router and the classifiers', () => {
  it('hydrates a municipality page over its static content, in its locale', () => {
    for (const [path, locale] of [
      ['/lavoro-dietikon-infermiere/', 'it'],
      ['/en/jobs-wil-sg-nurse/', 'en'],
      ['/de/arbeit-dietikon-reinigungskraft/', 'de'],
      ['/fr/travail-nyon-infirmier/', 'fr'],
    ] as const) {
      const parsed = parsePath(path);
      expect(parsed.route, path).toMatchObject({ activeTab: 'job-board', staticOverlay: true });
      expect(parsed.locale, path).toBe(locale);
      expect(parsed.notFoundPath, path).toBeUndefined();
    }
    expect(parsePath('/lavoro-dietikon-guida/').notFoundPath).toBe('/lavoro-dietikon-guida/');
  });

  it('keeps the Ticino and canton families ahead of the shape in the audits', () => {
    expect(classifyProfessionLandingFeature('/lavoro-ticino-infermiere/')).toBe('profession-legacy');
    expect(classifyProfessionLandingFeature('/lavoro-argovia-infermiere/')).toBe('profession-canton');
    expect(classifyProfessionLandingFeature('/lavoro-dietikon-infermiere/')).toBe('profession-city');
    expect(classifyProfessionLandingFeature('/lavoro-dietikon-guida/')).toBeNull();
  });

  it('counts a municipality page as a role landing for the ad diagnosis', () => {
    expect(classifyAdPageTemplate('/lavoro-dietikon-infermiere/')).toBe('role_landing');
    expect(classifyAdPageTemplate('/de/arbeit-wil-sg-krankenpfleger/')).toBe('role_landing');
    expect(classifyAdPageTemplate('/lavoro-dietikon-guida/')).toBe('other');
  });

  it('treats as alive only the addresses with a file', () => {
    const commune = '/lavoro-dietikon-infermiere/';
    const self = { canonicalPath: commune };
    expect(isWrittenProfessionCityPath('/lavoro-lugano-infermiere/')).toBe(true);
    // Baseline cities never had the five canton-only professions.
    expect(isWrittenProfessionCityPath('/lavoro-lugano-meccanico/')).toBe(false);
    expect(isWrittenProfessionCityPath(commune)).toBe(false);
    expect(resolveSearchConsoleCompatTarget(commune)?.canonicalPath).not.toBe(commune);
    recordProfessionCityWrittenPaths([commune]);
    expect(isWrittenProfessionCityPath(commune)).toBe(true);
    expect(resolveSearchConsoleCompatTarget(commune)).toMatchObject(self);
    recordProfessionCityWrittenPaths([]);
  });
});
