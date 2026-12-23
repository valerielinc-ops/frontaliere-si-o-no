/**
 * What the site says about the border waits, in words: how often they are
 * measured (from the collection calendar, never «every 15 minutes») and no
 * hand-written figure of minutes spent in the queue.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isTrafficCollectionSlot } from '../functions/src/lib/trafficCollectionCalendar.js';
import { BORDER_WAIT_CADENCE, WEEKDAY_COLLECTIONS, WEEKEND_COLLECTIONS } from '../scripts/lib/border-wait-cadence.mjs';
import { buildBorderWaitRankingArticle } from '../scripts/lib/border-wait-ranking-content.mjs';
import { BORDER_WAIT_LOCALES, buildOggiPath, buildRootHubPath } from '../build-plugins/borderWaitData';
import { renderPage } from '../build-plugins/borderWaitMapPlugin';
import { COPY, generateBorderWaitPages, type BorderWaitCurrent } from '../build-plugins/borderWaitPagesPlugin';
import itCore from '../services/locales/it-core';
import enCore from '../services/locales/en-core';
import deCore from '../services/locales/de-core';
import frCore from '../services/locales/fr-core';
import itGuide from '../services/locales/it-guide';
import enGuide from '../services/locales/en-guide';
import deGuide from '../services/locales/de-guide';
import frGuide from '../services/locales/fr-guide';
import itNsFaq from '../services/locales/it-ns-faq';
import enNsFaq from '../services/locales/en-ns-faq';
import deNsFaq from '../services/locales/de-ns-faq';
import frNsFaq from '../services/locales/fr-ns-faq';

// The typical waits are refreshed after every collection: here nothing has been measured yet.
vi.mock('../data/border-wait-averages.json', () => ({ default: {} }));

const WEDNESDAY = '2026-07-22';
const SATURDAY = '2026-07-25';
const TODAY = new Date(`${WEDNESDAY}T18:30:00Z`);
const NO_READING = { updatedAt: null, perCrossing: {} } as unknown as BorderWaitCurrent;

/** Quarter of an hour by quarter of an hour, so a denser calendar is counted too. */
const slotsOf = (day: string) => Array.from({ length: 96 }, (_, i) => new Date(Date.parse(`${day}T00:00:00Z`) + i * 900_000))
  .filter(isTrafficCollectionSlot).length;

const EVERY_QUARTER = /(ogni|every|alle|toutes les)\s+15\s*(min|Min)/;

describe('border-wait cadence', () => {
  it('declares the number of collections the calendar really runs', () => {
    expect(slotsOf(WEDNESDAY)).toBe(WEEKDAY_COLLECTIONS);
    expect(slotsOf(SATURDAY)).toBe(WEEKEND_COLLECTIONS);
    const words = { it: ['otto', 'quattro'], en: ['eight', 'four'], de: ['achtmal', 'viermal'], fr: ['huit', 'quatre'] };
    for (const locale of BORDER_WAIT_LOCALES) {
      for (const word of words[locale]) expect(BORDER_WAIT_CADENCE[locale]).toContain(word);
    }
  });

  const pages = generateBorderWaitPages({ current: NO_READING, history: [], today: TODAY });

  it.each(BORDER_WAIT_LOCALES)('says it on the crossing pages, the hub, the map and the ranking (%s)', (locale) => {
    const ranking = buildBorderWaitRankingArticle({
      ranking: [{ slug: 'chiasso-brogeda', avgMinutes: 7, totalSamples: 90, rank: 1 }],
      trend: {}, funFacts: null, movers: { improved: [], worsened: [] },
      weekStart: '2026-07-15', weekEnd: WEDNESDAY, todayIso: WEDNESDAY,
    }).content[locale];
    const texts = {
      crossing: pages[buildOggiPath(locale, 'chiasso-brogeda')],
      hub: pages[buildRootHubPath(locale)],
      map: renderPage({ locale, dateStamp: WEDNESDAY, today: TODAY, current: { updatedAt: null, perCrossing: {} } }).html,
      ranking: JSON.stringify(ranking),
    };
    for (const [page, text] of Object.entries(texts)) {
      expect(text, page).toContain(BORDER_WAIT_CADENCE[locale]);
      expect(text, page).not.toMatch(EVERY_QUARTER);
    }
  });

  it.each(BORDER_WAIT_LOCALES)('writes no minutes on the page of a crossing without readings (%s)', (locale) => {
    const visible = pages[buildOggiPath(locale, 'chiasso-brogeda')]
      .replace(/<(style|svg)[\s\S]*?<\/\1>/g, ' ')
      .replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/g, ' ')
      .replace(/<[^>]+>/g, ' ');
    expect(visible.match(/.{0,60}\d+\s*(?:min\b|minut)[^<]{0,30}/gi) ?? []).toEqual([]);
  });

  it.each(BORDER_WAIT_LOCALES)('names on the map the «typical wait» with the label of the crossing pages (%s)', (locale) => {
    const map = renderPage({ locale, dateStamp: WEDNESDAY, today: TODAY, current: { updatedAt: null, perCrossing: {} } }).html;
    for (const label of [COPY[locale].typicalMorningLabel, COPY[locale].typicalEveningLabel]) {
      expect(map).toContain(label.replace(/\s*\(.*$/, ''));
    }
  });

  // `compute-border-wait-averages.mjs` keeps every day of its window and filters
  // by Swiss hour only: the map must not promise a Monday-to-Friday figure.
  it.each(BORDER_WAIT_LOCALES)('says that the «typical wait» covers every day of the week (%s)', (locale) => {
    const averages = readFileSync(resolve(__dirname, '../scripts/compute-border-wait-averages.mjs'), 'utf8');
    expect(averages).not.toMatch(/weekday|getUTCDay|getDay/i);
    const days = averages.match(/ROLLING_DAYS = (\d+)/)?.[1];
    const map = renderPage({ locale, dateStamp: WEDNESDAY, today: TODAY, current: { updatedAt: null, perCrossing: {} } }).html;
    const label = COPY[locale].typicalMorningLabel.replace(/\s*\(.*$/, '');
    // The card is the only text of the map that quotes the label of the morning wait.
    const card = map.split(/<[^>]+>/).find((text) => text.includes(label));
    expect(card).toMatch(/tutti i giorni della settimana|every day of the week|allen Wochentagen|tous les jours de la semaine/);
    expect(card).toContain(days);
    expect(card).not.toMatch(/luned|Monday|Montag|lundi/);
  });
});

describe('hand-written texts about the border', () => {
  // Every file that once carried an invented queue («15-30 min», «fino a 40 minuti»).
  const SOURCES = [
    'build-plugins/editorialContent.ts',
    'build-plugins/shared/jobBoardCommuterContext.ts',
    'build-plugins/staticPagesPlugin.ts',
    'components/guide/TrafficAlerts.tsx',
    'components/shared/LeadMagnetCTA.tsx',
    'data/faq-hub/category-trasporti.ts',
    'services/seo/faq-translations.ts',
    'services/seo/seo-pages.ts',
  ];
  const WAIT = String.raw`(?:attes[ae]|cod[ae]|temp[oi] valico|waits?|waiting times?|queues?|wartezeit(?:en)?|warteschlangen?|stau|attentes?|files?)`;
  const MINUTES = String.raw`\d+(?:\s?(?:[-–/]|\\u2013|a|à|to|bis)\s?\d+)?\s?min`;
  const INVENTED = new RegExp(String.raw`\b${WAIT}\b[^.;|<]{0,60}?\b${MINUTES}|\b${MINUTES}[a-zà-ü]*\.?,?\s(?:di |of |de |d['’])?${WAIT}\b`, 'gi');

  it.each(SOURCES)('%s gives no minutes of queue', (file) => {
    const source = readFileSync(resolve(__dirname, '..', file), 'utf8');
    expect(source.match(INVENTED) ?? []).toEqual([]);
    expect(source.match(/TomTom[^.]{0,60}15\s*Min|15\s*min[^.]{0,40}TomTom/gi) ?? []).toEqual([]);
  });

  // The only thing that runs every quarter of an hour in these texts is a shuttle or a train.
  const quarterHourClaims = (text: string) => (text.match(/[^.;|<>`\n]*(?:ogni|every|alle|toutes les)\s+(?:15|quindici|fifteen|fünfzehn|quinze)[\s-]*min[^.;|<>`\n]*/gi) ?? [])
    .filter((sentence) => !/navett|shuttle|TILO/i.test(sentence));

  it.each([...SOURCES, 'public/llms.txt', 'public/llms-full.txt', 'public/embed/border-wait-widget.html'])('%s does not claim a reading every 15 minutes', (file) => {
    expect(quarterHourClaims(readFileSync(resolve(__dirname, '..', file), 'utf8'))).toEqual([]);
  });

  const APP = {
    it: { ...itCore, ...itGuide, ...itNsFaq },
    en: { ...enCore, ...enGuide, ...enNsFaq },
    de: { ...deCore, ...deGuide, ...deNsFaq },
    fr: { ...frCore, ...frGuide, ...frNsFaq },
  } as Record<(typeof BORDER_WAIT_LOCALES)[number], Record<string, string>>;

  it.each(BORDER_WAIT_LOCALES)('the app texts quote the real cadence and no minutes of queue (%s)', (locale) => {
    const texts = APP[locale];
    expect(texts['traffic.chiassoEditorial.p4']).toContain(BORDER_WAIT_CADENCE[locale]);
    expect(texts['faq.questions.daily.a1']).not.toMatch(/\d/);
    expect(Object.values(texts).join(' | ').match(INVENTED) ?? []).toEqual([]);
    expect(quarterHourClaims(Object.values(texts).join(' | '))).toEqual([]);
  });
});
