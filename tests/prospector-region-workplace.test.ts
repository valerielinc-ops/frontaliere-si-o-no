import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import {
  resolveDetailOrListingSwissGeography,
  resolveSourceBackedSwissGeography,
  resolveSpecRowSwissGeography,
  sourceBackedSwissJobAddressFields,
} from '../scripts/lib/prospector/location-evidence.mjs';
import { geographyFieldsForDecision, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';

/**
 * 2026-12-24: a run that reported success retired 112 vacancies still in the
 * source listing. The board names an area instead of a town («Ostschweiz»,
 * «Region Aargau», «Bern - Zürich»): the multi-canton ones were filtered by the
 * spec runtime, the others were placed by the runtime and then dropped by the
 * parser's second geography check, without a trace.
 */

const employer = {
  geography: { location: '6004 Luzern', canton: 'LU', addressCountry: 'CH' },
  candidate: {
    location: '6004 Luzern', addressLocality: 'Luzern', postalCode: '6004',
    streetAddress: 'Musterstrasse 1', addressCountry: 'CH',
  },
};
const resolveLabel = (line: string, official: any = employer) => resolveDetailOrListingSwissGeography(
  { description: `Branche - Industrie\n${line}\nCode: 1` },
  {},
  { officialEmployerSiteLocation: official },
);

describe('an ad that names an area instead of a town', () => {
  it.each([
    ['Region Aargau', 'AG'],
    ['Raum Zürich', 'ZH'],
    ['Berner Oberland', 'BE'],
    ['Region Zürcher Oberland', 'ZH'],
    ['Berner Jura', 'BE'],
  ])('places %s in its one canton, without naming a town', (area, canton) => {
    const decision = resolveLabel(`Arbeitsort - ${area}`);
    expect(decision.geography).toMatchObject({ location: area, canton });
    expect(decision.declaredRegion).toBeUndefined();
  });

  it.each([
    'Mittelland',
    'Ostschweiz',
    'Region Zentralschweiz',
    'deutsche Schweiz',
    'Bern - Zürich',
    'Mittelland - Region Aargau',
    'Region Zug - Region Zürich',
  ])('publishes «%s» as written, on the employer canton and address', (area) => {
    const decision = resolveLabel(`Arbeitsort - ${area}`);
    expect(decision).toMatchObject({
      geography: { location: area, canton: 'LU' },
      declaredRegion: area,
      hasDeclaredLocation: true,
    });
    expect(geographyFieldsForDecision(decision, {})).toMatchObject({
      location: area,
      canton: 'LU',
      addressLocality: 'Luzern',
      addressCountry: 'CH',
    });
  });

  it('keeps one canton for two places of the same canton', () => {
    expect(resolveLabel('Arbeitsort - Zürich - Winterthur').geography).toMatchObject({ canton: 'ZH' });
    expect(resolveLabel('Arbeitsort - Zürich - Oerlikon').geography).toMatchObject({ canton: 'ZH' });
  });

  // 2026-12-27: «Project Manager/in New York City», «Arbeitsort - Ausland»,
  // was published on the employer's Luzern address.
  it.each([
    'Ausland',
    'im Ausland',
    'Estero',
    'Konstanz, Deutschland',
    '78462 Konstanz, Deutschland',
    'Landstrasse 1, 9490 Vaduz, Liechtenstein',
  ])('never places «%s» on the employer address', (workplace) => {
    expect(resolveLabel(`Arbeitsort - ${workplace}`))
      .toMatchObject({ geography: null, explicitlyForeign: true, hasDeclaredLocation: true });
  });

  it.each([
    'Coop, Gwattstrasse 15, 8808 Pfäffikon SZ',
    'Denner AG, Filiale 580 Bremgarten, Zugerstrasse 3, 5620 Bremgarten AG',
    '8767 Elm GL',
    'Zürich und Konstanz, Deutschland',
    'Basel, Grenze zu Deutschland',
    'Deutschland, Schweiz',
  ])('does not read «%s» as abroad', (workplace) => {
    expect(resolveLabel(`Arbeitsort - ${workplace}`).explicitlyForeign).toBe(false);
  });

  it.each([
    ['Zürich', 'Ausland'],
    ['Ausland', 'Zürich'],
    ['Zürich', 'Konstanz, Deutschland'],
    ['Zürich', 'Deutschland'],
  ])('keeps the Swiss workplace of an ad that lists «%s» and «%s»', (first, second) => {
    expect(resolveLabel(`Arbeitsort - ${first}\nArbeitsort - ${second}`))
      .toMatchObject({ geography: { location: 'Zürich', canton: 'ZH' }, explicitlyForeign: false });
  });

  it('does not let a German town with a Swiss namesake outweigh an abroad line', () => {
    expect(resolveLabel('Arbeitsort - Rheinfelden, Deutschland\nArbeitsort - Ausland'))
      .toMatchObject({ geography: null, explicitlyForeign: true });
  });

  it('does not disown an ad with a Swiss street address beside an abroad line', () => {
    expect(resolveLabel('Arbeitsort - 8000 Zürich\nArbeitsort - Ausland').explicitlyForeign).toBe(false);
  });

  it('does the same for a region written in a structured field', () => {
    expect(resolveDetailOrListingSwissGeography(
      {}, { location: 'Ostschweiz' }, { officialEmployerSiteLocation: employer },
    )).toMatchObject({ geography: { location: 'Ostschweiz', canton: 'LU' }, declaredRegion: 'Ostschweiz' });
  });

  it('does not place a region without a proven employer site', () => {
    expect(resolveLabel('Arbeitsort - Ostschweiz', null))
      .toMatchObject({ geography: null, hasDeclaredLocation: true, declaredMacroRegion: true });
  });
});

describe('the second geography check of a spec parser', () => {
  // The same projection every generated parser applies to a runtime row.
  const parserPlacement = (row: any) => {
    const resolved = resolveSpecRowSwissGeography(row);
    return resolved && sourceBackedSwissJobAddressFields(row, resolved);
  };

  it.each([
    'Region Aargau', 'Bern - Kanton Luzern', 'Region Zug - Zürich', 'Ostschweiz', 'Berner Oberland',
    'Arbeitsregion Basel und Umgebung',
  ])('never disagrees with the runtime about «%s»', (area) => {
    const fields = geographyFieldsForDecision(
      resolveLabel(`Arbeitsort - ${area}`),
      { recordLocationEvidence: true, locationEvidenceUrl: 'https://example.ch/job/1' },
    );
    if (!fields) return; // the runtime itself did not place it
    expect(parserPlacement(fields)).toMatchObject({ location: fields.location, canton: fields.canton });
  });

  it('refuses a runtime verdict on a row that carries a foreign country', () => {
    const row = { location: 'Region Aargau', canton: 'AG', locationEvidence: { source: 'offer' } };
    expect(resolveSpecRowSwissGeography({ ...row, addressCountry: 'DE' })).toBeNull();
    expect(resolveSpecRowSwissGeography({ ...row, country: 'Deutschland' })).toBeNull();
    for (const addressCountry of ['CH', 'Schweiz', 'Suisse', 'Svizzera', 'Switzerland', '']) {
      expect(resolveSpecRowSwissGeography({ ...row, addressCountry })).toMatchObject({ canton: 'AG' });
    }
  });

  it('judges a row without a runtime verdict as before', () => {
    const row = { location: 'Region Aargau', addressLocality: 'Region Aargau', addressRegion: 'AG' };
    expect(resolveSourceBackedSwissGeography(row)).toBeNull();
    expect(resolveSpecRowSwissGeography(row)).toBeNull();
    expect(resolveSpecRowSwissGeography({ ...row, canton: 'AG' })).toBeNull();
    expect(resolveSpecRowSwissGeography({ ...row, canton: 'AG', locationEvidence: { source: 'offer' } }))
      .toMatchObject({ location: 'Region Aargau', canton: 'AG' });
  });

  it('is the only check a spec parser, or the scaffold, applies to a listing row', () => {
    const root = path.resolve(__dirname, '..', 'scripts');
    const files = [
      ...fs.readdirSync(path.join(root, 'lib'))
        .filter((name) => name.endsWith('.mjs'))
        .map((name) => path.join(root, 'lib', name)),
      path.join(root, 'scaffold-crawler.mjs'),
    ];
    const diverging = files.filter((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return /\brunSpecInProduction\b/.test(source)
        // The row as it is, or a copy that keeps the row's own `location`.
        && /\bresolveSourceBackedSwissGeography\(\s*(?:listing\b|\{\s*\.\.\.listing\b(?![^}]*\blocation:))/.test(source);
    });
    expect(diverging.map((file) => path.basename(file))).toEqual([]);
  });
});

describe('the listing the spec runtime reports as still open', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  const seed = 'https://board.example/jobs/';
  const url = (name: string) => `https://board.example/jobs/${name}`;
  const body = 'The successful candidate will plan services, document procedures, solve operational issues, and support continuous improvement across the organisation. '.repeat(3);
  const page = (title: string, workplace: string) => `<h1>${title}</h1><main><p>Arbeitsort - ${workplace}</p><p>${body}</p></main>`;
  const official = `<html><body><address>Example AG<br>Musterstrasse 1<br>6004 Luzern</address>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'Organization',
      name: 'Example AG',
      address: {
        '@type': 'PostalAddress', streetAddress: 'Musterstrasse 1', postalCode: '6004',
        addressLocality: 'Luzern', addressRegion: 'LU', addressCountry: 'CH',
      },
    })}</script></body></html>`;

  it('keeps every listed row except a page that is gone', async () => {
    const pages: Record<string, string> = {
      [url('town-planner')]: page('Town Planner', 'Luzern'),
      [url('region-planner')]: page('Region Planner', 'Ostschweiz'),
      [url('unread-planner')]: '<h1>Unread Planner</h1>',
    };
    for (let i = 1; i <= 12; i += 1) pages[url(`site-planner-${i}`)] = page(`Site Planner ${i}`, 'Zürich');
    const listing = [...Object.keys(pages), url('closed-planner')]
      .map((href) => `<a href="${href}">${href.split('/').pop()!.replace(/-/g, ' ')}</a>`).join('');
    const fetchImpl = async (input: string | URL | Request) => {
      const requested = String(input);
      if (requested.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (requested === seed) return new Response(listing);
      if (pages[requested]) return new Response(pages[requested]);
      if (requested === url('closed-planner')) return new Response('gone', { status: 404 });
      return new Response(official);
    };

    const rows = await runSpecInProduction({
      companyKey: 'board',
      companyName: 'Example AG',
      companyHost: 'board.example',
      verifiedEmployerDomain: 'board.example',
      employerSiteLocationFallback: true,
      mode: 'template',
      seedUrls: [seed],
      detailTemplate: '/jobs/*',
      detailEnrichment: true,
      detailFetchWorkers: 1,
    } as any, {
      fetchImpl,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
      hostDelayMs: 0,
      retries: 0,
      jinaRetries: 0,
      disableWafProxy: true,
    } as any);

    const listed = (rows as any).listedVacancyUrls as string[];
    expect(listed).toContain(url('unread-planner'));
    expect(listed).not.toContain(url('closed-planner'));
    expect(listed).toHaveLength(15);
    expect((rows as any[]).find((row) => row.url === url('region-planner')))
      .toMatchObject({ location: 'Ostschweiz', canton: 'LU' });
  });
});
