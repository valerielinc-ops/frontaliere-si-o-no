import { describe, expect, it } from 'vitest';
import {
  parseAltenListingHtml,
  getAltenListingSnapshot,
  isAltenListingPageReady,
  parseAltenDetailHtml,
  isAltenSwissLocation,
} from '../scripts/lib/alten-job-parser.mjs';
import {
  CAREERS_URL,
  isTransientAltenBrowserError,
  selectAltenAccessTiers,
  ALTEN_ACCESS_TIERS,
  ALTEN_MIN_REQUEST_INTERVAL_MS,
  ALTEN_MAX_PAGE_REQUESTS_PER_RUN,
  altenChallengeError,
} from '../scripts/update-alten-jobs.mjs';
import { AntiBotChallengeError } from '../scripts/lib/cloudflare-challenge.mjs';
import { splitSwissLocalitySentences } from '../scripts/lib/swiss-locality-sentence-split.mjs';

describe('alten-job-parser', () => {
  it('uses the canonical careers listing URL without a query string', () => {
    expect(CAREERS_URL).toBe('https://www.alten.ch/career/jobs/');
    expect(new URL(CAREERS_URL).search).toBe('');
  });

  it('classifies browser transport failures as transient', () => {
    expect(isTransientAltenBrowserError(new Error('net::ERR_CONNECTION_RESET'))).toBe(true);
    expect(isTransientAltenBrowserError(new Error('ALTEN listing did not become available'))).toBe(true);
    expect(isTransientAltenBrowserError(new Error('HTTP 404'))).toBe(false);
  });

  it('recognizes Swiss locations CH-wide', () => {
    expect(isAltenSwissLocation('Ticino')).toBe(true);
    expect(isAltenSwissLocation('Switzerland Ticino')).toBe(true);
    // ALTEN is a national consultancy: any of the 26 cantons is kept (CH-wide),
    // only truly foreign locations are false.
    expect(isAltenSwissLocation('Bern')).toBe(true);
    expect(isAltenSwissLocation('Zürich')).toBe(true);
    expect(isAltenSwissLocation('Lausanne')).toBe(true);
    expect(isAltenSwissLocation('Tokyo')).toBe(false); // foreign city, not CH
  });

  it('parses Swiss listing cards CH-wide', () => {
    const html = `
      <div class="wp-block-webfactory-card">
        <div class="card-inner row align-items-center justify-content-between offer-item offer-list-item h-100 px-3 px-md-1">
          <a class="card-title" href="https://www.alten.ch/jobs/875-it-generic-net-software-developer/"><b>Full Stack .Net Developer</b></a>
          <div class="card-location"><span class="location-list">Ticino</span></div>
          <div class="card-date"><span class="mx-2">03/03/2026</span></div>
        </div>
      </div>
      <div class="wp-block-webfactory-card">
        <div class="card-inner row align-items-center justify-content-between offer-item offer-list-item h-100 px-3 px-md-1">
          <a class="card-title" href="https://www.alten.ch/jobs/884-business-analyst/"><b>Business Analyst</b></a>
          <div class="card-location"><span class="location-list">Bern</span></div>
          <div class="card-date"><span class="mx-2">04/03/2026</span></div>
        </div>
      </div>`;
    // Cathedral 2026-05-10: Bern (BE) is now a target canton — both listings pass the filter.
    const parsed = parseAltenListingHtml(html);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].title).toBe('Full Stack .Net Developer');
    expect(parsed[0].location).toBe('Ticino');
  });

  it('recognizes a ready listing page when localized copy changes', () => {
    const html = `
      <html><head><title>Careers | ALTEN Switzerland</title></head><body>
        <main class="wp-block-webfactory-card">
          <div class="card-inner offer-item">
            <a class="card-title" href="/jobs/903-pipe-project-manager-it/">Project Manager</a>
            <div class="card-location"><span class="location-list">Ticino</span></div>
          </div>
        </main>
      </body></html>`;
    const snapshot = getAltenListingSnapshot({
      html,
      title: 'Careers | ALTEN Switzerland',
      content: '2 Job assignments',
    });
    expect(isAltenListingPageReady({ snapshot })).toBe(false);
    expect(isAltenListingPageReady({ snapshot, previousSnapshot: snapshot })).toBe(true);
  });

  it('waits for the terminal listing snapshot after hydration adds cards', () => {
    const firstSnapshot = getAltenListingSnapshot({
      html: `
        <main class="wp-block-webfactory-card">
          <div class="card-inner offer-item">
            <a class="card-title" href="/jobs/903-pipe-project-manager-it/">Project Manager</a>
            <div class="card-location"><span class="location-list">Ticino</span></div>
          </div>
        </main>`,
    });
    const expandedSnapshot = getAltenListingSnapshot({
      html: `
        <main class="wp-block-webfactory-card">
          <div class="card-inner offer-item">
            <a class="card-title" href="/jobs/903-pipe-project-manager-it/">Project Manager</a>
            <div class="card-location"><span class="location-list">Ticino</span></div>
          </div>
          <div class="card-inner offer-item">
            <a class="card-title" href="/jobs/904-cloud-engineer/">Cloud Engineer</a>
            <div class="card-location"><span class="location-list">Bern</span></div>
          </div>
        </main>`,
    });

    expect(isAltenListingPageReady({ snapshot: firstSnapshot })).toBe(false);
    expect(isAltenListingPageReady({
      snapshot: expandedSnapshot,
      previousSnapshot: firstSnapshot,
    })).toBe(false);
    expect(isAltenListingPageReady({
      snapshot: expandedSnapshot,
      previousSnapshot: expandedSnapshot,
    })).toBe(true);
  });

  it('does not treat an unrelated page as a ready listing', () => {
    expect(isAltenListingPageReady({
      html: '<html><head><title>ALTEN</title></head><body>Welcome to ALTEN</body></html>',
      title: 'ALTEN',
      content: 'Welcome to ALTEN',
    })).toBe(false);
  });

  it('parses detail body into description blocks', () => {
    const html = `
      <div class="entry-content wp-block-post-content is-layout-flow wp-block-post-content-is-layout-flow">
        <div class="wp-block-jobboard-offer">
          <h1>Full Stack .Net Developer</h1>
          <div class="wp-block-jobboard-offer-meta"><div class="block--inner" title="intro"><span><p><strong>ALTEN Group</strong></p><p>Engineering and IT services.</p></span></div></div>
          <div class="wp-block-jobboard-offer-meta"><div class="block--inner" title="tasks"><span><p><strong>Responsibilities</strong></p><ul><li>Build APIs</li></ul></span></div></div>
          <div class="wp-block-jobboard-offer-meta"><div class="block--inner" title="requirements"><span><p><strong>Requirements</strong></p><ul><li>.NET</li></ul><p><strong>What we offer you</strong></p><p>Permanent contract.</p></span></div></div>
          <a href="https://www.alten.ch/jobs/875-it-generic-net-software-developer/apply">APPLY</a>
          <div>Job info <div class="card-location">Location Ticino</div><div>03/03/2026</div></div>
        </div>
      </div>`;
    const parsed = parseAltenDetailHtml(html, 'https://www.alten.ch/jobs/875-it-generic-net-software-developer/');
    expect(parsed.title).toBe('Full Stack .Net Developer');
    expect(parsed.applyUrl).toContain('/apply');
    expect(parsed.location).toContain('Ticino');
    expect(parsed.description).toContain('## Intro');
    expect(parsed.description).toContain('Responsibilities');
    expect(parsed.slug).toContain('sviluppatore-full-stack-net');
  });

  it.each([
    '/jobs/903-pipe-project-manager-it/apply/',
    '/jobs/903-pipe-project-manager-it/apply?locale=de',
  ])('resolves the same ALTEN posting apply route when the link is %s', (href) => {
    const detailUrl = 'https://www.alten.ch/jobs/903-pipe-project-manager-it/';
    const html = `
      <div class="wp-block-jobboard-offer">
        <h1>Project Manager</h1>
        <a href="/jobs/904-other-job/apply">Other job</a>
        <a href="${href}">APPLY</a>
      </div>`;

    const parsed = parseAltenDetailHtml(html, detailUrl);

    expect(parsed.applyUrl).toBe(new URL(href, detailUrl).href);
  });

  // Regression for #1451 / verification of #1457: the location cut must preserve
  // the abbreviation period in Swiss city names beginning with "St." (St. Moritz,
  // St. Gallen). A blanket "." split truncated these to "St", which then failed
  // the Swiss-municipality whitelist downstream and silently dropped the jobs from
  // the dataset. End-to-end through the parser, with trailing prose run into the
  // same node (no newline before the next sentence).
  it.each([
    ['St. Moritz, Switzerland', 'St. Moritz, Switzerland'],
    ['St. Gallen, Switzerland', 'St. Gallen, Switzerland'],
  ])('preserves the "St." period in %s and cuts trailing prose', (city, expected) => {
    const html = `
      <div class="wp-block-jobboard-offer">
        <h1>Cloud Engineer</h1>
        <div class="block--inner">Location: ${city}.Availability to work on-site is required. What we offer you…</div>
        <a href="https://www.alten.ch/jobs/999-cloud-engineer/apply">APPLY</a>
      </div>`;
    const parsed = parseAltenDetailHtml(html, 'https://www.alten.ch/jobs/999-cloud-engineer/');
    expect(parsed.location).toBe(expected);
  });

  // Verify the shared splitter used by both parsing paths. The locality
  // contract includes St. Moritz, St. Gallen, and Ste. Croix.
  it.each([
    ['St. Moritz, Switzerland. Availability…', 'St. Moritz, Switzerland'],
    ['St. Gallen.Trailing prose', 'St. Gallen'],
    ['Ste. Croix, Switzerland. More text', 'Ste. Croix, Switzerland'],
    ['Ticino, Switzerland.Availability', 'Ticino, Switzerland'],
    ['S. Antonino', 'S. Antonino'],
    ['Sta. Maria Val Müstair', 'Sta. Maria Val Müstair'],
    ['Affoltern a. A.', 'Affoltern a. A'],
    ['Lugano. We offer a permanent role', 'Lugano'],
  ])('splitSwissLocalitySentences cuts %s to the bare locality', (input, expected) => {
    expect(splitSwissLocalitySentences(input)[0].trim()).toBe(expected);
  });

  it.each([
    ['Affoltern a. A. Ulteriori informazioni.', ['Affoltern a. A', 'Ulteriori informazioni']],
    ['Muri b. Bern. Weitere Angaben', ['Muri b. Bern', 'Weitere Angaben']],
    ['Langnau i. E. Wir bieten', ['Langnau i. E', 'Wir bieten']],
    ['Langnau i.E.Wir bieten', ['Langnau i.E', 'Wir bieten']],
    ['Wangen a.d. Aare. Apply now', ['Wangen a.d. Aare', 'Apply now']],
    ['Küsnacht a. S. Ulteriori informazioni', ['Küsnacht a. S', 'Ulteriori informazioni']],
    ['Appenzell A. Rh. More text', ['Appenzell A. Rh', 'More text']],
    ['S. Antonino. Offriamo un posto', ['S. Antonino', 'Offriamo un posto']],
  ])('splitSwissLocalitySentences ends the sentence after the name in %s', (input, expected) => {
    expect(splitSwissLocalitySentences(input).map((part) => part.trim()).filter(Boolean)).toEqual(expected);
  });

  // Markup 2026-12: label and value live in sibling <div>s inside one block.
  // textContent of the block glues them ("GenevaContract: …"), which leaked
  // into location, addressLocality and the slug.
  it('reads the labelled Location field without the neighbouring Contract field', () => {
    const html = `
      <div class="wp-block-jobboard-offer">
        <h1>Platform Engineer</h1>
        <div class="wp-block-jobboard-offer-meta"><div class="block--inner" title="tasks"><span>
          <div><strong>Location:</strong> Geneva</div>
          <div><br><strong>Contract:</strong> Permanent contract with ALTEN Switzerland</div>
          <p>We are looking for an engineer to join an invented platform team.</p>
        </span></div></div>
        <a href="https://www.alten.ch/jobs/998-platform-engineer/apply">APPLY</a>
      </div>`;
    const parsed = parseAltenDetailHtml(html, 'https://www.alten.ch/jobs/998-platform-engineer/');
    expect(parsed.location).toBe('Geneva');
  });

  it('keeps the legacy whole-node location when there is no labelled field', () => {
    const html = `
      <div class="wp-block-jobboard-offer">
        <h1>Cloud Engineer</h1>
        <div class="block--inner">Location: Ticino, Switzerland. Remote days possible.</div>
      </div>`;
    expect(parseAltenDetailHtml(html, 'https://www.alten.ch/jobs/997-cloud/').location).toBe('Ticino, Switzerland');
  });

  it('declares a request pace of at most 1/s and a per-run cap', () => {
    expect(ALTEN_MIN_REQUEST_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
    expect(ALTEN_MAX_PAGE_REQUESTS_PER_RUN).toBeGreaterThan(5);
    expect(ALTEN_MAX_PAGE_REQUESTS_PER_RUN).toBeLessThanOrEqual(60);
  });

  it('selects access tiers in order and ignores unknown ids', () => {
    expect(selectAltenAccessTiers('')).toEqual([...ALTEN_ACCESS_TIERS]);
    expect(selectAltenAccessTiers('chromium-plain')).toEqual(['chromium-plain']);
    expect(selectAltenAccessTiers('nope, chromium-plain ,browser-primary')).toEqual(['chromium-plain', 'browser-primary']);
    expect(selectAltenAccessTiers('nope')).toEqual([...ALTEN_ACCESS_TIERS]);
  });

  it('classifies a stuck anti-bot challenge as transient (keep existing data) for the crawler outcome', () => {
    const error = new AntiBotChallengeError('ALTEN anti-bot challenge not cleared after 20s', { tier: 'browser-primary' });
    expect(isTransientAltenBrowserError(error)).toBe(true);
  });
});

describe('altenChallengeError', () => {
  // Pagina di challenge con un titolo che il rilevatore non conosce e un corpo
  // oltre i 20.000 caratteri: si riconosce solo dallo status della navigazione.
  const bigChallenge = {
    title: 'ALTEN Switzerland',
    html: `<html><body>${'x'.repeat(25_000)}<div class="cf-turnstile"></div></body></html>`,
  };

  it('recognizes a large challenge page from the 403 of the navigation after the grace', () => {
    const error = altenChallengeError({ ...bigChallenge, status: 403 }, { startedAt: 0, now: 21_000, tier: 'browser-primary', graceMs: 20_000 });
    expect(error).toBeInstanceOf(AntiBotChallengeError);
    expect(error?.code).toBe('anti_bot_challenge');
    expect(error?.tier).toBe('browser-primary');
  });

  it('waits for the grace before giving up on the tier', () => {
    expect(altenChallengeError({ ...bigChallenge, status: 403 }, { startedAt: 0, now: 5_000, graceMs: 20_000 })).toBeNull();
  });

  it('does not flag the same large page when the navigation answered 200', () => {
    expect(altenChallengeError({ ...bigChallenge, status: 200 }, { startedAt: 0, now: 21_000, graceMs: 20_000 })).toBeNull();
  });

  it('trusts the cf-mitigated header of the navigation', () => {
    const error = altenChallengeError({ title: 'ALTEN Switzerland', html: '<html></html>', status: 200, cfMitigated: 'challenge' }, { startedAt: 0, now: 21_000, graceMs: 20_000 });
    expect(error?.code).toBe('anti_bot_challenge');
  });
});
