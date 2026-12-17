/**
 * social-explainer-script-border.mjs — the weekly `border` explainer script.
 *
 * Deterministic, no LLM: the average waits of the last full week at the Ticino
 * crossings (data/border-wait-history, ranked by scripts/lib/border-wait-ranking.mjs)
 * as a map, a countdown of the five fastest and a fastest-vs-slowest
 * comparison. Everything spoken is a minute count or a crossing name that is
 * in the ranking handed in.
 */
import { speakable } from './social-explainer-speech.mjs';
import { rotationIndex } from './social-explainer-script-job.mjs';
import { scriptEnvelope } from './social-explainer-script.mjs';

const SITE_URL = 'https://frontaliereticino.ch';
const ORDINALS = Object.freeze(['primo', 'secondo', 'terzo', 'quarto', 'quinto']);
const MONTH_NAMES = Object.freeze(['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']);

/** «2026-12-10» → «10 dicembre» (and the year when asked). */
export function italianDate(iso, { year = false } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) return String(iso);
  const text = `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]}`;
  return year ? `${text} ${m[1]}` : text;
}

export function waitTone(minutes) {
  if (minutes <= 10) return 'ok';
  if (minutes <= 20) return 'warn';
  return 'bad';
}

export function spokenMinutes(minutes) {
  if (minutes < 1) return 'meno di un minuto';
  if (minutes === 1) return 'un minuto';
  return `${minutes} minuti`;
}

const HOOKS = Object.freeze([
  { title: 'Quanto aspetti davvero al confine?', kicker: 'DOGANE DEL TICINO', say: 'Quanto aspetti davvero al confine? Ho guardato le attese medie di tutta la settimana, valico per valico.' },
  { title: 'Qual è il valico più veloce?', kicker: 'LA SETTIMANA IN DOGANA', say: 'Qual è il valico più veloce del Ticino questa settimana? Controlliamo le attese medie, dal più rapido in giù.' },
  { title: 'Sei sicuro di passare dal valico giusto?', kicker: 'ATTESE AL CONFINE', say: 'Sei sicuro di passare dal valico giusto? Guarda quanto si è aspettato in media questa settimana.' },
]);
const FOLLOWS = Object.freeze([
  'Segui il profilo: ogni settimana ti mostro le attese in dogana, valico per valico.',
  'Se passi il confine ogni giorno, segui il profilo: ogni lunedì la classifica aggiornata dei valichi.',
]);
const OUTROS = Object.freeze([
  { question: 'Da quale valico passi tu di solito?', say: 'Da quale valico passi tu di solito? Scrivilo nei commenti. Le attese di oggi le trovi sul sito, con il link in bio.' },
  { question: 'Qual è il tuo valico preferito?', say: 'Qual è il tuo valico preferito? Raccontalo nei commenti. Le attese aggiornate sono sul sito, link in bio.' },
]);

/**
 * @param {{ ranking: Array<{slug:string, avgMinutes:number, totalSamples?:number}>,
 *   displayName: (slug: string) => string, pagePath: (slug: string) => string,
 *   weekStart: string, weekEnd: string }} input `ranking` is the Ticino
 *   crossings, fastest first (at least 3).
 * @returns {{ script: object, factsSheet: string, allowedNumbers: number[] }}
 */
export function buildBorderScript({ ranking, displayName, pagePath, weekStart, weekEnd }) {
  if (!Array.isArray(ranking) || ranking.length < 3) throw new Error('servono almeno 3 valichi in classifica');
  const rows = ranking.map((r) => ({ slug: r.slug, name: displayName(r.slug), minutes: Math.max(0, Math.round(r.avgMinutes)) }));
  const top = rows.slice(0, 5);
  const fastest = rows[0];
  const slowest = rows[rows.length - 1];
  const hook = HOOKS[rotationIndex(weekStart, 'border-hook', HOOKS.length)];
  const follow = FOLLOWS[rotationIndex(weekStart, 'border-follow', FOLLOWS.length)];
  const outro = OUTROS[rotationIndex(weekStart, 'border-outro', OUTROS.length)];
  const range = `dal ${italianDate(weekStart)} al ${italianDate(weekEnd)}`;

  const scenes = [
    { type: 'hook', say: hook.say, show: { kicker: hook.kicker, title: hook.title } },
    {
      type: 'map',
      say: `Ecco la mappa delle attese medie ${range}. Il verde vuol dire poca coda, il rosso tanta.`,
      show: {
        title: `Attese medie ${range}`,
        pins: top.map((r) => ({ place: r.name, value: r.minutes < 1 ? '< 1 min' : `${r.minutes} min`, tone: waitTone(r.minutes) })),
      },
    },
  ];
  const order = top.map((row, i) => ({ row, rank: i + 1 })).reverse();
  for (let i = 0; i < order.length; i += 2) {
    const group = order.slice(i, i + 2);
    scenes.push({
      type: 'ranking',
      say: group.map(({ row, rank }) => `Al ${ORDINALS[rank - 1]} posto, ${row.name}: ${row.minutes < 1 ? 'praticamente nessuna coda' : `${spokenMinutes(row.minutes)} di attesa media`}.`).join(' '),
      show: {
        title: 'I valichi più veloci',
        items: group.map(({ row, rank }) => ({ rank, title: row.name, value: row.minutes < 1 ? '< 1 min' : `${row.minutes} min` })),
      },
    });
  }
  scenes.push({
    type: 'compare',
    say: `Il più veloce è ${fastest.name}, con ${spokenMinutes(fastest.minutes)}. Il più lento è ${slowest.name}, con ${spokenMinutes(slowest.minutes)}.`,
    show: {
      title: 'Il più veloce e il più lento',
      left: { label: fastest.name, value: fastest.minutes, unit: 'min' },
      right: { label: slowest.name, value: slowest.minutes, unit: 'min' },
    },
  });
  scenes.push({ type: 'follow', say: follow, show: { text: 'Ogni lunedì la classifica dei valichi' } });
  scenes.push({ type: 'outro', say: outro.say, show: { question: outro.question, cta: 'Attese di oggi: link in bio' } });

  const sheet = [
    `Settimana ${italianDate(weekStart, { year: true })} - ${italianDate(weekEnd, { year: true })}`,
    ...rows.map((r) => `${r.name}: ${r.minutes} minuti di attesa media (${r.minutes} min)`),
  ].join('\n');
  const script = {
    ...scriptEnvelope({
      kind: 'border',
      day: weekStart,
      sourceUrl: `${SITE_URL}${pagePath(fastest.slug)}`,
      sourceLabel: 'frontaliereticino.ch · attese in dogana',
    }),
    scenes: scenes.map((scene) => ({ ...scene, say: speakable(scene.say) })),
    summary: `Le attese medie ai valichi del Ticino ${range}: il più veloce è ${fastest.name}.`,
  };
  return { script, factsSheet: sheet, allowedNumbers: top.map((_, i) => i + 1) };
}
