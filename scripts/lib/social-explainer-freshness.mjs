/**
 * social-explainer-freshness.mjs — a video says «today», so it must not tell as
 * present or future what is already past.
 *
 * The article for a video is chosen by visits (GA4), never by news value: on
 * 17 December the article of 9 October said «La consultazione sulle alternative
 * termina il 9 ottobre», and the pipeline published that without an approval.
 *
 * Deterministic and pure: a DEADLINE is a date that follows a word that makes
 * the date a limit still to come («entro», «fino al», «scade», «termina»,
 * «entrerà in vigore»…). When that date is before TODAY, the sentence is stale.
 *
 * What must keep passing — guides that stay valid and quote the date a law
 * started or an event happened: «dal 17 luglio 2023», «i nuovi frontalieri dal
 * 2024», «è entrato in vigore il 1 gennaio 2026», «nel 2023». «dal» is a start
 * («since»), never a limit; past-tense verbs are history, not news.
 *
 * A date without a year («il 9 ottobre») is read in the year the SOURCE gives
 * that day with (a script says «entro il 31 ottobre» where the article says «31
 * ottobre 2027»); when the source never gives it a year, in the year of the first
 * such day on or after the article's publication (a deadline in an article is
 * always ahead of it); with an unknown publication date, in the year of today.
 * A rule that repeats («entro il 31 marzo di ogni anno») is never stale.
 */
import { foldText } from './social-explainer-facts.mjs';

export const MONTHS = Object.freeze({
  gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12,
});
const MONTH_NAMES = Object.keys(MONTHS).join('|');

/** Words that make the date after them a limit still to come (present or future telling). */
/**
 * «Prima del 17 luglio 2023» is deliberately NOT a marker: in the guides of this site it is the cut-off between the old
 * and the new frontier workers, a status that stays true, not a limit still to come.
 */
export const DEADLINE_MARKERS = Object.freeze([
  'entro', 'fino', 'sino', 'scade', 'scadono', 'scadrà', 'scadranno', 'scadenza',
  'termina', 'terminano', 'terminerà', 'termineranno', 'si conclude', 'si concludono', 'si concluderà', 'si concluderanno', 'finisce', 'finirà', 'si chiude', 'si chiuderà', 'chiude', 'chiudono', 'chiuderà', 'chiuderanno', 'ultimo giorno', 'ha tempo',
  'hai tempo', 'c\'è tempo', 'resta aperto', 'resta aperta', 'restano aperte', 'restano aperti', 'aperto fino', 'aperta fino',
  'entrerà in vigore', 'entreranno in vigore', 'entra in vigore', 'entrano in vigore', 'sarà', 'saranno', 'partirà', 'partiranno',
  'avrà luogo', 'si terrà', 'si terranno', 'avverrà', 'in programma', 'previsto', 'prevista', 'previsti', 'previste',
]);
/** Markers that make a bare year a limit («entro il 2025», «fino al 2024»); «chiude il 2025 in utile» is not one. */
const LIMIT_MARKERS = new Set(['entro', 'fino', 'sino', 'scade', 'scadono', 'scadrà', 'scadranno', 'scadenza', 'termina', 'terminano', 'terminerà', 'termineranno']);
/** «Fino a oggi, venerdì 1 maggio»: the limit is the day of writing, not ahead of it. */
const NOW_WORDS = /(?<![\p{L}])(?:oggi|ieri|adesso|ora|stasera|stanotte)(?![\p{L}])/iu;
/** A rule that comes back every year is not news, whatever its date. */
const RECURRING = /(?<![\p{L}])(?:ogni\s+anno|di\s+ogni\s+anno|ogni\s+(?:primo|secondo|terzo|quarto)\s+\p{L}+|annualmente|annuale|annuali|di\s+ciascun\s+anno|ogni\s+mese|mensilmente|ogni\s+trimestre|trimestralmente|come\s+ogni\s+anno)(?![\p{L}])/iu;

/** A sentence told in the past is history, not news: «La scadenza era il 9 ottobre», «Fino al 2025 valeva la vecchia regola». */
const PAST_TELLING = /(?<![\p{L}])(?:era|erano|fu|furono|valeva|valevano|aveva|avevano|è\s+stat[oaie]|sono\s+stat[oaie]|è\s+scadut[oaie]|sono\s+scadut[oaie]|è\s+terminat[oaie]|sono\s+terminat[oaie]|si\s+è\s+(?:concluso|conclusa|chiuso|chiusa)|ha\s+chiuso|hanno\s+chiuso|scadeva|scadevano|terminava|terminavano)(?![\p{L}])/iu;

const markerPattern = DEADLINE_MARKERS
  .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+').replace(/'/g, '[\'’]'))
  .join('|');
// «<marker> … <date>» in one clause: no sentence end and no digit between them (a «60 giorni dal 3 marzo» is a
// deadline counted from a date, not a date), at most ~60 characters.
const AMOUNT_AFTER = '(?!\\s*(?:[%€]|(?:franchi|franco|chf|eur|euro|persone|dipendenti|lavoratori|frontalieri|ore|giorni|mesi|anni|settimane|km|metri|per\\s+cento)(?![\\p{L}])))(?![.,]\\d)';
const DATE_AFTER_MARKER = new RegExp(
  `(?<![\\p{L}])(?<marker>${markerPattern})(?![\\p{L}])(?<gap>[^.;:!?\\n\\d]{0,60}?)(?<date>(?:(?:il|l['’]|lo|del|dal|al|all['’]|a)\\s*)?(?:(?<d>\\d{1,2})\\s*[°º]?\\s*(?:(?<mn>${MONTH_NAMES})|(?:/(?<mnum>\\d{1,2})(?:/(?<ynum>\\d{2,4}))?|\\.(?<mnum2>\\d{1,2})\\.(?<ynum2>(?:19|20)?\\d{2})))(?:\\s+(?<y>(?:19|20)\\d{2}))?|(?:(?:il|l['’]|lo|del|al|all['’]|fine|metà|inizio)\\s*(?:del\\s+|dell['’]\\s*)?)(?<yo>(?:19|20)\\d{2})${AMOUNT_AFTER}))`,
  'giu',
);

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const validDay = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * The calendar date of a year-less «d month» as an article would mean it: the first such day on or after `anchor`.
 * @param {string} anchor ISO date (publication, or today when unknown)
 */
function yearsInSource(d, m, sourceText) {
  if (!sourceText) return [];
  const name = Object.keys(MONTHS).find((k) => MONTHS[k] === m);
  const re = new RegExp(`(?<![\\d])0?${d}\\s*[°º]?\\s+${name}\\s+((?:19|20)\\d{2})`, 'giu');
  return [...String(sourceText).matchAll(re)].map((x) => iso(Number(x[1]), m, d));
}

function inferDate(d, m, anchor) {
  const [ay] = anchor.split('-').map(Number);
  for (const y of [ay, ay + 1]) {
    if (!validDay(y, m, d)) continue;
    const candidate = iso(y, m, d);
    if (candidate >= anchor) return candidate;
  }
  return null;
}

/**
 * Past deadlines told in the present or the future.
 *
 * @param {string} text one or more sentences
 * @param {{ today: string, publishedAt?: string|null, sourceText?: string|null }} when ISO dates; `sourceText` gives a year to a date written without one
 * @returns {Array<{ phrase: string, date: string, marker: string }>}
 */
export function findPastDeadlines(text, { today, publishedAt = null, sourceText = null }) {
  const found = [];
  const body = String(text ?? '').replace(/\s+/g, ' ');
  const known = /^\d{4}-\d{2}-\d{2}/.test(String(publishedAt ?? ''));
  const anchor = known ? String(publishedAt).slice(0, 10) : `${today.slice(0, 4)}-01-01`; // unknown: the day, in the year of today
  for (const sentence of body.split(/(?<=[.!?…])\s+/u)) {
    if (!sentence.trim() || RECURRING.test(sentence) || PAST_TELLING.test(sentence)) continue;
    DATE_AFTER_MARKER.lastIndex = 0;
    for (const m of sentence.matchAll(DATE_AFTER_MARKER)) {
      const g = m.groups;
      const marker = foldText(g.marker);
      if (NOW_WORDS.test(g.gap)) continue; // «fino a oggi»: not a limit ahead
      if (g.yo && !LIMIT_MARKERS.has(marker.split(/\s+/)[0])) continue; // a bare year needs a real limit word
      let date = null;
      if (g.yo) {
        // a bare year («entro il 2025», «fino al 2024»): the limit is the END of that year
        date = iso(Number(g.yo), 12, 31);
      } else {
        const day = Number(g.d);
        const month = g.mn ? MONTHS[g.mn.toLowerCase()] : Number(g.mnum ?? g.mnum2);
        const yn = g.ynum ?? g.ynum2;
        let year = g.y ? Number(g.y) : (yn ? (yn.length === 2 ? 2000 + Number(yn) : Number(yn)) : null);
        if (year === null) {
          const given = yearsInSource(day, month, sourceText);
          date = given.length ? (given.find((d) => d >= today) ?? given.at(-1)) : inferDate(day, month, anchor);
        }
        else date = validDay(year, month, day) ? iso(year, month, day) : null;
      }
      // a «marker» followed by a long gap is another sentence in disguise: only «entro/fino al/scade…» + date close by
      if (date && date < today) found.push({ phrase: sentence.slice(Math.max(0, m.index), Math.min(sentence.length, m.index + m[0].length)).trim(), date, marker });
    }
  }
  return found;
}

/** The text of a scene that is read or shown: say plus every string of show. */
export function sceneTexts(scene) {
  const out = [];
  if (scene?.say) out.push(String(scene.say));
  const walk = (value) => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(scene?.show);
  return out;
}

/**
 * Errors of a script that tells a past deadline as present or future. A `date` scene (a day, a month, a year on a
 * card) is a deadline when its sentence or its label says so, and then the date itself is compared.
 *
 * @returns {string[]} errors worded for a writer (and for a log)
 */
export function checkScriptFreshness(script, { today, publishedAt = null, sourceText = null }) {
  const errors = [];
  (script?.scenes ?? []).forEach((scene, index) => {
    const label = `scena ${index + 1}`;
    const seen = new Set();
    for (const text of sceneTexts(scene)) {
      for (const hit of findPastDeadlines(text, { today, publishedAt, sourceText })) {
        const key = `${hit.date}|${hit.marker}`;
        if (seen.has(key)) continue;
        seen.add(key);
        errors.push(`${label}: notizia scaduta: «${hit.phrase}» racconta come presente o futuro una data già passata (${hit.date}, oggi è ${today})`);
      }
    }
    if (scene?.type === 'date' && scene.show) {
      const month = MONTHS[String(scene.show.month ?? '').toLowerCase()];
      const date = month && Number.isFinite(scene.show.year) && validDay(scene.show.year, month, scene.show.day) ? iso(scene.show.year, month, scene.show.day) : null;
      const framed = `${scene.say ?? ''} ${scene.show.label ?? ''}`;
      const isDeadline = new RegExp(`(?<![\\p{L}])(?:${markerPattern})(?![\\p{L}])`, 'iu').test(framed);
      if (date && date < today && isDeadline && !RECURRING.test(framed) && !seen.size) {
        errors.push(`${label}: notizia scaduta: la scheda mostra come scadenza il ${date}, già passato (oggi è ${today})`);
      }
    }
  });
  return errors;
}

/** The lead of an article — title, summary, «in breve», key facts — is what a video is made of. */
export const SOURCE_LEAD_CHARS = 1500;

/**
 * Is the LEAD of the source telling a past deadline as current? Checked before a model is called: an article whose
 * central fact is a news item that is over costs no call. A stale remark deep in an evergreen guide does not disqualify
 * the guide: it is caught if a script repeats it, and the reviewer judges the article as a whole.
 */
export function sourceFreshnessProblems(text, { today, publishedAt = null }) {
  const lead = String(text ?? '').slice(0, SOURCE_LEAD_CHARS);
  return findPastDeadlines(lead, { today, publishedAt, sourceText: text });
}
