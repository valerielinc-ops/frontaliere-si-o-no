/**
 * Which municipality a listing belongs to (profession × city landings).
 */
import { describe, expect, it } from 'vitest';

import { resolveJobMunicipality, type LocatedJob } from '@/build-plugins/shared/municipalityResolver';
import {
  PROFESSION_CITY_DEFS,
  PROFESSION_CITY_KEYS,
  getProfessionCityDef,
} from '@/build-plugins/professionCityData';

const at = (job: LocatedJob): string | null => resolveJobMunicipality(job)?.key ?? null;

describe('resolveJobMunicipality', () => {
  it('reads official names, exonyms, quarters and localities', () => {
    expect(at({ addressLocality: 'Dietikon', canton: 'ZH' })).toBe('dietikon');
    expect(at({ addressLocality: '8001 Zürich', canton: 'ZH' })).toBe('zurich');
    expect(at({ addressLocality: 'Geneva', canton: 'GE' })).toBe('geneve');
    expect(at({ addressLocality: 'San Gallo', canton: 'SG' })).toBe('st-gallen');
    expect(at({ addressLocality: 'Oerlikon', canton: 'ZH' })).toBe('zurich');
    expect(at({ addressLocality: 'Giubiasco', canton: 'TI' })).toBe('bellinzona');
    expect(at({ addressLocality: 'Gümligen', canton: 'BE' })).toBe('muri-bei-bern');
    expect(at({ addressLocality: 'Rotkreuz', canton: 'ZG' })).toBe('risch');
  });

  it('keeps a trailing canton name from winning over the town', () => {
    expect(at({ location: 'Dietikon, Zürich', canton: 'ZH' })).toBe('dietikon');
    expect(at({ location: 'Sursee, Luzern', canton: 'LU' })).toBe('sursee');
    expect(at({ location: 'Zürich, Zürich, Switzerland', canton: 'ZH' })).toBe('zurich');
  });

  it('reads addressLocality before location', () => {
    expect(at({ addressLocality: 'Kloten', location: 'Zürich', canton: 'ZH' })).toBe('kloten');
  });

  it('never turns a region or a canton into a town', () => {
    for (const addressLocality of ['Region Bern', 'Graubünden', 'Ticino', 'Suisse romande', 'Ostschweiz', 'Aargau']) {
      expect(at({ addressLocality, postalCode: '3001' }), addressLocality).toBeNull();
    }
  });

  it('tells homonyms apart by canton and gives no city when it cannot', () => {
    expect(at({ addressLocality: 'Wil', canton: 'SG' })).toBe('wil-sg');
    expect(at({ addressLocality: 'Wil', canton: 'ZH' })).toBe('wil-zh');
    expect(at({ addressLocality: 'Wil' })).toBeNull();
  });

  it('gives no city to a bare name that is also another town or quarter, unless the canton tells', () => {
    for (const addressLocality of ['Muri', 'Oberwil', 'Rapperswil', 'Wohlen']) {
      expect(at({ addressLocality }), addressLocality).toBeNull();
    }
    // The first word of an ambiguous name is no answer either.
    expect(at({ addressLocality: 'Martigny-Combe' })).toBeNull();
    expect(at({ addressLocality: 'Martigny-Combe', canton: 'VS' })).toBe('martigny-combe');
    expect(at({ addressLocality: 'Muri', canton: 'AG' })).toBe('muri');
    expect(at({ addressLocality: 'Muri', canton: 'BE' })).toBe('muri-bei-bern');
    expect(at({ addressLocality: 'Rapperswil', canton: 'SG' })).toBe('rapperswil-jona');
  });

  it('never places a listing from abroad in the Swiss town of the same name', () => {
    for (const location of ['Freiburg im Breisgau', 'Freiburg, Germany', 'Lindau, Deutschland', 'Rheinfelden (Deutschland)', 'Basel, Deutschland']) {
      expect(at({ location }), location).toBeNull();
      expect(at({ addressLocality: location.split(/[ ,]/)[0], location }), location).toBeNull();
    }
  });

  it('rejects a town outside the canton of the listing and an unreadable canton', () => {
    expect(at({ addressLocality: 'Lugano', canton: 'ZH' })).toBeNull();
    expect(at({ addressLocality: 'Lugano', canton: 'XX' })).toBeNull();
    expect(at({ addressLocality: 'Lugano' })).toBe('lugano');
  });

  it('falls back to the postal code of the same canton', () => {
    expect(at({ location: 'Sede operativa', postalCode: '6500', canton: 'TI' })).toBe('bellinzona');
    expect(at({ location: 'Sede operativa', postalCode: '6500', canton: 'ZH' })).toBeNull();
  });

  it('gives no city to a listing that names none', () => {
    expect(at({})).toBeNull();
    expect(at({ addressLocality: 'Singapore' })).toBeNull();
  });
});

describe('municipality registry', () => {
  it('has one unique URL slug per municipality', () => {
    expect(PROFESSION_CITY_DEFS.length).toBeGreaterThan(2000);
    expect(new Set(PROFESSION_CITY_KEYS).size).toBe(PROFESSION_CITY_KEYS.length);
    for (const key of PROFESSION_CITY_KEYS) expect(key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it('keeps the slugs of the eleven published cities and suffixes shared names with the canton', () => {
    for (const key of ['lugano', 'mendrisio', 'bellinzona', 'locarno', 'chiasso', 'zurich', 'basel', 'bern', 'luzern', 'geneve', 'lausanne']) {
      expect(getProfessionCityDef(key), key).toBeDefined();
    }
    expect(getProfessionCityDef('wil')).toBeUndefined();
    expect(getProfessionCityDef('wil-sg')?.display).toBe('Wil (SG)');
    expect(getProfessionCityDef('biel-bienne')).toBeDefined();
  });
});
