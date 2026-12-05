import { describe, expect, it } from 'vitest';
import {
  clearGraceInventedSlots,
  isGraceInventedText,
  resolveGraceJobBody,
  selectGraceDescription,
  GRACE_HOTELCAREER_PROFILE_PATH,
  canUseGraceEmployerPageZero,
  graceListingZeroEvidence,
  parseDeclaredJobTotal,
  reconcileGraceListings,
  classifyGraceProbe,
  isGraceJobDetailUrl,
} from '../scripts/lib/grace-job-parser.mjs';
import { assertExtractionComplete } from '../scripts/lib/extraction-completeness.mjs';

// Verbatim page text captured from www.hotelcareer.com on 2026-08-06 while
// diagnosing #5200. Kept literal on purpose: the bug was that a paraphrase
// ("this job is no longer available") does not substring-match what the site
// actually renders ("this job **ad** is no longer available").
const LIVE_TOMBSTONE_EN =
  'Report this job Grace La Margna St Moritz Sommelier (m/w) - be the master of bottles ' +
  'St. MoritzFixed-term / Seasonal contract07/15/2026 company profile ' +
  'Sorry, this job ad is no longer available. Use our search function or click on the jobs ' +
  'suggested on this page to find more suitable job offers. company profile Jobs: 1';

const LIVE_TOMBSTONE_DE =
  'Diesen Job melden Grace La Margna St Moritz Sommelier (m/w) - be the master of bottles ' +
  'St. MoritzZeit- / Saisonvertrag15.07.2026 Unternehmensprofil ' +
  'Diese Stellenanzeige ist leider nicht mehr verfügbar. Nutze unsere Suchfunktion oder klicke ' +
  'auf die vorgeschlagenen Jobs auf dieser Seite, um weitere passende Jobangebote zu finden.';

const LIVE_OPEN_JOB =
  'back to resultlist Report this job Grace La Margna St Moritz Restaurant Supervisor (m/w) ' +
  'St. MoritzFull Time08/03/2026 Start application company profile AddedSave About Grace La Margna. ' +
  // Present on live pages too — must never be read as a closed signal.
  "We don't currently have any suitable job offers for you. If this changes in the future, we will display them here.";

const DETAIL_URL =
  'https://www.hotelcareer.com/jobs/grace-la-margna-st-moritz-120155/sommelier-be-the-master-of-bottles-3694182';

const GRACE_FR_ZERO_PAGE = `<html><head><link rel="canonical" href="https://fr.hotelcareer.ch${GRACE_HOTELCAREER_PROFILE_PATH}/"></head><body>
  <ul id="companyProfileTabBar"><li data-js-tab="jobs">Offres</li></ul>
  <div id="companyProfileJobsSmall"><div class="companyProfileHeading">Offres</div><div class="companyProfileContent">
  Nous n'avons aucune offre d'emploi qui corresponde à vos critères pour le moment. Lorsque ce sera le cas, elles seront affichées ici.
  </div></div></body></html>`;

describe('grace-job-parser', () => {
  it('prefers the rich jobDesigner container over the short meta teaser', () => {
    const description = selectGraceDescription({
      metaDesc: 'Looking for a job as Front Office Supervisor? Start your new career!',
      containerText: `WHO WE NEED We are looking for ambitious talents who will become the shapers of the new reborn legendary hotel in one of the most prestigious alpine resorts in the world.
        WHAT WILL YOU DO? Maintain highest standards of a 5* superior hotel reception, ensure outstanding customer care, be a role model for the team and create memorable guest experiences.
        YOUR PROFILE You have hospitality experience, lead with example, take ownership and enjoy working in a fast-paced luxury environment.`,
    });

    expect(description).toContain('WHO WE NEED');
    expect(description).toContain('WHAT WILL YOU DO?');
    expect(description.length).toBeGreaterThan(280);
    expect(description).not.toBe('Looking for a job as Front Office Supervisor? Start your new career!');
  });

  it('falls back to the meta description when no richer content exists', () => {
    const description = selectGraceDescription({
      metaDesc: 'Looking for a job as Concierge? Start your new career!',
      containerText: '',
      mainText: '',
      bodyText: '',
    });

    expect(description).toBe('Looking for a job as Concierge? Start your new career!');
  });
});

describe('grace listing completeness gate (#5200)', () => {
  it('reads the source-declared total out of the profile tab label', () => {
    // Verbatim tab text captured from the live page on 2026-08-06.
    expect(parseDeclaredJobTotal('Job offers (1)Jobs')).toBe(1);
    expect(parseDeclaredJobTotal('Job offers (14)')).toBe(14);
    expect(parseDeclaredJobTotal('Jobangebote (7)')).toBe(7);
    expect(parseDeclaredJobTotal('Job offers (0)')).toBe(0);
  });

  it('returns null when the counter is absent or unparseable', () => {
    expect(parseDeclaredJobTotal('')).toBeNull();
    expect(parseDeclaredJobTotal('Job offers')).toBeNull();
    expect(parseDeclaredJobTotal('Images & Video')).toBeNull();
    expect(parseDeclaredJobTotal('Offres (0) Jobs (2)')).toBeNull();
  });

  // THE REGRESSION. Before the fix, `discoverListings()` rejected only a
  // literally empty result, so extracting 1 anchor when the source declares 14
  // exited 0 and wrote a 7% slice; nothing noticed until the shrink guard
  // rejected the write downstream.
  it('rejects a partial extraction instead of reporting success', () => {
    expect(() =>
      reconcileGraceListings({
        extracted: [{ title: 'Restaurant Supervisor (m/w)' }],
        declaredTotal: 14,
        declaredTotalRaw: 'Job offers (14)',
      }),
    ).toThrow(/incomplete extraction.*declares 14 item\(s\).*matched 1/s);
  });

  it('accepts an extraction that matches the declared total', () => {
    const result = reconcileGraceListings({
      extracted: [{ title: 'Restaurant Supervisor (m/w)' }],
      declaredTotal: 1,
      declaredTotalRaw: 'Job offers (1)',
    });
    expect(result).toEqual({ extractedCount: 1, declaredTotal: 1, verified: true });
  });

  // A verifier that cannot verify must not report green.
  it('refuses when the counter itself cannot be located', () => {
    expect(() =>
      reconcileGraceListings({ extracted: [{ title: 'a' }, { title: 'b' }], declaredTotal: null }),
    ).toThrow(/completeness unverifiable/);
  });

  it('names the escape hatch in the failure message', () => {
    expect(() => reconcileGraceListings({ extracted: [], declaredTotal: 14 })).toThrow(
      /JOBS_GRACE_SKIP_COUNT_CHECK=1/,
    );
  });

  it('honours the documented escape hatch without claiming verification', () => {
    const result = reconcileGraceListings({
      extracted: [{ title: 'a' }],
      declaredTotal: 14,
      skipCountCheck: true,
    });
    expect(result.verified).toBe(false);
    expect(result.extractedCount).toBe(1);
  });

  it('accepts a source-attested French employer zero only when the listing count is absent', () => {
    expect(canUseGraceEmployerPageZero({ extracted: [], declaredTotal: null, declaredTotalRaw: 'Offres' })).toBe(true);
    expect(graceListingZeroEvidence({
      extracted: [],
      declaredTotal: null,
      declaredTotalRaw: 'Offres',
      employerPageHtml: GRACE_FR_ZERO_PAGE,
    })).toContain('https://fr.hotelcareer.ch/emploi/grace-la-margna-st-moritz-120155');
  });

  it('accepts Hotelcareer-declared zero and rejects rows, positive counts, and malformed numeric counts', () => {
    expect(graceListingZeroEvidence({ extracted: [], declaredTotal: 0, declaredTotalRaw: 'Offres (0)' }))
      .toContain('declared zero active offers');
    expect(graceListingZeroEvidence({ extracted: [], declaredTotal: 0, declaredTotalRaw: 'Offres (0) Jobs (2)' })).toBeNull();
    expect(graceListingZeroEvidence({
      extracted: [{ title: 'Receptionist' }],
      declaredTotal: 0,
      declaredTotalRaw: 'Offres (0)',
      employerPageHtml: GRACE_FR_ZERO_PAGE,
    })).toBeNull();
    expect(graceListingZeroEvidence({
      extracted: [],
      declaredTotal: 1,
      declaredTotalRaw: 'Offres (1)',
      employerPageHtml: GRACE_FR_ZERO_PAGE,
    })).toBeNull();
    expect(canUseGraceEmployerPageZero({ extracted: [], declaredTotal: null, declaredTotalRaw: 'Offres (1x)' })).toBe(false);
  });

  it('keeps an absent total fail-closed when the profile page is wrong or lacks its exact empty statement', () => {
    expect(graceListingZeroEvidence({ extracted: [], declaredTotal: null, declaredTotalRaw: 'Offres' })).toBeNull();
    expect(graceListingZeroEvidence({
      extracted: [],
      declaredTotal: null,
      declaredTotalRaw: 'Offres',
      employerPageHtml: GRACE_FR_ZERO_PAGE.replace(GRACE_HOTELCAREER_PROFILE_PATH, '/emploi/other-hotel-120155'),
    })).toBeNull();
    expect(graceListingZeroEvidence({
      extracted: [],
      declaredTotal: null,
      declaredTotalRaw: 'Offres',
      employerPageHtml: GRACE_FR_ZERO_PAGE.replace(
        "Nous n'avons aucune offre d'emploi qui corresponde à vos critères pour le moment",
        'Les offres sont en cours de chargement',
      ),
    })).toBeNull();
    expect(() => reconcileGraceListings({ extracted: [], declaredTotal: null, declaredTotalRaw: 'Offres' }))
      .toThrow(/completeness unverifiable/);
  });
});

describe('assertExtractionComplete (shared primitive, #5200)', () => {
  it('passes when extraction matches the declared total', () => {
    expect(assertExtractionComplete({ label: 'x', extractedCount: 14, declaredTotal: 14 })).toEqual({
      extractedCount: 14,
      declaredTotal: 14,
      verified: true,
    });
  });

  it('throws on under-extraction, the silent-partial-failure case', () => {
    expect(() => assertExtractionComplete({ label: 'x', extractedCount: 1, declaredTotal: 14 })).toThrow(
      /\[x\] incomplete extraction/,
    );
  });

  // Over-extraction is equally a selector bug (matching nav/related links).
  it('throws on over-extraction too', () => {
    expect(() => assertExtractionComplete({ label: 'x', extractedCount: 20, declaredTotal: 14 })).toThrow(
      /incomplete extraction/,
    );
  });

  it('treats a missing declared total as a failure, not a free pass', () => {
    expect(() => assertExtractionComplete({ label: 'x', extractedCount: 5 })).toThrow(
      /completeness unverifiable/,
    );
    expect(() =>
      assertExtractionComplete({ label: 'x', extractedCount: 5, declaredTotal: Number.NaN }),
    ).toThrow(/completeness unverifiable/);
  });

  it('allows a legitimate zero when the source declares zero', () => {
    expect(assertExtractionComplete({ label: 'x', extractedCount: 0, declaredTotal: 0 }).verified).toBe(true);
  });
});

describe('grace shrink-guard probe classification (#5200)', () => {
  it('recognises the real hotelcareer tombstone as definitive evidence', () => {
    const verdict = classifyGraceProbe({
      status: 200,
      finalUrl: DETAIL_URL,
      bodyText: LIVE_TOMBSTONE_EN,
      pageTitle: 'Job offer: Sommelier - be the master of bottles in St. Moritz',
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.definitive).toBe(true);
    expect(verdict.reason).toContain('job ad is no longer available');
  });

  it('recognises the German tombstone (interposed "leider")', () => {
    const verdict = classifyGraceProbe({
      status: 200,
      finalUrl: DETAIL_URL.replace('.com', '.de'),
      bodyText: LIVE_TOMBSTONE_DE,
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.definitive).toBe(true);
  });

  // hotelcareer bounces some expired ads to a role search page, NOT to the
  // company listing URL the old exact-match check looked for.
  it('treats a redirect off the job-detail URL shape as definitive', () => {
    const verdict = classifyGraceProbe({
      status: 200,
      finalUrl: 'https://www.hotelcareer.com/jobs/barkeeper-st-moritz',
      bodyText: 'Jobs and vacancies as Barkeeper in St. Moritz',
      pageTitle: 'Jobs and vacancies as Barkeeper in St. Moritz | Hotelcareer',
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.definitive).toBe(true);
    expect(verdict.reason).toMatch(/^redirect-off-detail:/);
  });

  it('leaves a live job alone', () => {
    const verdict = classifyGraceProbe({
      status: 200,
      finalUrl:
        'https://www.hotelcareer.com/jobs/grace-la-margna-st-moritz-120155/restaurant-supervisor-m-w-4016125',
      bodyText: LIVE_OPEN_JOB,
      pageTitle: 'Job offer: Restaurant Supervisor in St. Moritz at Grace La Margna St Moritz',
    });
    expect(verdict.valid).toBe(true);
    expect(verdict.definitive).toBeUndefined();
  });

  it('still honours 404/410', () => {
    expect(classifyGraceProbe({ status: 404, finalUrl: DETAIL_URL })).toMatchObject({
      valid: false,
      definitive: true,
      reason: 'http-404',
    });
  });

  // Fail-open: a blocked probe can never masquerade as proof a job is gone.
  it('never treats an unresolved anti-bot challenge as evidence', () => {
    const verdict = classifyGraceProbe({
      status: 200,
      finalUrl: 'https://www.hotelcareer.com/lzjHXqtgM/_EONDI/6/challenge',
      bodyText: 'Challenge Validation processing your request',
      pageTitle: 'Challenge Validation',
    });
    expect(verdict.valid).toBe(true);
    expect(verdict.definitive).toBeUndefined();
    expect(verdict.reason).toBe('challenge-unresolved');
  });

  it('knows the hotelcareer job-detail URL shape', () => {
    expect(isGraceJobDetailUrl(DETAIL_URL)).toBe(true);
    expect(isGraceJobDetailUrl(DETAIL_URL + '?rltr=comp')).toBe(true);
    expect(isGraceJobDetailUrl('https://www.hotelcareer.com/jobs/grace-la-margna-st-moritz-120155')).toBe(false);
    expect(isGraceJobDetailUrl('https://www.hotelcareer.com/jobs/barkeeper-st-moritz')).toBe(false);
  });
});

describe('selectGraceDescription keeps the list structure (flat 9/11)', () => {
  it('collapses whitespace per line, not across lines', () => {
    // Section texts as the detail extractor emits them for
    // hotelcareer.com/jobs/grace-la-margna-st-moritz-120155/bartender-…-4026698 (2026-09-29).
    const description = selectGraceDescription({
      sectionTexts: [
        'WHO WE NEED\nWe are looking for ambitious talents who will become the shapers of the new reborn legendary hotel in one of the most prestigious alpine resorts in the world.',
        'WHAT WILL YOU DO?\n- Rock the drinks at our bars\n- You share your passion about Drinks  &  Food with our guests\n- Make sure our Bar always look perfect for our guests',
        'YOUR +sides\n- Your german level is on fire\n- You are a team player and enjoy helping others',
      ],
    });
    expect(description).toContain('WHAT WILL YOU DO?\n- Rock the drinks at our bars\n- You share your passion about Drinks & Food with our guests');
    expect(description).toContain('\n\nYOUR +sides\n- Your german level is on fire');
  });

  it('still trims the application chrome after the posting', () => {
    const description = selectGraceDescription({
      sectionTexts: ['WHAT WILL YOU DO?\n- Rock the drinks at our bars\n- Take ownership and provide personalised services to every single guest of the hotel, every day of the season\nStart application\ncompany profile'],
    });
    expect(description).not.toMatch(/Start application|company profile/);
    expect(description).toMatch(/^WHAT WILL YOU DO\?\n- Rock the drinks/);
  });
});

// The padding enrichDescription() used to append below 150 characters (verbatim).
const GRACE_PADDING = 'Bartender Open position at Grace La Margna St Moritz in St. Moritz, Graubünden, Switzerland. Industry: Tourism & Hospitality. Grace La Margna St Moritz is a luxury hotel in the heart of St. Moritz, part of the Grace Hotels collection. Apply on hotelcareer.com for this opportunity.';
const GRACE_SOURCE = [
  'WHO WE NEED',
  'We are looking for ambitious talents who will become the shapers of the new reborn legendary hotel in one of the most prestigious alpine resorts in the world. Are you expecting more than a job? Then let’s GRACE together!',
  '',
  'WHAT WILL YOU DO?',
  '- Rock the drinks at our bars',
  '- You share your passion about Drinks & Food with our guests',
  '- Make sure our Bar always look perfect for our guests',
  '- Create memorable, lasting and individual experiences',
].join('\n');

describe('Grace source-only rule (review #10348: no padding)', () => {
  const job = (description: string) => ({ url: 'u', sourceLang: 'en', description, descriptionByLocale: description ? { en: description } : {} });

  it('recognises the padding, not the posting', () => {
    expect(isGraceInventedText(GRACE_PADDING)).toBe(true);
    expect(isGraceInventedText(GRACE_SOURCE)).toBe(false);
  });

  it('publishes a source body of 50+ words as is', () => {
    expect(resolveGraceJobBody(job(GRACE_SOURCE), null)?.description).toBe(GRACE_SOURCE);
  });

  it('under 50 words: the stored source text, else not published', () => {
    const short = 'WHAT WILL YOU DO?\n- Rock the drinks at our bars';
    expect(resolveGraceJobBody(job(short), job(GRACE_SOURCE))?.description).toBe(GRACE_SOURCE);
    expect(resolveGraceJobBody(job(short), null)).toBeNull();
    expect(resolveGraceJobBody(job(''), job(GRACE_PADDING))).toBeNull();
  });

  it('clears padding copies from the locale slots', () => {
    const merged = { descriptionByLocale: { en: GRACE_SOURCE, it: GRACE_PADDING } };
    expect(clearGraceInventedSlots(merged)).toBe(1);
    expect(merged.descriptionByLocale).toEqual({ en: GRACE_SOURCE });
  });
});
