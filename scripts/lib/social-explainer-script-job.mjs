/**
 * social-explainer-script-job.mjs — the `job` explainer script.
 *
 * Deterministic, no LLM: five job offers told as a countdown, 5 → 1. What makes
 * a job script publishable:
 *  - the picks are REAL vacancies (spontaneous applications and generic calls
 *    never reach the podium: describeJob() returns null for them);
 *  - each job is a short, neutral role («operatore di produzione»), never the
 *    feed title, and never a sentence that has to agree in gender with a role we
 *    cannot be sure about: «Centiel cerca un operatore di produzione» only for a
 *    role that is surely masculine, «Aziende Industriali di Lugano, a Lugano:
 *    impiegata o impiegato amministrativo» otherwise;
 *  - when at least one offer REPORTS a salary, the salary is the hook, rounded
 *    down to the thousand and always introduced by «fino a»;
 *  - «ieri» is said only when the views are really yesterday's GA4 figures;
 *    with the all-time popularity the wording changes;
 *  - hooks, follows, outros and the countdown intro rotate on a stable hash of
 *    the day (8 hooks per case), so a re-run of a day gives the same script and
 *    consecutive days differ.
 */
import { createHash } from 'node:crypto';
import { decode } from 'html-entities';

import {
  capitalizeFirst,
  countWords,
  firstWords,
  fitWords,
  shortJobRole,
  speakableCompany,
  speakablePlace,
  speakable,
} from './social-explainer-speech.mjs';
import { SCRIPT_WORDS, VIDEO_LIMITS, scriptEnvelope } from './social-explainer-script.mjs';

const SITE_URL = 'https://frontaliereticino.ch';
const ORDINALS = Object.freeze(['primo', 'secondo', 'terzo', 'quarto', 'quinto']);
const MAX_SAY_WORDS = 48;

/** Where the views behind the ranking come from. */
export const VIEWS_SOURCES = Object.freeze({ GA4_YESTERDAY: 'ga4-yesterday', POPULARITY: 'popularity' });

/** Stable variant index: same day, same choice; the salt keeps the pools independent. */
export function rotationIndex(day, salt, size) {
  const digest = createHash('sha256').update(`${salt}:${day}`).digest();
  return digest.readUInt32BE(0) % size;
}

const pick = (pool, day, salt) => pool[rotationIndex(day, salt, pool.length)];

// ── wording pools (8 hooks per case; the others rotate too) ─────────────────

const SALARY_HOOKS = Object.freeze([
  ({ n, k }) => ({ title: `Fino a ${k} mila franchi l'anno`, say: `Una di queste ${n} offerte paga fino a ${k} mila franchi l'anno.` }),
  ({ n, k }) => ({ title: `Quale lavoro paga fino a ${k} mila?`, say: `Quale lavoro paga fino a ${k} mila franchi l'anno? Lo trovi in una di queste ${n} offerte.` }),
  ({ n, k }) => ({ title: `${n} offerte, una fino a ${k} mila`, say: `${n} offerte di lavoro, e una paga fino a ${k} mila franchi l'anno. Indovini quale?` }),
  ({ n, k }) => ({ title: `Stipendio fino a ${k} mila franchi`, say: `Stipendio fino a ${k} mila franchi l'anno: sta in una di queste ${n} offerte.` }),
  ({ n, k }) => ({ title: `Cerchi lavoro? Fino a ${k} mila`, say: `Cerchi lavoro? Tra queste ${n} offerte ce n'è una che paga fino a ${k} mila franchi l'anno.` }),
  ({ n, k }) => ({ title: `Chi paga fino a ${k} mila franchi?`, say: `Chi paga fino a ${k} mila franchi l'anno? Te lo dico tra ${n} offerte che vale la pena guardare.` }),
  ({ n, k }) => ({ title: `Fino a ${k} mila: dove si trova?`, say: `Fino a ${k} mila franchi l'anno: dove si trova? In una delle ${n} offerte che ti mostro adesso.` }),
  ({ n, k }) => ({ title: `Lo stipendio più alto: ${k} mila`, say: `Tra queste ${n} offerte, lo stipendio dichiarato più alto arriva fino a ${k} mila franchi l'anno.` }),
]);

const PLAIN_HOOKS = Object.freeze([
  ({ n, when }) => ({ title: `Le ${n} offerte più viste ${when.short}`, say: `Quali sono le ${n} offerte di lavoro più viste ${when.long}? Te le dico dalla quinta alla prima.` }),
  ({ n, when }) => ({ title: 'Che lavoro va per la maggiore?', say: `Che lavoro va per la maggiore tra i frontalieri? Ecco le ${n} offerte più guardate ${when.long}.` }),
  ({ n, when }) => ({ title: 'Cosa cercano gli altri frontalieri?', say: `Vuoi sapere che lavoro cercano gli altri frontalieri? Ecco le ${n} offerte più viste ${when.long}.` }),
  ({ n, when }) => ({ title: `${n} offerte, una sola vincitrice`, say: `${n} offerte di lavoro, una sola in cima alla classifica ${when.long}. Facciamo il conto alla rovescia.` }),
  ({ n, when }) => ({ title: 'Quale annuncio vince la gara?', say: `Quale annuncio vince la gara delle visite ${when.long}? Ecco le ${n} offerte, dall'ultima alla prima.` }),
  ({ n, when }) => ({ title: 'Dove guardano i frontalieri?', say: `Dove guardano i frontalieri quando cercano lavoro? Le ${n} offerte più viste ${when.long}.` }),
  ({ n, when }) => ({ title: 'Il podio degli annunci', say: `Il podio degli annunci di lavoro ${when.long}: ${n} offerte, e una sola al primo posto.` }),
  ({ n, when }) => ({ title: 'Lavoro in Svizzera: la classifica', say: `Lavoro in Svizzera: la classifica delle ${n} offerte più viste ${when.long}, dal fondo alla cima.` }),
]);

const INTROS = Object.freeze([
  (n) => `Dal ${ORDINALS[n - 1]} al primo.`,
  (n) => `Il conto alla rovescia, dal ${ORDINALS[n - 1]} posto.`,
  (n) => `Partiamo dal ${ORDINALS[n - 1]} posto.`,
  (n) => `Si parte dal fondo, il ${ORDINALS[n - 1]}.`,
]);
const FOLLOWS = Object.freeze([
  'Segui il profilo: ogni giorno ti mostro le offerte che i frontalieri guardano di più.',
  'Se cerchi lavoro in Svizzera, segui il profilo: ogni giorno le offerte più viste.',
  'Domani ne arrivano altre: segui il profilo e non perdi nessuna offerta.',
  'Segui il profilo: ogni giorno cinque offerte di lavoro, senza cercarle una per una.',
  'Cerchi lavoro oltreconfine? Segui il profilo, ogni giorno una nuova classifica.',
]);
const OUTROS = Object.freeze([
  { question: 'Quale di queste ti interessa?', say: 'Quale di queste offerte ti interessa? Scrivilo nei commenti.' },
  { question: 'Che lavoro cerchi tu?', say: 'Tu che lavoro cerchi? Dimmelo nei commenti.' },
  { question: 'Quale posto ti ha sorpreso?', say: 'Quale posto ti ha sorpreso di più? Dimmelo nei commenti.' },
  { question: 'Lo mandi a chi cerca lavoro?', say: 'Conosci qualcuno che cerca lavoro? Mandagli questo video.' },
  { question: 'Qual è il tuo settore?', say: 'In che settore lavori tu? Scrivilo nei commenti.' },
]);

// ── salary ─────────────────────────────────────────────────────────────────

function plainPeriodYear(job) {
  const value = job?.baseSalary?.value;
  return value?.unitText === 'YEAR' ? value : null;
}

/**
 * Lowest yearly figure a script may say: the Ticino minimum wage, the same floor
 * as `TICINO_MIN_ANNUAL_CHF` in build-plugins/shared/salaryDefaults.ts. A source
 * that marks a monthly pay as yearly would otherwise become «fino a 5 mila
 * franchi l'anno» (measured 2026-12-22 on a concierge job in Lugano).
 */
export const MIN_SPOKEN_YEARLY_CHF = 41600;

/**
 * The salary of a job as it may be spoken, or null. A figure is spoken only
 * when the employer reported it, the unit is the year and it is at least
 * MIN_SPOKEN_YEARLY_CHF.
 */
export function reportedYearlySalary(job) {
  if (String(job?.salarySource ?? '').toLowerCase() !== 'reported') return null;
  const value = plainPeriodYear(job);
  const min = Number(value?.minValue ?? job?.salaryMin);
  const max = Number(value?.maxValue ?? job?.salaryMax);
  const currency = String(job?.baseSalary?.currency ?? job?.currency ?? 'CHF').toUpperCase();
  if (currency !== 'CHF' || !Number.isFinite(min)) return null;
  if (Math.min(min, max > 0 ? max : min) < MIN_SPOKEN_YEARLY_CHF) return null;
  return { min: Math.round(min), max: Number.isFinite(max) && max > 0 ? Math.round(max) : Math.round(min) };
}

/** The highest reported salary, rounded DOWN to the thousand: «fino a 64 mila» is then always true. */
function topSalary(items) {
  const withSalary = items.filter((i) => i.salary);
  if (!withSalary.length) return null;
  const best = withSalary.reduce((a, b) => (b.salary.max > a.salary.max ? b : a));
  const thousands = Math.floor(best.salary.max / 1000);
  return thousands >= 1 ? { item: best, thousands, rounded: thousands * 1000 } : null;
}

// ── a job pick ─────────────────────────────────────────────────────────────

const plainJobText = (value) => decode(String(value ?? ''), { scope: 'strict' })
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*?)?\s*\/?>/gi, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/** A job pick enriched with what the script needs, or null when it is not a real, tellable vacancy. */
export function describeJob(pickInfo, job) {
  const title = plainJobText(job?.titleByLocale?.it || job?.title);
  const company = plainJobText(job?.company);
  const role = shortJobRole(title, { company });
  if (!role) return null;
  const spokenCompany = speakableCompany(company);
  const place = speakablePlace(plainJobText(job?.addressLocality || job?.location));
  return {
    slug: pickInfo.slug,
    path: pickInfo.path,
    views: Number(pickInfo.views) || 0,
    title,
    role: role.role,
    neutralRole: role.neutral,
    masculine: role.masculine,
    shownRole: capitalizeFirst(fitWords(role.role, 34)),
    company,
    spokenCompany,
    shownCompany: fitWords(spokenCompany, 34),
    place,
    salary: reportedYearlySalary(job),
  };
}

/**
 * Plain-text data sheet of the picks: the fact validator's «source» for a job
 * script (what the script may state, and nothing else).
 */
export function jobFactsSheet(items, { viewsSource = VIEWS_SOURCES.GA4_YESTERDAY } = {}) {
  const top = topSalary(items);
  return items.map((item, i) => [
    `Posizione ${i + 1}: ${item.title}`,
    item.role,
    item.neutralRole,
    item.company && `Azienda: ${item.company}`,
    item.spokenCompany,
    item.place && `Luogo: ${item.place}`,
    item.salary && `Stipendio indicato dall'azienda: da ${item.salary.min} a ${item.salary.max} franchi l'anno`,
    top && top.item === item && `Stipendio massimo arrotondato per difetto: ${top.rounded} franchi, ${top.thousands} mila franchi l'anno`,
    item.views > 0 && `${viewsSource === VIEWS_SOURCES.GA4_YESTERDAY ? 'Visite ieri' : 'Visite totali sul sito'}: ${item.views}`,
  ].filter(Boolean).join('\n')).join('\n\n');
}

/** «Employer · Place» when it fits the card, otherwise the employer alone, otherwise the place. */
function subtitleOf(item) {
  const both = [item.shownCompany, item.place].filter(Boolean).join(' · ');
  if ([...both].length <= 34) return both || undefined;
  return item.shownCompany || fitWords(item.place, 34) || undefined;
}

/** The employer name often says the place already («Aziende Industriali di Lugano»): then «a Lugano» is dropped. */
const placeInCompany = (item) => Boolean(item.place) && item.spokenCompany.toLowerCase().includes(item.place.toLowerCase());

/**
 * One countdown line: «Quinto: operatore di produzione.» — the place stays on the card; no agreement to get wrong.
 * `withPlace` adds «, a Lugano», only when the script would otherwise be too short.
 */
function countdownLine(rank, item, withPlace = false) {
  return `${capitalizeFirst(ORDINALS[rank - 1])}: ${item.role}${withPlace && item.place ? `, a ${item.place}` : ''}.`;
}

/** A sentence about the winner that never mis-agrees in gender. */
function winnerSentence(item, day) {
  const where = item.place && !placeInCompany(item) ? `, a ${item.place}` : '';
  const who = item.spokenCompany || 'Un datore di lavoro';
  if (item.masculine) {
    return pick([
      `${who}${where}, cerca un ${item.role}.`,
      `Al primo posto, ${who}${where}: cerca un ${item.role}.`,
      `${who} cerca un ${item.role}${item.place && !placeInCompany(item) ? ` a ${item.place}` : ''}.`,
    ], day, 'job-winner');
  }
  return pick([
    `${who}${where}: ${item.neutralRole}.`,
    `Al primo posto, ${who}${where}. Cerca: ${item.neutralRole}.`,
  ], day, 'job-winner');
}

const SITE_INVITATION = /(?:[Tt]rovi[^.]*|complete sono) sul sito/u;

// Phrases the video can do without, cheapest loss first: the card or another scene already says each of them.
// The roles, the figures, the podium names and the invitations to act stay.
const JOB_CUTS = Object.freeze([
  ['document', / È il più visto(?: ieri| sul sito)\./u, ''],
  ['document', / Lo trovi sul sito\./u, ''],
  ['follow', / Domani una nuova classifica\./u, ''],
  ['outro', / Le offerte complete sono sul sito, link in bio\./u, ''],
  ['document', / Guarda bene i requisiti prima di candidarti\./u, ''],
  ['outro', / Il link è in bio\./u, ''],
  ['outro', / Trovi le offerte sul sito\./u, ''],
  ['recap', /^In breve, ecco il podio da ricordare\.$/u, 'Ecco il podio.'],
  ['recap', /^In breve, il podio:/u, 'Il podio:'],
  ['follow', /^(Salvalo e segui il profilo) per le nuove offerte di lavoro\./u, '$1.'],
  ['follow', /^(?!Salvalo).+$/u, 'Segui il profilo: ogni giorno le offerte più viste.'],
]);

/**
 * Long role and employer names push the script over what the voice reads inside a story: drop redundant phrases, one
 * at a time, until it fits, without ever falling under the minimum. Changes the scenes in place.
 */
export function shortenJobScenes(scenes, { max, min }) {
  const total = () => scenes.reduce((sum, scene) => sum + countWords(scene.say), 0);
  for (const [type, pattern, replacement] of JOB_CUTS) {
    if (total() <= max) return;
    const scene = scenes.find((candidate) => candidate.type === type);
    if (!scene) continue;
    const before = scene.say;
    const after = before.replace(pattern, replacement);
    if (countWords(after) >= countWords(before)) continue;
    scene.say = after;
    if (total() < min) scene.say = before;
  }
}

/**
 * @param {{ items: object[], day: string, viewsSource?: string }} input
 *   `items` are describeJob() results, best first (rank 1). 3 to 5 items.
 * @returns {{ script: object, factsSheet: string, allowedNumbers: number[] }}
 */
export function buildJobScript({
  items, day, viewsSource = VIEWS_SOURCES.GA4_YESTERDAY, discovery = false, maxSpokenWords = VIDEO_LIMITS.jobMaxSpokenWords,
}) {
  if (!Array.isArray(items) || items.length < 3) throw new Error('un video di classifica ha bisogno di almeno 3 offerte');
  const n = Math.min(5, items.length);
  const ranked = items.slice(0, n);
  const yesterday = viewsSource === VIEWS_SOURCES.GA4_YESTERDAY;
  const when = yesterday ? { short: 'di ieri', long: 'ieri' } : { short: 'sul sito', long: 'sul nostro sito' };
  const salary = topSalary(ranked);
  const winner = ranked[0];

  const hook = salary
    ? pick(SALARY_HOOKS, day, 'job-hook-salary')({ n, k: salary.thousands })
    : pick(PLAIN_HOOKS, day, 'job-hook')({ n, when });
  const searchKeyword = salary
    ? `Quale lavoro paga fino a ${salary.thousands} mila franchi?`
    : `Quali offerte di lavoro sono più viste ${when.long}?`;
  if (discovery) {
    hook.title = searchKeyword;
    hook.say = `${searchKeyword} Ecco la classifica delle offerte.`;
  }
  const scenes = [{
    type: 'hook',
    say: hook.say,
    show: { kicker: 'LAVORO IN SVIZZERA', title: fitWords(hook.title, 64) },
  }];

  if (salary) {
    const rank = ranked.indexOf(salary.item) + 1;
    const holder = salary.item;
    scenes.push({
      type: 'number',
      say: `Eccolo, al ${ORDINALS[rank - 1]} posto: ${holder.role}. Lo stipendio dichiarato arriva fino a ${salary.thousands} mila franchi l'anno.`,
      show: {
        label: 'Stipendio dichiarato, fino a',
        value: salary.rounded,
        unit: 'CHF',
        note: fitWords([holder.shownRole, holder.place].filter(Boolean).join(' · '), 60),
      },
    });
  }

  // The whole countdown in one ranking card (the kit lists a full 1..n per scene); the voice stays under its word limit.
  const intro = pick(INTROS, day, 'job-intro')(n);
  const lines = [...ranked.keys()].reverse().map((i) => countdownLine(i + 1, ranked[i]));
  scenes.push({
    type: 'ranking',
    say: [intro, ...lines].join(' '),
    show: {
      title: fitWords(yesterday ? 'Le più viste di ieri' : 'Le più viste sul sito', 40),
      items: ranked.map((item, i) => ({
        rank: i + 1,
        title: item.shownRole,
        subtitle: subtitleOf(item),
      })),
    },
  });

  scenes.push({
    type: 'document',
    say: `${winnerSentence(winner, day)} È il più visto${yesterday ? ' ieri' : ' sul sito'}.`,
    show: {
      title: fitWords(capitalizeFirst(winner.role), 40),
      lines: [winner.spokenCompany, winner.place && !placeInCompany(winner) && `a ${winner.place}`].filter(Boolean).map((l) => fitWords(l, 64)),
      stamp: '1° posto',
    },
  });
  if (winner.views > 0 && yesterday) {
    scenes.push({
      type: 'number',
      say: `Il primo posto ha avuto ${winner.views} visite ieri.`,
      show: { label: 'Visite ieri al primo posto', value: winner.views, unit: 'visite' },
    });
  }
  scenes.push({ type: 'follow', say: pick(FOLLOWS, day, 'job-follow'), show: { text: 'Ogni giorno le offerte più viste' } });
  const podium = ranked.slice(0, 3);
  scenes.push({
    type: 'recap',
    say: 'In breve, ecco il podio da ricordare.',
    show: {
      title: 'Il podio',
      rows: podium.map((item, i) => ({ badge: String(i + 1), text: capitalizeFirst(firstWords(item.role, 4)) })),
    },
  });
  if (discovery) {
    const follow = scenes.find((scene) => scene.type === 'follow');
    follow.say = 'Salvalo e segui il profilo per le nuove offerte di lavoro.';
  }
  const outro = discovery
    ? { question: 'Mandalo a chi cerca lavoro', say: 'Mandalo a chi cerca lavoro. Trovi le offerte sul sito.' }
    : pick(OUTROS, day, 'job-outro');
  scenes.push({ type: 'outro', say: outro.say, show: { question: outro.question, cta: 'Tutte le offerte: link in bio' } });

  // The base script is short on purpose (every video must fit in a story). When the picks have very short roles it can
  // fall under the minimum: give back, one at a time, what the base left out, and stop as soon as it is long enough.
  const total = () => scenes.reduce((sum, scene) => sum + countWords(scene.say), 0);
  // Only just past the minimum: filling further made videos too long for a story (126 words, 60.7 s, on 2026-12-23).
  const enough = SCRIPT_WORDS.min + 2;
  // One invitation to the site is enough: never add a second one. («Le più viste sul sito» is a fact, not an invitation.)
  const saysSite = () => scenes.some((scene) => SITE_INVITATION.test(scene.say));
  const sceneOf = (type) => scenes.find((scene) => scene.type === type);
  const giveBack = [
    () => { const r = sceneOf('ranking'); r.say = [intro, ...[...ranked.keys()].reverse().map((i) => countdownLine(i + 1, ranked[i], true))].join(' '); },
    () => { const d = sceneOf('document'); d.say = `In cima c'è questo annuncio. ${d.say}`; },
    () => { const o = sceneOf('outro'); o.say = `${o.say} ${saysSite() ? 'Il link è in bio.' : 'Le offerte complete sono sul sito, link in bio.'}`; },
    () => { const d = sceneOf('document'); d.say = `${d.say} ${saysSite() ? 'Guarda bene i requisiti prima di candidarti.' : 'Lo trovi sul sito.'}`; },
    () => { const f = sceneOf('follow'); f.say = `${f.say} Domani una nuova classifica.`; },
    () => { const r = sceneOf('recap'); r.say = `In breve, il podio: ${podium.map((item) => item.role).join(', ')}.`.replace(/, ([^,]+)\.$/u, ' e $1.'); },
  ];
  for (const restore of giveBack) {
    if (total() >= enough) break;
    const snapshot = scenes.map((scene) => scene.say);
    restore();
    if (total() > SCRIPT_WORDS.max || scenes.some((scene) => countWords(scene.say) > MAX_SAY_WORDS)) scenes.forEach((scene, i) => { scene.say = snapshot[i]; });
  }

  shortenJobScenes(scenes, { max: maxSpokenWords, min: SCRIPT_WORDS.min });

  for (const scene of scenes) {
    const count = scene.say.trim().split(/\s+/u).length;
    if (count > MAX_SAY_WORDS) throw new Error(`il parlato della scena ${scene.type} è troppo lungo (${count} parole)`);
  }
  const script = {
    ...scriptEnvelope({
      kind: 'job',
      day,
      sourceUrl: `${SITE_URL}${winner.path}/`,
      sourceLabel: 'frontaliereticino.ch · offerte di lavoro',
    }),
    scenes: scenes.map((scene) => ({ ...scene, say: speakable(scene.say) })),
    ...(discovery ? { searchKeyword, searchKeywordSource: 'domanda', hookFamily: 'classifica', hashtags: ['#frontalieri', '#ticino', '#offertedilavoro'] } : {}),
    summary: `Le ${n} offerte di lavoro più viste ${when.long}${salary ? `, una con stipendio fino a ${salary.thousands} mila franchi l'anno` : ''}.`,
  };
  return {
    script,
    factsSheet: jobFactsSheet(ranked, { viewsSource }),
    allowedNumbers: [1, 2, 3, 4, 5, n],
  };
}
