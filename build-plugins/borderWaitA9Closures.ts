/**
 * Planned closures of the Italian A9 on the Chiasso border page.
 *
 * Input: data/a9-closures.json (scripts/collect-a9-closures.mjs). The page is
 * static while closures begin and end, so a small script hides the ones that
 * are over and, past the maximum age, replaces the list with "not available".
 */
import { formatSourceDate } from '../services/dataFreshness';
import {
  A9_CLOSURES_HORIZON_DAYS,
  A9_CLOSURES_MAX_AGE_MS,
  A9_CLOSURES_PAGE_URL,
  A9_CLOSURES_SCHEMA_VERSION,
} from '../scripts/lib/a9-closures.mjs';
import type { BorderWaitLocale } from './borderWaitData';
import { H2_STYLE } from './shared/seoContentTokens';

type Kind = 'stretch' | 'entry' | 'exit' | 'junction' | 'diversion';
type Direction = 'chiasso' | 'lainate' | 'both';
type Cause = 'works' | 'accident-repair' | 'oversize-transport';

export interface A9Closure {
  kind: Kind;
  direction: Direction;
  from: string;
  to: string | null;
  startsAt: string;
  endsAt: string;
  window: 'continuous' | 'daily';
  cause: Cause | null;
}

export interface A9ClosuresFile {
  schemaVersion: number;
  fetchedAt: string;
  closures: A9Closure[];
  unreadable: number;
}

interface A9Copy {
  heading: string;
  none: string;
  partial: string;
  unavailable: string;
  scope: string;
  source: string;
  readAt: (time: string) => string;
  where: Record<Kind, (from: string, to: string) => string>;
  direction: Record<Direction, string>;
  cause: Record<Cause, string>;
  continuous: (from: string, to: string) => string;
  daily: (firstDay: string, lastDay: string, from: string, to: string) => string;
}

const COPY: Record<BorderWaitLocale, A9Copy> = {
  it: {
    heading: 'Chiusure programmate sull’A9 tra Lainate, Como e Chiasso',
    none: `Nessuna chiusura in programma nei prossimi ${A9_CLOSURES_HORIZON_DAYS} giorni.`,
    partial: 'Alcuni avvisi non sono riportati qui: controlla la pagina ufficiale.',
    unavailable: 'Le chiusure programmate non sono disponibili in questo momento: controlla la pagina ufficiale.',
    scope: 'Riguarda l’autostrada in Italia, non l’attesa in dogana.',
    source: 'Fonte: Autostrade per l’Italia, chiusure previste',
    readAt: (time) => `Dato letto il ${time}.`,
    where: {
      stretch: (from, to) => `Tratto chiuso fra ${from} e ${to}`,
      entry: (from) => `Entrata di ${from} chiusa`,
      exit: (from) => `Uscita di ${from} chiusa`,
      junction: (from) => `Allacciamento chiuso: ${from}`,
      diversion: (from) => `Deviazione a ${from}`,
    },
    direction: { chiasso: 'in direzione Chiasso', lainate: 'in direzione Lainate', both: 'nelle due direzioni' },
    cause: { works: 'lavori', 'accident-repair': 'riparazioni dopo un incidente', 'oversize-transport': 'trasporto eccezionale' },
    continuous: (from, to) => `Da ${from} a ${to}`,
    daily: (firstDay, lastDay, from, to) => `Dalle ${from} alle ${to}, ogni giorno da ${firstDay} a ${lastDay}`,
  },
  en: {
    heading: 'Planned closures on the A9 between Lainate, Como and Chiasso',
    none: `No closures planned in the next ${A9_CLOSURES_HORIZON_DAYS} days.`,
    partial: 'Some notices are not shown here: check the official page.',
    unavailable: 'Planned closures are not available right now: check the official page.',
    scope: 'This covers the motorway in Italy, not the wait at customs.',
    source: 'Source: Autostrade per l’Italia, planned closures (in Italian)',
    readAt: (time) => `Data read on ${time}.`,
    where: {
      stretch: (from, to) => `Closed between ${from} and ${to}`,
      entry: (from) => `${from} entrance closed`,
      exit: (from) => `${from} exit closed`,
      junction: (from) => `Junction closed: ${from}`,
      diversion: (from) => `Diversion at ${from}`,
    },
    direction: { chiasso: 'towards Chiasso', lainate: 'towards Lainate', both: 'in both directions' },
    cause: { works: 'roadworks', 'accident-repair': 'repairs after an accident', 'oversize-transport': 'oversize transport' },
    continuous: (from, to) => `From ${from} to ${to}`,
    daily: (firstDay, lastDay, from, to) => `From ${from} to ${to}, every day from ${firstDay} to ${lastDay}`,
  },
  de: {
    heading: 'Geplante Sperrungen auf der A9 zwischen Lainate, Como und Chiasso',
    none: `Keine Sperrungen in den nächsten ${A9_CLOSURES_HORIZON_DAYS} Tagen geplant.`,
    partial: 'Einige Meldungen sind hier nicht aufgeführt: Bitte die offizielle Seite prüfen.',
    unavailable: 'Die geplanten Sperrungen sind im Moment nicht verfügbar: Bitte die offizielle Seite prüfen.',
    scope: 'Betrifft die Autobahn in Italien, nicht die Wartezeit am Zoll.',
    source: 'Quelle: Autostrade per l’Italia, geplante Sperrungen (auf Italienisch)',
    readAt: (time) => `Datenstand: ${time}.`,
    where: {
      stretch: (from, to) => `Gesperrt zwischen ${from} und ${to}`,
      entry: (from) => `Einfahrt ${from} gesperrt`,
      exit: (from) => `Ausfahrt ${from} gesperrt`,
      junction: (from) => `Verbindung gesperrt: ${from}`,
      diversion: (from) => `Umleitung bei ${from}`,
    },
    direction: { chiasso: 'Richtung Chiasso', lainate: 'Richtung Lainate', both: 'in beiden Richtungen' },
    cause: { works: 'Bauarbeiten', 'accident-repair': 'Reparaturen nach einem Unfall', 'oversize-transport': 'Schwertransport' },
    continuous: (from, to) => `Von ${from} bis ${to}`,
    daily: (firstDay, lastDay, from, to) => `Von ${from} bis ${to}, täglich von ${firstDay} bis ${lastDay}`,
  },
  fr: {
    heading: 'Fermetures prévues sur l’A9 entre Lainate, Côme et Chiasso',
    none: `Aucune fermeture prévue dans les ${A9_CLOSURES_HORIZON_DAYS} prochains jours.`,
    partial: 'Certains avis ne figurent pas ici : consultez la page officielle.',
    unavailable: 'Les fermetures prévues ne sont pas disponibles pour le moment : consultez la page officielle.',
    scope: 'Cela concerne l’autoroute en Italie, pas l’attente à la douane.',
    source: 'Source : Autostrade per l’Italia, fermetures prévues (en italien)',
    readAt: (time) => `Données lues le ${time}.`,
    where: {
      stretch: (from, to) => `Tronçon fermé entre ${from} et ${to}`,
      entry: (from) => `Entrée de ${from} fermée`,
      exit: (from) => `Sortie de ${from} fermée`,
      junction: (from) => `Bretelle fermée : ${from}`,
      diversion: (from) => `Déviation à ${from}`,
    },
    direction: { chiasso: 'en direction de Chiasso', lainate: 'en direction de Lainate', both: 'dans les deux sens' },
    cause: { works: 'travaux', 'accident-repair': 'réparations après un accident', 'oversize-transport': 'convoi exceptionnel' },
    continuous: (from, to) => `Du ${from} au ${to}`,
    daily: (firstDay, lastDay, from, to) => `De ${from} à ${to}, tous les jours, du ${firstDay} au ${lastDay}`,
  },
};

const EXPIRY_JS = `<script>(function(){var s=document.querySelector('[data-a9-closures]');if(!s)return;var n=Date.now(),k=s.querySelector('[data-a9-known]'),u=s.querySelector('[data-a9-unavailable]'),r=s.querySelectorAll('[data-a9-ends]'),left=0;for(var i=0;i<r.length;i++){if(+r[i].getAttribute('data-a9-ends')<=n)r[i].hidden=true;else left++;}if(k&&u&&(n-s.getAttribute('data-a9-closures')>${A9_CLOSURES_MAX_AGE_MS}||(r.length&&!left))){k.hidden=true;u.hidden=false;}})();</script>`;

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The copy when it can still be trusted at `today`, otherwise null. */
function usableFile(file: A9ClosuresFile | null | undefined, today: Date): A9ClosuresFile | null {
  if (file?.schemaVersion !== A9_CLOSURES_SCHEMA_VERSION || !Array.isArray(file.closures)) return null;
  const age = today.getTime() - Date.parse(file.fetchedAt);
  // A deploy stamps its build a little before it checks out the data.
  return age > -A9_CLOSURES_MAX_AGE_MS && age <= A9_CLOSURES_MAX_AGE_MS ? file : null;
}

function when(closure: A9Closure, locale: BorderWaitLocale, copy: A9Copy): string {
  const format = (value: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, { timeZone: 'Europe/Zurich', ...options }).format(new Date(value));
  const day: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  const { startsAt, endsAt } = closure;
  return closure.window === 'daily'
    ? copy.daily(format(startsAt, day), format(endsAt, day), format(startsAt, time), format(endsAt, time))
    : copy.continuous(
        `${format(startsAt, day)}, ${format(startsAt, time)}`,
        `${format(endsAt, day)}, ${format(endsAt, time)}`,
      );
}

function renderClosure(closure: A9Closure, locale: BorderWaitLocale, copy: A9Copy): string {
  const what = `${copy.where[closure.kind](closure.from, closure.to ?? '')}, ${copy.direction[closure.direction]}`;
  const cause = closure.cause ? ` (${copy.cause[closure.cause]})` : '';
  return `<li class="s-IHVixW" data-a9-ends="${Date.parse(closure.endsAt)}"><strong>${esc(what)}</strong>${esc(cause)}<br><time datetime="${esc(closure.startsAt)}">${esc(when(closure, locale, copy))}</time></li>`;
}

export function renderA9Closures(
  file: A9ClosuresFile | null | undefined,
  locale: BorderWaitLocale,
  today: Date,
): string {
  const copy = COPY[locale];
  const usable = usableFile(file, today);
  const closures = usable?.closures.filter((closure) => Date.parse(closure.endsAt) > today.getTime()) ?? [];
  const list = closures.length > 0
    ? `<ul class="s-Y-l-tN">${closures.map((closure) => renderClosure(closure, locale, copy)).join('')}</ul>`
    : '';
  // "None planned" is a claim: only when every A9 notice was understood.
  const note = !usable ? '' : usable.unreadable > 0 ? copy.partial : closures.length === 0 ? copy.none : '';
  const known = usable
    ? `<div data-a9-known>${list}${note ? `<p class="s-Wnl1Ux">${esc(note)}</p>` : ''}
    <p class="mt-2 text-sm text-body">${esc(copy.readAt(formatSourceDate(usable.fetchedAt, locale, new Date(Math.max(today.getTime(), Date.parse(usable.fetchedAt)))) ?? ''))}</p></div>`
    : '';
  return `<section class="s-ziawP1" aria-labelledby="a9Closures" data-a9-closures="${usable ? Date.parse(usable.fetchedAt) : ''}">
    <h2 id="a9Closures" style="${H2_STYLE}">${esc(copy.heading)}</h2>
    ${known}
    <p class="s-Wnl1Ux" data-a9-unavailable${usable ? ' hidden' : ''}>${esc(copy.unavailable)}</p>
    <p class="mt-2 text-sm text-body">${esc(copy.scope)} <a href="${A9_CLOSURES_PAGE_URL}" target="_blank" rel="noopener">${esc(copy.source)}</a></p>
  </section>${usable ? EXPIRY_JS : ''}`;
}
