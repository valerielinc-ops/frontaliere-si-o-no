// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  renderPage,
  TICINO_MAP_CROSSINGS,
  type BorderWaitMapSnapshot,
} from '../../build-plugins/borderWaitMapPlugin';
import { generateBorderWaitPages } from '../../build-plugins/borderWaitPagesPlugin';
import {
  BORDER_WAIT_LOCALES,
  buildBorderWaitMapPath,
  buildRootHubPath,
} from '../../build-plugins/borderWaitData';
import { borderCrossings } from '../../data/borderCrossings';
import { VERIFIED_TICINO_BORDER_MAP_FACTS } from '../../data/borderCrossingMapFacts';

describe('border wait map landing', () => {
  it('puts the live data before the long editorial copy', () => {
    const current: BorderWaitMapSnapshot = {
      updatedAt: '2026-09-27T06:08:57.019Z',
      perCrossing: {
        'chiasso-brogeda': {
          totalCrossingMinutes: 12,
          waitTimeMinutes: 12,
          crossingProvider: 'tomtom',
          waitQuality: 'live',
          status: 'yellow',
          source: 'tomtom',
          lastUpdate: '2026-09-27T06:08:57.019Z',
        },
      },
    };
    const page = renderPage({ locale: 'it', dateStamp: '2026-09-27', today: new Date('2026-09-27T06:15:00Z'), current });
    const dataIndex = page.html.indexOf('bw-data-area');
    const editorialIndex = page.html.indexOf('bw-editorial');
    const faqIndex = page.html.lastIndexOf('Perché alcuni valichi');
    const longIntroIndex = page.html.indexOf('Questa pagina raccoglie mappa ed elenco');

    expect(TICINO_MAP_CROSSINGS).toHaveLength(26);
    expect(dataIndex).toBeGreaterThan(-1);
    expect(editorialIndex).toBeGreaterThan(dataIndex);
    expect(editorialIndex).toBeGreaterThan(faqIndex);
    expect(longIntroIndex).toBeGreaterThan(editorialIndex);
    expect(page.html).toContain('data-bw-crossing=chiasso-brogeda');
    expect(page.html).toContain('data-bw-field=totalCrossingMinutes>12 min</strong>');
    expect(page.html).toContain('data-bw-field=status aria-label=Stato>Moderata</span>');
    expect(page.html).toContain('data-bw-field=source>TomTom</span>');
    expect(page.html).toContain('data-bw-live-badge');
    expect(page.html).toContain('border-wait-hydrate.js');
    expect(page.html).toContain('Valichi monitorati</div><div class=s-tval>26</div>');
    expect(page.html).toContain('Valichi di frontiera Italia-Svizzera in Ticino: mappa ed elenco');
  });

  it('renders only source-backed customs-office facts and corrects the two BAZG-listed records', () => {
    const page = renderPage({ locale: 'it', dateStamp: '2026-09-27', today: new Date('2026-09-27T06:15:00Z') });
    const verifiedLabels = page.html.match(/Ufficio doganale/g) ?? [];
    const bazgLinks = page.html.match(/href=["']?https:\/\/www\.bazg\.admin\.ch\/dam\/de\/sd-web\/6zNBQygz12yU\/Liste%20der%20DS%20mit%20Abschluss%20Grenzversicherung\.pdf["']?/g) ?? [];
    const ponteTresa = borderCrossings.find((crossing) => crossing.name === 'Ponte Tresa');
    const gandria = borderCrossings.find((crossing) => crossing.name === 'Oria-Gandria');

    expect(Object.keys(VERIFIED_TICINO_BORDER_MAP_FACTS)).toHaveLength(7);
    expect(verifiedLabels).toHaveLength(7);
    expect(bazgLinks).toHaveLength(7);
    expect(ponteTresa?.customsPresent).toBe(true);
    expect(gandria?.customsPresent).toBe(true);
    expect(page.html).not.toContain('Tipo strada');
    expect(page.html).not.toContain('Orari di apertura');
  });

  it('links the sourced Grigioni crossings and omits records without official sources', () => {
    const page = renderPage({ locale: 'it', dateStamp: '2026-09-27', today: new Date('2026-09-27T06:15:00Z') });

    expect(page.html).toContain('/traffico-dogane/campocologno-tirano/oggi/');
    expect(page.html).toContain('/traffico-dogane/castasegna-villa-di-chiavenna/oggi/');
    expect(page.html).not.toContain('/traffico-dogane/passo-dello-spluga/oggi/');
    expect(page.html).not.toContain('/traffico-dogane/forcola-di-livigno/oggi/');
    expect(page.html).not.toContain('/traffico-dogane/tunnel-munt-la-schera/oggi/');
    expect(page.html).not.toContain('/traffico-dogane/giogo-di-santa-maria/oggi/');
  });

  it('links every root traffic hub to the matching localized map page', () => {
    const pages = generateBorderWaitPages({
      current: { updatedAt: null, perCrossing: {} },
      history: [],
      today: new Date('2026-09-27T06:15:00Z'),
    });

    for (const locale of BORDER_WAIT_LOCALES) {
      expect(pages[buildRootHubPath(locale)]).toContain(buildBorderWaitMapPath(locale));
    }
  // It renders every border page in four languages: 22 s inside a full suite run.
  }, 120_000);

  it('gives each crossing Place one locale-independent identity', () => {
    const page = renderPage({
      locale: 'de',
      dateStamp: '2026-09-27',
      today: new Date('2026-09-27T06:15:00Z'),
      current: { updatedAt: null, perCrossing: {} },
    });
    const scripts = [...page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]) as Record<string, any>);
    const map = scripts.find((schema) => schema['@type'] === 'Map') as Record<string, any>;
    const places = map.hasPart as Array<Record<string, any>>;

    expect(places).toHaveLength(TICINO_MAP_CROSSINGS.length);
    expect(new Set(places.map((place) => place['@id'])).size).toBe(places.length);
    expect(places.every((place) => place['@id'].startsWith('https://frontaliereticino.ch/traffico-dogane/'))).toBe(true);
    expect(places.every((place) => place['@id'].endsWith('/oggi/#place'))).toBe(true);
  });
});
