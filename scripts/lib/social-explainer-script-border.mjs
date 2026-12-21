/**
 * social-explainer-script-border.mjs — the weekly `border` explainer script.
 *
 * Deterministic, no LLM. The angle is the PEAK HOUR, not the flat 24-hour
 * average: for each Ticino crossing, at which hour of a working day the wait is
 * longest (scripts/lib/social-explainer-border-hours.mjs, Zurich time) and how
 * much shorter it is at the nearest calm hour. Hook → map of the worst
 * crossings at their worst hour → countdown 5 → 1 with hour and minutes → the
 * same crossing at its worst and at a calm hour → a practical tip derived from
 * the data → follow → outro.
 *
 * A week whose worst peak is under CALM_BELOW_MINUTES gets the honest, shorter
 * «settimana tranquilla» variant: there is nothing to avoid, and it says so.
 *
 * Everything on screen is also said aloud (and the validator checks it): a wait
 * under a minute is «meno di un minuto» in the voice and «< 1 min» on the card,
 * never a «0».
 */
import { CALM_BELOW_MINUTES } from './social-explainer-border-hours.mjs';
import { speakable, countWords } from './social-explainer-speech.mjs';
import { rotationIndex } from './social-explainer-script-job.mjs';
import { SCRIPT_WORDS, scriptEnvelope } from './social-explainer-script.mjs';

const SITE_URL = 'https://frontaliereticino.ch';
const ORDINALS = Object.freeze(['primo', 'secondo', 'terzo', 'quarto', 'quinto']);
const MONTH_NAMES = Object.freeze(['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']);
const MAX_ROWS = 5;

/** «2026-12-10» → «10 dicembre» (and the year when asked). */
export function italianDate(iso, { year = false } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) return String(iso);
  const text = `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]}`;
  return year ? `${text} ${m[1]}` : text;
}

/**
 * How a crossing is named aloud. The site writes «San Pietro (Clivio-Stabio)»;
 * a voice must never read the brackets. `short` is the name alone, `full` adds
 * the place it sits between, `town` is what the hook says («da Chiasso»), `map`
 * the place of the kit's map dictionary (null: not drawn on the map).
 */
export const SPOKEN_CROSSINGS = Object.freeze({
  'chiasso-centro': { town: 'Chiasso', map: 'Chiasso' },
  'chiasso-brogeda': { town: 'Chiasso', map: 'Chiasso-Brogeda' },
  'chiasso-strada': { town: 'Chiasso', map: 'Chiasso-Strada' },
  'bizzarone-novazzano': { map: 'Bizzarone' },
  'ronago-novazzano': { map: 'Novazzano' },
  'drezzo-pedrinate': { map: 'Pedrinate' },
  gaggiolo: { short: 'Gaggiolo', full: 'Gaggiolo, fra Cantello e Stabio', map: 'Gaggiolo' },
  'san-pietro': { short: 'San Pietro', full: 'San Pietro, fra Clivio e Stabio', map: 'San Pietro' },
  'rodero-stabio': { map: null },
  'clivio-ligornetto': { map: null },
  'saltrio-arzo': { map: 'Mendrisio' },
  'ponte-tresa': { map: 'Ponte Tresa' },
  'porto-ceresio-brusino': { map: 'Brusino-P. Ceresio' },
  'luino-fornasette': { map: 'Fornasette' },
  'cremenaga-ponte-cremenaga': { map: null },
  'dumenza-cassinone': { map: 'Cassinone' },
  camedo: { short: 'Camedo', full: 'Camedo, nelle Centovalli', map: null },
  'piaggio-valmara': { short: 'Piaggio Valmara', full: 'Piaggio Valmara, fra Cannobio e Brissago', map: 'Piaggio Valmara' },
});

export function spokenCrossing(slug, displayName) {
  const entry = SPOKEN_CROSSINGS[slug] ?? {};
  const plain = String(displayName ?? slug).replace(/\s*\([^)]*\)/gu, '').replace(/\s+/g, ' ').trim();
  const short = entry.short ?? plain;
  return { short, full: entry.full ?? short, town: entry.town ?? short, map: entry.map === undefined ? null : entry.map };
}

/** The colour the kit draws for a tone (ok green, warn orange, bad red): what the voice may name. */
export const TONE_COLOR_WORD = Object.freeze({ ok: 'verde', warn: 'arancione', bad: 'rosso' });
const TONE_RANK = Object.freeze({ ok: 0, warn: 1, bad: 2 });

/**
 * What the map says about colour, true for THIS week's pins: the hottest colour that is really on the map. When
 * every pin is green there is no colour to name, and the sentence says nothing about it.
 */
export function mapColourSentence(pins) {
  const hottest = pins.reduce((best, pin) => (TONE_RANK[pin.tone] > TONE_RANK[best] ? pin.tone : best), 'ok');
  return hottest === 'ok'
    ? "Sulla mappa, i valichi dove si aspetta di più all'ora peggiore."
    : `Sulla mappa, in ${TONE_COLOR_WORD[hottest]} i valichi con più coda.`;
}

export function waitTone(minutes) {
  if (minutes < 3) return 'ok';
  if (minutes < 8) return 'warn';
  return 'bad';
}

const isUnderOne = (avg) => avg < 1;
const whole = (avg) => Math.max(1, Math.round(avg));

/** «alle 8», «all'una». */
export function spokenHour(hour) {
  return hour === 1 ? "all'una" : `alle ${hour}`;
}
/** «le 8», «l'una» — for «evita le 8». */
export function theHour(hour) {
  return hour === 1 ? "l'una" : `le ${hour}`;
}
const upperFirst = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const clock = (hour) => `${String(hour).padStart(2, '0')}:00`;
const isWindow = (w) => (w.windowTo ?? w.hour + 1) - (w.windowFrom ?? w.hour) > 1;
/** «alle 16» for one hour, «tra le 16 e le 18» for a peak that lasts longer. */
const peakSpoken = (w) => (isWindow(w) ? `tra le ${w.windowFrom} e le ${w.windowTo}` : spokenHour(w.hour));
/** «evita le 16» / «evita tra le 16 e le 18». */
const avoidSpoken = (w) => (isWindow(w) ? `la fascia tra le ${w.windowFrom} e le ${w.windowTo}` : theHour(w.hour));
const peakShown = (w) => (isWindow(w) ? `${clock(w.windowFrom)}–${clock(w.windowTo)}` : clock(w.hour));

/** «5 minuti», «un minuto», «meno di un minuto» — what the voice says for an average. */
export function spokenWait(avg) {
  if (isUnderOne(avg)) return 'meno di un minuto';
  const n = whole(avg);
  return n === 1 ? 'un minuto' : `${n} minuti`;
}
/** The same wait on a card: «5 min», «< 1 min». Never a zero. */
export function shownWait(avg) {
  return isUnderOne(avg) ? '< 1 min' : `${whole(avg)} min`;
}

const HOOKS = Object.freeze([
  (t) => ({ title: `A che ora evitare ${t}?`, kicker: 'DOGANE DEL TICINO', say: `A che ora conviene non passare da ${t}? Ho guardato ogni valico.` }),
  (t) => ({ title: `L'ora peggiore per ${t}`, kicker: 'ORA DI PUNTA', say: `Qual è l'ora peggiore per passare da ${t}? Lo dicono i dati della settimana.` }),
  (t) => ({ title: `Quando evitare ${t}?`, kicker: 'DOGANE DEL TICINO', say: `Quando conviene evitare la dogana di ${t}? Ecco gli orari da segnarsi.` }),
]);
const FOLLOWS = Object.freeze([
  'Segui il profilo: ogni lunedì ti dico quando evitare i valichi.',
  'Passi il confine ogni giorno? Segui il profilo: ogni lunedì gli orari da evitare.',
  'Segui il profilo e perdi meno tempo in coda: ogni lunedì gli orari peggiori.',
]);
const OUTROS = Object.freeze([
  { question: 'Da quale valico passi tu?', say: 'Da quale valico passi tu? Scrivilo nei commenti.' },
  { question: 'A che ora parti tu di solito?', say: 'A che ora parti tu di solito? Dimmelo nei commenti.' },
]);

const factsLine = (r, names) => [
  `${names.full}: ora peggiore ${spokenHour(r.worst.hour)} (${clock(r.worst.hour)}), ${whole(r.worst.avg)} minuti di attesa media (${shownWait(r.worst.avg)}), punte fino a ${Math.round(r.worst.max)} minuti, ${r.worst.samples} rilevazioni in ${r.worst.days} giorni feriali`,
  isWindow(r.worst) && `${names.short}: fascia di punta ${peakSpoken(r.worst)} (${peakShown(r.worst)}), ${whole(r.worst.avg)} minuti di attesa media`,
  r.best && `${names.short}: ora più calma ${spokenHour(r.best.hour)} (${clock(r.best.hour)}), ${spokenWait(r.best.avg)} (${shownWait(r.best.avg)})`,
].filter(Boolean).join('\n');

function mapPins(rows, namesOf) {
  const seen = new Set();
  const pins = [];
  for (const row of rows) {
    const place = namesOf(row).map;
    if (!place || seen.has(place)) continue;
    seen.add(place);
    // a wait under a minute is drawn as a colour only: no «0» and no number the voice would have to read here
    pins.push({ place, ...(isUnderOne(row.worst.avg) ? {} : { value: shownWait(row.worst.avg) }), tone: waitTone(row.worst.avg) });
  }
  return pins.slice(0, 6);
}

/** The hour most of the listed crossings share as their worst, when at least three do. */
function sharedPeak(rows) {
  const counts = new Map();
  for (const r of rows) counts.set(r.worst.hour, (counts.get(r.worst.hour) ?? 0) + 1);
  const [hour, count] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [];
  return count >= 3 ? { hour, count } : null;
}

/** The countdown says crossing, hour and minutes only: where the crossing sits stays on the screen. */
function countdownSay(rows, namesOf) {
  const line = (rank, r) => `${upperFirst(ORDINALS[rank - 1])}: ${namesOf(r).short}, ${spokenHour(r.worst.hour)}, ${spokenWait(r.worst.avg)}.`;
  return `Dal ${ORDINALS[rows.length - 1]} al primo. ${[...rows].reverse().map((r, i) => line(rows.length - i, r)).join(' ')}`;
}

function buildPeakScenes({ rows, namesOf, weekStart }) {
  const top = rows[0];
  const topNames = namesOf(top);
  const hook = HOOKS[rotationIndex(weekStart, 'border-hook', HOOKS.length)](topNames.town);
  const shared = sharedPeak(rows);
  const pins = mapPins(rows, namesOf);
  const scenes = [
    { type: 'hook', say: hook.say, show: { kicker: hook.kicker, title: hook.title } },
    {
      type: 'map',
      say: `${mapColourSentence(pins)}${shared ? ` ${shared.count} su ${rows.length} toccano il massimo ${spokenHour(shared.hour)}.` : ''}`,
      show: { title: 'Ora di punta, giorni feriali', pins },
    },
    {
      type: 'ranking',
      say: countdownSay(rows, namesOf),
      show: {
        title: `I ${rows.length} peggiori all'ora di punta`,
        items: rows.map((r, i) => ({ rank: i + 1, title: namesOf(r).short, subtitle: `alle ${clock(r.worst.hour)}`, value: shownWait(r.worst.avg) })),
      },
    },
  ];

  // The comparison is told about the first crossing whose calm hour is a real number of minutes (a «0» is never drawn);
  // when none is, the worst crossing is told alone, with the calm hour in words.
  const comparable = rows.find((r) => r.best && !isUnderOne(r.best.avg) && whole(r.best.avg) < whole(r.worst.avg));
  const focus = comparable ?? top;
  const focusNames = namesOf(focus);
  const best = focus.best;
  const peakSentence = `A ${focusNames.short}, ${peakSpoken(focus.worst)}, si aspettano ${spokenWait(focus.worst.avg)}.`;
  if (comparable) {
    scenes.push({
      type: 'compare',
      say: `Stesso valico, due orari. ${peakSentence} ${upperFirst(spokenHour(best.hour))}, invece, ${spokenWait(best.avg)}.`.replace(/\s+/g, ' '),
      show: {
        title: focusNames.short,
        left: { label: isWindow(focus.worst) ? peakShown(focus.worst) : `Alle ${clock(focus.worst.hour)}`, value: whole(focus.worst.avg), unit: 'min' },
        right: { label: `Alle ${clock(best.hour)}`, value: whole(best.avg), unit: 'min' },
      },
    });
  } else {
    scenes.push({
      type: 'number',
      say: `${peakSentence}${best ? ` ${upperFirst(spokenHour(best.hour))}, invece, ${spokenWait(best.avg)}.` : ''}`,
      show: {
        label: `${focusNames.short} ${isWindow(focus.worst) ? peakShown(focus.worst) : `alle ${clock(focus.worst.hour)}`}`,
        value: whole(focus.worst.avg),
        unit: 'min',
        ...(best ? { note: `Alle ${clock(best.hour)}: ${isUnderOne(best.avg) ? 'meno di un minuto' : spokenWait(best.avg)}` } : {}),
      },
    });
  }

  const tip = best
    ? `Evita ${avoidSpoken(focus.worst)} a ${focusNames.short}: ${spokenHour(best.hour)} ${isUnderOne(best.avg) ? 'la coda quasi non c\'è' : `si aspettano ${spokenWait(best.avg)}`}.`
    : `Evita ${avoidSpoken(focus.worst)} a ${focusNames.short}.`;
  scenes.push({
    type: 'steps',
    say: `Il consiglio. ${tip} Prima di partire, guarda l'attesa in diretta.`,
    show: {
      title: 'Cosa fare',
      items: [
        `Evita ${isWindow(focus.worst) ? peakShown(focus.worst) : `le ${clock(focus.worst.hour)}`} a ${focusNames.short}`,
        ...(best ? [`Meglio alle ${clock(best.hour)}: ${shownWait(best.avg)}`] : []),
        "Controlla l'attesa in diretta sul sito",
      ],
    },
  });
  return { scenes, shared };
}

/** «più di N minuti» is true exactly when the worst average is at most N. */
const calmLimit = (avg) => Math.max(1, Math.ceil(avg));

function buildCalmScenes({ rows, namesOf, weekStart }) {
  const top = rows[0];
  const topNames = namesOf(top);
  const limit = calmLimit(top.worst.avg);
  const limitSpoken = limit === 1 ? 'un minuto' : `${limit} minuti`;
  const pins = mapPins(rows, namesOf);
  const scenes = [
    {
      type: 'hook',
      say: `Settimana tranquilla ai valichi del Ticino? Sì: nei giorni feriali nessuno ha fatto aspettare in media più di ${limitSpoken}, nemmeno all'ora di punta.`,
      show: { kicker: 'DOGANE DEL TICINO', title: 'Settimana tranquilla in dogana' },
    },
    {
      type: 'map',
      say: 'Sulla mappa i valichi con il picco più alto della settimana. Sono tutti verdi: anche nell\'ora peggiore, la coda è corta.',
      show: { title: 'Ora di punta, giorni feriali', pins },
    },
  ];
  if (!isUnderOne(top.worst.avg)) {
    scenes.push({
      type: 'number',
      say: `Il picco più alto è a ${topNames.short}, ${spokenHour(top.worst.hour)}: ${spokenWait(top.worst.avg)} in media, con punte fino a ${Math.round(top.worst.max)} minuti.`,
      show: { label: `${topNames.short} alle ${clock(top.worst.hour)}`, value: whole(top.worst.avg), unit: 'min' },
    });
  } else {
    scenes.push({
      type: 'document',
      say: `Il picco più alto della settimana? A ${topNames.short}, ${spokenHour(top.worst.hour)}, e anche lì si aspetta ${spokenWait(top.worst.avg)} in media.`,
      show: { title: 'Picco della settimana', lines: [`${topNames.short}, alle ${clock(top.worst.hour)}`, 'Attesa media sotto 1 minuto'] },
    });
  }
  scenes.push({
    type: 'steps',
    say: 'Il consiglio, questa volta, è semplice: puoi passare quando vuoi. Ma una settimana tranquilla non garantisce la prossima, quindi prima di partire guarda sempre l\'attesa in diretta sul sito.',
    show: { title: 'Cosa fare', items: ['Passa pure quando ti conviene', "Controlla l'attesa in diretta sul sito"] },
  });
  void weekStart;
  return { scenes, shared: null };
}

/**
 * @param {{ hourly: Array<{slug:string, worst:object, best:object|null}>,
 *   displayName: (slug: string) => string, pagePath: (slug: string) => string,
 *   weekStart: string, weekEnd: string }} input `hourly` is the crossings with
 *   enough working-day readings, worst peak first (buildHourlyRanking); at
 *   least 3 are needed.
 * @returns {{ script: object, factsSheet: string, allowedNumbers: number[], variant: 'peak'|'calm' }}
 */
export function buildBorderScript({ hourly, displayName, pagePath, weekStart, weekEnd, discovery = false }) {
  if (!Array.isArray(hourly) || hourly.length < 3) throw new Error('servono almeno 3 valichi con rilevazioni sufficienti nei giorni feriali');
  const rows = hourly.slice(0, MAX_ROWS);
  const namesOf = (row) => spokenCrossing(row.slug, displayName(row.slug));
  const calm = rows[0].worst.avg < CALM_BELOW_MINUTES;
  const variant = calm ? 'calm' : 'peak';
  const { scenes: body, shared } = calm ? buildCalmScenes({ rows, namesOf, weekStart }) : buildPeakScenes({ rows, namesOf, weekStart });

  const opening = body[0];
  const [question, continuation] = opening.say.split('?');
  const searchKeyword = `${question}?`.length <= 64 ? `${question}?` : 'Quando conviene passare il confine?';
  if (discovery) {
    opening.say = `${searchKeyword}${continuation ?? ''}`;
    opening.show.title = searchKeyword;
  }
  const follow = discovery ? 'Salvalo e segui il profilo per i prossimi orari dei valichi.' : FOLLOWS[rotationIndex(weekStart, 'border-follow', FOLLOWS.length)];
  const outro = discovery
    ? { question: 'Mandalo a chi passa il confine', say: 'Mandalo a chi passa il confine. Sul sito trovi le attese di oggi.' }
    : OUTROS[rotationIndex(weekStart, 'border-outro', OUTROS.length)];

  // the story limit is hard: if the script is long (long crossing names), the map loses its second sentence
  const total = () => body.reduce((n, scene) => n + countWords(scene.say), 0) + countWords(follow) + countWords(outro.say);
  if (total() > SCRIPT_WORDS.max - 4) {
    const map = body.find((scene) => scene.type === 'map');
    if (map) map.say = map.say.replace(/\s*\d+ su \d+ toccano il massimo[^.]*\./u, '');
  }
  const scenes = [
    ...body,
    { type: 'follow', say: follow, show: { text: 'Ogni lunedì: gli orari da evitare' } },
    { type: 'outro', say: outro.say, show: { question: outro.question, cta: 'Attese di oggi: link in bio' } },
  ];
  // Calm weeks are short on purpose; the contract still wants 110 spoken words.
  const range = `dal ${italianDate(weekStart)} al ${italianDate(weekEnd)}`;
  const topNames = namesOf(rows[0]);
  const sheet = [
    `Settimana ${range}, giorni feriali (lunedì-venerdì), ora di Zurigo`,
    `Valichi con dati sufficienti: ${rows.length}`,
    ...(calm ? [`Picco più alto della settimana: non oltre ${calmLimit(rows[0].worst.avg)} minuti di attesa media`] : []),
    ...(shared ? [`${shared.count} su ${rows.length} valichi hanno il massimo ${spokenHour(shared.hour)}`] : []),
    ...rows.map((r) => factsLine(r, namesOf(r))),
  ].join('\n');

  const script = {
    ...scriptEnvelope({
      kind: 'border',
      day: weekStart,
      sourceUrl: `${SITE_URL}${pagePath(rows[0].slug)}`,
      sourceLabel: 'frontaliereticino.ch · attese in dogana',
    }),
    scenes: scenes.map((scene) => ({ ...scene, say: speakable(scene.say) })),
    ...(discovery ? { searchKeyword, searchKeywordSource: 'domanda', hookFamily: 'classifica', hashtags: ['#frontalieri', '#ticino', '#dogane'] } : {}),
    summary: calm
      ? `Settimana tranquilla ai valichi del Ticino ${range}: nessun picco oltre ${calmLimit(rows[0].worst.avg)} minuti.`
      : `L'ora peggiore ai valichi del Ticino ${range}: ${topNames.short} ${spokenHour(rows[0].worst.hour)}, ${spokenWait(rows[0].worst.avg)} in media.`,
  };
  const allowed = [1, 2, 3, 4, 5, rows.length, ...(shared ? [shared.count] : []), ...(calm ? [calmLimit(rows[0].worst.avg)] : [])];
  return { script, factsSheet: sheet, allowedNumbers: allowed, variant, rows };
}
