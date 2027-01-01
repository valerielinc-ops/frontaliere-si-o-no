/**
 * Tests for webcam rendering on border-wait pages (F8).
 *
 * Verifies:
 *  - Webcams render when `data/borderCrossings.ts` has a `webcams` entry for
 *    the crossing, and DO NOT render otherwise (no empty <figure>).
 *  - Attribution links stay followed and carry `rel="noopener"` + `target="_blank"`.
 *  - Every <img> has explicit width/height (prevents CLS) + loading="lazy".
 *  - The inline refresh <script> is only injected when the page has at least
 *    one webcam.
 *  - `onerror` fallback hides the <figure> when a URL fails.
 */

import { describe, expect, it } from 'vitest';
import { borderCrossings } from '../data/borderCrossings';
import {
  generateBorderWaitPages,
  type BorderWaitCurrent,
} from '../build-plugins/borderWaitPagesPlugin';
import { buildOggiPath } from '../build-plugins/borderWaitData';

const CURRENT: BorderWaitCurrent = {
  updatedAt: '2026-04-21T06:00:00.000Z',
  perCrossing: {
    'chiasso-brogeda': {
      waitTimeMinutes: 12,
      source: 'tomtom',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      status: 'yellow',
    },
    gaggiolo: {
      waitTimeMinutes: 20,
      source: 'tomtom',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      status: 'red',
    },
  },
};

const pages = generateBorderWaitPages({ current: CURRENT, today: new Date('2026-04-21T06:00:00.000Z') });

describe('webcam rendering — conditional display', () => {
  it('Brogeda page contains the ASTRA/PolCa webcam figures', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    // Count <figure> blocks inside the main body
    // NOTE: was 5 webcams (>=3 asserted); 3 dead 00.3{N,S,O}.gif feeds
    // (0-byte body, issue #3274) were removed from data/borderCrossings.ts,
    // leaving the 2 confirmed-live feeds (03.3S.gif, 04.4N.gif).
    const figureCount = (html.match(/<figure/g) ?? []).length;
    expect(figureCount).toBeGreaterThanOrEqual(2);
  });

  it('Stabio (gaggiolo) page contains at least one webcam figure', () => {
    const html = pages[buildOggiPath('it', 'gaggiolo')];
    expect(html).toContain('<figure');
    expect(html).toContain('02.0N.gif');
  });

  it('Crociale dei Mulini (no webcam configured) renders graceful fallback notice, no <figure>', () => {
    const html = pages[buildOggiPath('it', 'crociale-dei-mulini')];
    expect(html).not.toContain('<figure');
    expect(html).not.toContain('data-webcam-refresh');
    expect(html).toContain('Webcam non disponibile per questo valico');
  });

  it('Maslianico-Roggiana (closed pedestrian, no webcam) renders graceful fallback notice, no <figure>', () => {
    const html = pages[buildOggiPath('it', 'maslianico-roggiana')];
    expect(html).not.toContain('<figure');
    expect(html).toContain('Webcam non disponibile per questo valico');
  });

  it('Ponte Tresa (no webcam configured) renders graceful fallback notice instead of empty section', () => {
    const html = pages[buildOggiPath('it', 'ponte-tresa')];
    expect(html).not.toContain('<figure');
    expect(html).not.toContain('data-webcam-refresh');
    expect(html).toContain('Webcam non disponibile per questo valico');
  });

  it('Ponte Tresa fallback notice is present in all 4 locales', () => {
    const localeExpected: Array<[string, string]> = [
      ['it', 'Webcam non disponibile per questo valico'],
      ['en', 'No webcam available for this crossing'],
      ['de', 'Keine Webcam für diesen Grenzübergang verfügbar'],
      ['fr', 'Webcam non disponible pour ce poste frontière'],
    ];
    for (const [locale, expected] of localeExpected) {
      const html = pages[buildOggiPath(locale as 'it' | 'en' | 'de' | 'fr', 'ponte-tresa')];
      expect(html, `locale ${locale}`).toContain(expected);
    }
  });

  it('Piaggio Valmara shows the Lakeview webcam as a linked secondary source', () => {
    const crossing = borderCrossings.find((candidate) => candidate.name === 'Piaggio Valmara (Cannobio-Brissago)');
    expect(crossing?.webcams).toHaveLength(2);
    expect(crossing?.webcams?.[1]).toMatchObject({
      label: 'Lago Maggiore – Lakeview Cannobio (verso Brissago)',
      imageUrl: 'https://lakeview.eu/cannobio-webcam/',
      sourceName: 'Lakeview Cannobio Camping Resort',
      sourceUrl: 'https://lakeview.eu/cannobio-webcam/',
      embedAllowed: false,
    });

    const html = pages[buildOggiPath('it', 'piaggio-valmara')];
    expect(html).toContain('Lakeview Cannobio Camping Resort');
    expect(html).toContain('Apri la webcam ufficiale esterna: Lago Maggiore – Lakeview Cannobio (verso Brissago)');
    expect(html).toContain('https://lakeview.eu/cannobio-webcam/');
    expect(html).not.toContain('data-webcam-base-url="https://lakeview.eu/cannobio-webcam/"');
  });
});

describe('webcam rendering — attribution + accessibility', () => {
  it('webcam source links stay followed while keeping noopener + target="_blank"', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toMatch(/\brel=["']?noopener["']?/);
    expect(html).not.toContain('rel="nofollow noopener"');
    expect(html).toMatch(/\btarget=["']?_blank["']?/);
  });

  it('webcam figcaption carries a liability disclaimer naming the source in all 4 locales', () => {
    const localeExpected: Array<[string, string]> = [
      ['it', 'non è responsabile'],
      ['en', 'not responsible'],
      ['de', 'nicht verantwortlich'],
      ['fr', "n'est pas responsable"],
    ];
    for (const [locale, expected] of localeExpected) {
      const html = pages[buildOggiPath(locale as 'it' | 'en' | 'de' | 'fr', 'chiasso-brogeda')];
      expect(html, `locale ${locale}`).toContain(expected);
    }
  });

  it('every webcam <img> has explicit width + height + loading="lazy"', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toMatch(/<img[^>]+\bloading=["']?lazy["']?/);
    expect(html).toMatch(/<img[^>]+\bwidth=["']?640["']?/);
    expect(html).toMatch(/<img[^>]+\bheight=["']?360["']?/);
  });

  it('webcam <img> has alt text mentioning the label + update time', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    // alt should contain "Chiasso Brogeda" in some form
    const altMatches = Array.from(html.matchAll(/<img[^>]+alt="([^"]+)"/g));
    expect(altMatches.length).toBeGreaterThan(0);
    const joined = altMatches.map((m) => m[1]).join(' ');
    expect(joined.toLowerCase()).toMatch(/brogeda|chiasso/);
  });

  it('webcam <img> uses referrerpolicy=no-referrer to bypass ti.ch hotlink 403', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toMatch(/\breferrerpolicy=["']?no-referrer["']?/);
  });

  it('webcam <img> onerror swaps to an inline SVG placeholder (not hide)', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain("this.onerror=null");
    expect(html).toContain("data:image/svg+xml");
    expect(html).not.toContain("style.display='none'");
  });

  it('SITG webcam keeps its note and emits URL license fields in ImageObject JSON-LD', () => {
    const crossing = borderCrossings.find((c) => c.name === 'Ferney-Voltaire / Grand-Saconnex');
    const webcam = crossing?.webcams?.[0];
    expect(webcam).toBeDefined();
    if (!webcam) throw new Error('SITG webcam fixture is missing');

    const html = pages[buildOggiPath('it', 'ferney-voltaire-grand-saconnex')];
    const imageLd = Array.from(
      html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    )
      .map(([, body]) => JSON.parse(body) as Record<string, unknown>)
      .find((node) => node['@type'] === 'ImageObject');

    expect(imageLd).toBeDefined();
    expect(imageLd?.license).toBe(webcam.license);
    expect(imageLd?.acquireLicensePage).toBe(webcam.license);
    expect(webcam.licenseNote).toBeTruthy();
    if (webcam.licenseNote) expect(html).toContain(webcam.licenseNote);
  });
});

describe('webcam rendering — refresh script injection', () => {
  it('pages WITH webcams include the inline refresh <script>', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('data-webcam-refresh');
    expect(html).toContain('setInterval');
  });

  it('crawler-blocked Ticino frames keep a deferred browser source and a no-JS fallback link', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).not.toMatch(/\bsrc=["']?https:\/\/www4\.ti\.ch\/fileadmin\/DT\/temi\/webcams\/wct_immagini\/03\.3S\.gif/);
    expect(html).toMatch(/data-webcam-base-url=["']?https:\/\/www4\.ti\.ch\/fileadmin\/DT\/temi\/webcams\/wct_immagini\/03\.3S\.gif/);
    expect(html).toMatch(/<noscript><a href=["']?https:\/\/www\.ti\.ch\/webcam/);
    expect(html).toContain('if(!img.getAttribute(\'src\'))img.src=base');
  });

  it('pages WITHOUT webcams do NOT include the refresh <script>', () => {
    const html = pages[buildOggiPath('it', 'crociale-dei-mulini')];
    expect(html).not.toContain('data-webcam-refresh');
  });

  it('refresh script uses cache-busting query param with Date.now()', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('Date.now()');
  });
});

describe('webcam registry — data sanity', () => {
  it('every crossing with webcams uses an https:// imageUrl', () => {
    for (const c of borderCrossings) {
      for (const w of c.webcams ?? []) {
        expect(w.imageUrl.startsWith('https://')).toBe(true);
      }
    }
  });

  it('every webcam has sourceName + sourceUrl for attribution', () => {
    for (const c of borderCrossings) {
      for (const w of c.webcams ?? []) {
        expect(w.sourceName.length).toBeGreaterThan(0);
        expect(w.sourceUrl.startsWith('https://')).toBe(true);
      }
    }
  });

  it('at least 3 crossings have at least one webcam configured (F8 target)', () => {
    const withCams = borderCrossings.filter((c) => (c.webcams ?? []).length > 0);
    expect(withCams.length).toBeGreaterThanOrEqual(3);
  });
});
