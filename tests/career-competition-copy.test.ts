import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { CAREER_LANDING_COPY } from '../build-plugins/careerLandingsCopy';
import {
  CAREER_LOCALES, parseCareerLandingPath, SCHOOL_COMPETITIONS_ID, schoolCompetitionsLink,
} from '../build-plugins/careerLandingsData';
import { buildCareerJobBoardUrl } from '../build-plugins/careerJobsAggregate';
import { renderSchoolCompetitions } from '../build-plugins/careerLandingsPlugin';
import { JOB_OFFICIAL_GAZETTE_LANDING_SLUGS } from '../build-plugins/jobEditorialLanding';
import {
  SCHOOL_COMPETITIONS_COPY, SCHOOL_COMPETITIONS_DEADLINE, SCHOOL_COMPETITIONS_PDF,
} from '../build-plugins/schoolCompetitionsCopy';
import { careerDiscoveryLinks } from '../build-plugins/shared/localeHomeShell';
import { publicCompetitionsLink } from '../build-plugins/shared/publicCompetitionsLink';

const COMPETITION_REF = /\b\d{1,3}\/\d{2}\b/g;
// Quoted by the copy as an example of the reference format, not as a live notice.
const REFERENCE_FORMAT_EXAMPLE = '23/26';

describe('career competition copy provenance', () => {
  it.each(CAREER_LOCALES)(
    'does not hard-code live competition references in the competitions copy (%s)',
    (locale) => {
      const copy = JSON.stringify(CAREER_LANDING_COPY[locale]['concorsi-pubblici-lugano']);
      const refs = copy.match(COMPETITION_REF) ?? [];

      expect(refs.filter((ref) => ref !== REFERENCE_FORMAT_EXAMPLE)).toEqual([]);
    },
  );
});

describe('2027/28 Ticino school competitions', () => {
  it.each([
    ['it', '/concorsi-scolastici-ticino/'],
    ['en', '/en/teaching-jobs-ticino/'],
    ['de', '/de/lehrerstellen-tessin/'],
    ['fr', '/fr/concours-enseignants-tessin/'],
  ] as const)('renders indexable content and switches at 17:00 CET (%s)', (locale, path) => {
    const copy = SCHOOL_COMPETITIONS_COPY[locale];
    const before = renderSchoolCompetitions(locale, new Date('2027-01-08T15:59:59.999Z'));
    const after = renderSchoolCompetitions(locale, new Date('2027-01-08T16:00:00.000Z'));

    expect(before.urlPath).toBe(path);
    expect(after.urlPath).toBe(path);
    expect(parseCareerLandingPath(path)).toEqual({ locale, id: SCHOOL_COMPETITIONS_ID });
    expect(careerDiscoveryLinks(locale)).toContainEqual(schoolCompetitionsLink(locale));

    for (const page of [before, after]) {
      const dom = new JSDOM(page.html);
      expect(page.wordCount).toBeGreaterThanOrEqual(50);
      expect(dom.window.document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${path}`);
      expect(page.html).toContain(SCHOOL_COMPETITIONS_PDF);
      expect(page.html).not.toContain('"@type":"JobPosting"');
      dom.window.close();
    }

    const cached = new JSDOM(before.html, { runScripts: 'outside-only' });
    const cachedDocument: Document = cached.window.document;
    expect(cachedDocument.querySelector('time')?.getAttribute('datetime')).toBe(SCHOOL_COMPETITIONS_DEADLINE);
    expect(cachedDocument.title).toContain(copy.openTitle);

    const updateScript = Array.from(cachedDocument.scripts)
      .find((script) => script.text.includes("getElementById('school-competitions-status')"));
    expect(updateScript).toBeDefined();
    cached.window.Date.now = () => Date.parse('2027-01-08T16:00:00.000Z');
    cached.window.eval(updateScript!.text);
    expect(cachedDocument.querySelector('h1')?.textContent).toBe(copy.closedTitle);
    expect(cachedDocument.querySelector('#school-competitions-status')?.textContent).toContain(copy.next);
    cached.window.close();

    const rebuilt = new JSDOM(after.html);
    expect(rebuilt.window.document.title).toContain(copy.closedTitle);
    expect(rebuilt.window.document.querySelector('#school-competitions-status')?.textContent).toContain(copy.closed);
    expect(rebuilt.window.document.getElementById('school-competitions-closed')).toBeNull();
    const gazettePath = `${buildCareerJobBoardUrl(locale)}${JOB_OFFICIAL_GAZETTE_LANDING_SLUGS[locale]}/`;
    expect(rebuilt.window.document.querySelector(`a[href="${gazettePath}"]`)).not.toBeNull();
    const guide = publicCompetitionsLink(locale);
    expect(rebuilt.window.document.querySelector(`a[href="${guide.href}"]`)?.textContent).toBe(guide.label);
    rebuilt.window.close();
  });
});
