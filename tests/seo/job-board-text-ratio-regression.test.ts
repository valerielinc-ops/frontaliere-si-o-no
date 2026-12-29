/**
 * job-board-text-ratio-regression.test.ts
 *
 * Regression test for the "low text-to-HTML ratio" Semrush gate on job-board
 * landing pages. Apr 2026 audit found 824/3 city/sector/type pages below the
 * 10 % threshold; the fix added a city-/sector-aware commuter prose block
 * via `renderJobBoardCommuterContext`. This test calls the helper directly
 * and verifies that a sample emit produces visible-text-to-HTML ratio >12 %
 * (2pt margin above the Semrush gate of 10 %).
 *
 * If this test starts failing, do NOT lower the threshold (CLAUDE.md rule
 * 1: zero tolerance). Investigate why the helper produced less prose and
 * fix the root cause.
 */

import { describe, expect, it } from 'vitest';
import { renderJobBoardCommuterContext, renderSearchQueryIntro } from '../../build-plugins/shared/jobBoardCommuterContext';
import {
  renderJobBoardListingDensityProse,
  renderListingPaginationProse,
  renderRecencyHubProse,
} from '../../build-plugins/shared/jobListingProse';

/**
 * Strip HTML to its visible-text portion using the same heuristic Semrush
 * documents for "Low text-to-HTML ratio" — mirrors `extractVisibleText`
 * in scripts/audit-text-html-ratio.mjs.
 */
function extractVisibleText(html: string): string {
  let s = html;
  s = s.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function ratio(html: string): number {
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  const text = extractVisibleText(html);
  const textBytes = Buffer.byteLength(text, 'utf8');
  return (textBytes / Math.max(htmlBytes, 1)) * 100;
}

const RATIO_FLOOR_PCT = 12; // 2pt margin above Semrush 10 % gate

describe('renderJobBoardCommuterContext — text-to-HTML ratio', () => {
  it('listing-density prose adds substantive visible text for heavy job-board lists', () => {
    const block = renderJobBoardListingDensityProse('en', {
      subject: 'Engineering jobs',
      location: 'Ticino',
      resultCount: 30,
      companyCount: 18,
      locationCount: 7,
      pageLabel: '3',
    });
    expect(block).toContain('Engineering jobs');
    expect(block).toContain('30');
    expect(block.length).toBeGreaterThan(1_800);
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('Lugano IT city landing: text >12 % of standalone block HTML', () => {
    const block = renderJobBoardCommuterContext({ locale: 'it', location: 'Lugano' });
    expect(block.length).toBeGreaterThan(2_000);
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('Mendrisio IT sector × location landing: substantive prose with sector name interpolated', () => {
    const block = renderJobBoardCommuterContext({
      locale: 'it',
      location: 'Mendrisio',
      sectorOrType: 'sanità',
    });
    expect(block).toContain('Mendrisio');
    // Confirm the sector label flows into a question for relevance.
    expect(block).toContain('sanità');
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('Locarno DE city landing: German locale carries city-specific commute guidance', () => {
    const block = renderJobBoardCommuterContext({ locale: 'de', location: 'Locarno' });
    // German locale must surface methodology + commute paragraphs.
    expect(block).toContain('Locarno');
    expect(block).toContain('Grenzgänger');
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('Bellinzona FR sector × location landing: French locale produces FAQ + scenario', () => {
    const block = renderJobBoardCommuterContext({
      locale: 'fr',
      location: 'Bellinzona',
      sectorOrType: 'finance',
    });
    expect(block).toContain('Bellinzona');
    expect(block).toContain('frontalier');
    // FAQ marker (4 questions emitted as <details>).
    expect((block.match(/<details/g) || []).length).toBeGreaterThanOrEqual(4);
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('omitCommute=true pages (today/category): general-Ticino prose still passes the gate', () => {
    const block = renderJobBoardCommuterContext({
      locale: 'en',
      location: 'Ticino',
      sectorOrType: 'Healthcare',
      omitCommute: true,
    });
    expect(block).toContain('Ticino');
    expect(block).toContain('20 km');
    expect(ratio(block)).toBeGreaterThan(RATIO_FLOOR_PCT);
  });

  it('renderJobBoardCommuterContext is deterministic across calls (no Date.now / Math.random)', () => {
    const a = renderJobBoardCommuterContext({ locale: 'it', location: 'Lugano' });
    const b = renderJobBoardCommuterContext({ locale: 'it', location: 'Lugano' });
    expect(a).toBe(b);
  });

  it('renders Ticino entity contexts uncached and keeps each entity name', () => {
    const first = renderJobBoardCommuterContext({
      locale: 'en',
      location: 'Ticino',
      cantonDisplay: 'Ticino',
      cantonSlot: 'company-landing',
      cantonEntityName: 'Alpha Entity',
    });
    const second = renderJobBoardCommuterContext({
      locale: 'en',
      location: 'Ticino',
      cantonDisplay: 'Ticino',
      cantonSlot: 'company-landing',
      cantonEntityName: 'Beta Entity',
    });

    expect(first).toContain('Alpha Entity');
    expect(second).toContain('Beta Entity');
    expect(second).not.toContain('Alpha Entity');
    expect(second).not.toBe(first);
  });

  it('does not retain entity-specific contexts past the shared cache cap', () => {
    let first = '';
    let last = '';
    for (let i = 0; i <= 30_000; i += 1) {
      const html = renderJobBoardCommuterContext({
        locale: 'de',
        location: 'Zug',
        omitCommute: true,
        cantonDisplay: 'Zug',
        cantonSlot: 'company-landing',
        cantonEntityName: `Azienda ${i} — Zug`,
      });
      if (i === 0) first = html;
      if (i === 30_000) last = html;
    }
    expect(first).toContain('Azienda 0 — Zug');
    expect(last).toContain('Azienda 30000 — Zug');
    expect(last).not.toBe(first);
  });
});

describe('listing prose factual claims', () => {
  const unsupportedSources = /JobUp|JobScout24|Talentry|ServiceNow|BancaStato|\bBSI\b|\bATS\b/i;
  const unsupportedFigures = /\b(?:2\s*[-–]\s*6|30\s*[-–]\s*45|5\s*[-–]\s*8)\b|\b(?:2|7(?:[.,]5)?|13|14)\s*%|\b0[.,]97\b|\b[23][’',. ](?:400|000)\b/i;
  const unsupportedPromises = /saturi la posizione|saturates? the position|bevor die Stelle überlaufen|sature le poste|under 2 seconds|sotto i 2 secondi|unter 2 Sekunden|moins de 2 secondes|rinnovo (?:del )?permesso G (?:è )?gratuito|(?:G.permit )?renewal is free|Verlängerung ist kostenlos|renouvellement est gratuit|maggioranza dei datori|most employers|meisten Arbeitgeber|majorité des employeurs/i;

  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    it(`uses supported copy across all listing angles and commuter scopes (${locale})`, () => {
      const variants = [0, 1, 2].map((seed) => renderListingPaginationProse(locale, seed));
      expect(new Set(variants).size).toBe(3);
      for (const variant of variants) {
        expect(extractVisibleText(variant).split(/\s+/).length).toBeGreaterThan(50);
      }

      const queryIntros = ['job0', 'job1', 'job2', 'job3', 'job6'].map((query) =>
        renderSearchQueryIntro(locale, query, 3, [], [], 'svizzera').replaceAll(query, 'query'),
      );
      expect(new Set(queryIntros).size).toBe(3);
      const blocks = [
        ...variants,
        renderRecencyHubProse(locale, 1),
        renderRecencyHubProse(locale, 3),
        renderJobBoardCommuterContext({ locale, location: 'Lugano' }),
        renderJobBoardCommuterContext({ locale, location: 'Ticino' }),
        renderJobBoardCommuterContext({ locale, location: 'Svizzera' }),
        renderJobBoardListingDensityProse(locale, {
          subject: 'Logistica',
          location: 'Lugano',
          resultCount: 30,
          companyCount: 18,
          locationCount: 7,
        }),
        ...queryIntros,
      ];
      for (const html of blocks) {
        const copy = extractVisibleText(html);
        expect(copy).not.toMatch(unsupportedSources);
        expect(copy).not.toMatch(unsupportedFigures);
        expect(copy).not.toMatch(unsupportedPromises);
      }
      expect(variants[0]).toContain('Job-Room');
    });
  }
});
