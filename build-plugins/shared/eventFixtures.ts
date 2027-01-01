/**
 * Matches of a sports day (`fixtures`, scripts/lib/guidle-sport.mjs): the list
 * on the event page and the one-line summary of the cards and the metadata.
 */
import { SPORTS, colonOf } from '../../scripts/lib/sports-days.mjs';
import { escHtml } from './htmlEscape';

export type EventFixturesLocale = 'it' | 'en' | 'de' | 'fr';

export interface EventFixture {
  code: string;
  url: string;
  /** `HH:MM`, only when the source states it. */
  time?: string;
  league?: string;
  home: string;
  away: string;
}

interface SportsDay {
  sport?: string;
  fixtures?: EventFixture[];
}

const HEADING: Record<EventFixturesLocale, string> = {
  it: 'Partite della giornata',
  en: 'Matches of the day',
  de: 'Spiele des Tages',
  fr: 'Matchs du jour',
};

const COUNTED: Record<EventFixturesLocale, [one: string, many: string]> = {
  it: ['partita', 'partite'],
  en: ['match', 'matches'],
  de: ['Spiel', 'Spiele'],
  fr: ['match', 'matchs'],
};

function teams(match: EventFixture): string {
  return `${match.home} – ${match.away}`;
}

/** «Unihockey, 3 partite: 09:00 UHC Ascona – Regazzi Verbano, …», or nothing for any other event. */
export function eventFixturesSummary({ sport, fixtures }: SportsDay, locale: EventFixturesLocale): string {
  const name = SPORTS[sport as keyof typeof SPORTS]?.[locale];
  if (!name || !fixtures?.length) return '';
  const matches = fixtures.map((match) => [match.time, teams(match)].filter(Boolean).join(' '));
  const count = `${fixtures.length} ${COUNTED[locale][fixtures.length === 1 ? 0 : 1]}`;
  return `${name}, ${count}${colonOf(locale)}${matches.join(', ')}`;
}

/** The list of the matches, each linked to its page at the source. */
export function renderEventFixtures(
  { fixtures }: SportsDay,
  locale: EventFixturesLocale,
  linkFor: (url: string) => string,
): string {
  if (!fixtures?.length) return '';
  const rows = fixtures.map((match) => {
    const facts = [match.time, match.league].filter(Boolean).join(' · ');
    return `<li class="py-2">${facts ? `<span class="block text-sm text-subtle">${escHtml(facts)}</span>` : ''}`
      + `<a class="ev-lnk" href="${escHtml(linkFor(match.url))}" rel="noopener" target="_blank">${escHtml(teams(match))}</a></li>`;
  }).join('');
  return `<section class="mt-8" data-event-fixtures><h2 class="ev-h2b">${escHtml(HEADING[locale])}</h2>`
    + `<ul class="mt-3 list-none divide-y divide-edge p-0">${rows}</ul></section>`;
}
