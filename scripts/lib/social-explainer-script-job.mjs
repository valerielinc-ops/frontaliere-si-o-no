/**
 * social-explainer-script-job.mjs — the `job` explainer script.
 *
 * Deterministic, no LLM: the five most-viewed jobs of the report day (the same
 * GA4 ranking the slide carousel used) told as a countdown, 5 → 1. Hooks,
 * follow lines and outros rotate on a stable hash of the day, so a re-run of the
 * same day yields the same script and consecutive days do not repeat.
 *
 * Only facts that are really in the job record are spoken: title, employer,
 * place and — ONLY when the employer reported it (`salarySource: "reported"`,
 * per year) — the salary. An estimate is never presented as an offer.
 */
import { createHash } from 'node:crypto';

import {
  displayJobTitle,
  speakableJobTitle,
  speakableCompany,
  speakablePlace,
  speakable,
} from './social-explainer-speech.mjs';
import { scriptEnvelope } from './social-explainer-script.mjs';

const SITE_URL = 'https://frontaliereticino.ch';
const ORDINALS = Object.freeze(['primo', 'secondo', 'terzo', 'quarto', 'quinto']);

/** Stable variant index: same day, same choice; the salt keeps the pools independent. */
export function rotationIndex(day, salt, size) {
  const digest = createHash('sha256').update(`${salt}:${day}`).digest();
  return digest.readUInt32BE(0) % size;
}

const HOOKS = Object.freeze([
  { title: 'Quali lavori cercano i frontalieri?', kicker: 'CLASSIFICA DI IERI', say: (n) => `Quali offerte di lavoro hanno attirato più frontalieri ieri? Te le racconto in classifica, dal ${ORDINALS[n - 1]} al primo posto.` },
  { title: 'Che lavoro va per la maggiore?', kicker: 'LE PIÙ VISTE', say: (n) => `Sai quali annunci in Svizzera hanno avuto più visite ieri? Ecco le prime ${n}, partendo dal fondo.` },
  { title: 'Cosa stanno guardando gli altri?', kicker: 'LAVORO IN SVIZZERA', say: (n) => `Vuoi sapere che lavoro cercano gli altri frontalieri? Ecco le ${n} offerte più viste di ieri, in ordine di visite.` },
  { title: 'Quale annuncio ha vinto ieri?', kicker: 'IL CONTO ALLA ROVESCIA', say: (n) => `Chi ha vinto ieri la gara degli annunci di lavoro? Facciamo il conto alla rovescia di ${n} offerte, dall'ultima alla prima.` },
]);
const FOLLOWS = Object.freeze([
  'Segui il profilo: ogni giorno ti mostro le offerte di lavoro più viste dai frontalieri.',
  'Se cerchi lavoro in Svizzera, segui il profilo: ogni giorno la classifica delle offerte più viste.',
  'Non perderti quelle di domani: segui il profilo e trovi ogni giorno le offerte che i frontalieri guardano di più.',
]);
const OUTROS = Object.freeze([
  { question: 'Quale di queste offerte ti interessa di più?', cta: 'Tutte le offerte: link in bio', say: 'Quale di queste offerte ti interessa di più? Scrivilo nei commenti. Le trovi tutte sul sito, con il link in bio.' },
  { question: 'Che lavoro stai cercando tu?', cta: 'Tutte le offerte: link in bio', say: 'Tu che lavoro stai cercando? Raccontacelo nei commenti. Le offerte complete le trovi sul sito, link in bio.' },
  { question: 'Quale posto ti ha sorpreso?', cta: 'Tutte le offerte: link in bio', say: 'Quale posto della classifica ti ha sorpreso di più? Dimmelo nei commenti. Per leggere gli annunci, usa il link in bio.' },
]);

function plainPeriodYear(job) {
  const value = job?.baseSalary?.value;
  return value?.unitText === 'YEAR' ? value : null;
}

/**
 * The salary of a job as it may be spoken, or null. A figure is spoken only
 * when the employer reported it and the unit is the year.
 */
export function reportedYearlySalary(job) {
  if (String(job?.salarySource ?? '').toLowerCase() !== 'reported') return null;
  const value = plainPeriodYear(job);
  const min = Number(value?.minValue ?? job?.salaryMin);
  const max = Number(value?.maxValue ?? job?.salaryMax);
  const currency = String(job?.baseSalary?.currency ?? job?.currency ?? 'CHF').toUpperCase();
  if (currency !== 'CHF' || !Number.isFinite(min) || min <= 0) return null;
  return { min: Math.round(min), max: Number.isFinite(max) && max > 0 ? Math.round(max) : Math.round(min) };
}

function salaryShow(salary) {
  if (!salary) return undefined;
  const swiss = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return salary.min === salary.max ? `CHF ${swiss(salary.min)} l'anno` : `CHF ${swiss(salary.min)}–${swiss(salary.max)} l'anno`;
}

function salarySay(salary) {
  if (!salary) return '';
  return salary.min === salary.max
    ? ` Lo stipendio indicato è di ${salary.min} franchi l'anno.`
    : ` Lo stipendio indicato va da ${salary.min} a ${salary.max} franchi l'anno.`;
}

/** A job pick enriched with what the script needs, or null when it is unusable. */
export function describeJob(pick, job) {
  const title = String(job?.titleByLocale?.it || job?.title || '').trim();
  const spokenTitle = speakableJobTitle(title);
  if (!spokenTitle) return null;
  const company = String(job?.company ?? '').replace(/\s+/g, ' ').trim();
  const place = speakablePlace(job?.addressLocality || job?.location);
  return {
    slug: pick.slug,
    path: pick.path,
    views: Number(pick.views) || 0,
    title,
    spokenTitle,
    shownTitle: displayJobTitle(title),
    company,
    spokenCompany: speakableCompany(company),
    place,
    salary: reportedYearlySalary(job),
  };
}

/**
 * Plain-text data sheet of the picks: the fact validator's «source» for a job
 * script (what the script may state, and nothing else).
 */
export function jobFactsSheet(items) {
  return items.map((item, i) => [
    `Posizione ${i + 1}: ${item.title}`,
    item.spokenTitle,
    item.shownTitle,
    item.company && `Azienda: ${item.company}`,
    item.spokenCompany && item.spokenCompany,
    item.place && `Luogo: ${item.place}`,
    item.salary && `Stipendio indicato: ${item.salary.min} - ${item.salary.max} franchi l'anno`,
    `Visite: ${item.views}`,
  ].filter(Boolean).join('\n')).join('\n\n');
}

function itemSay(item, ordinal) {
  const where = [item.spokenCompany && `offerto da ${item.spokenCompany}`, item.place && `a ${item.place}`].filter(Boolean).join(', ');
  return `${ordinal === 'primo' ? 'Al primo posto' : `Al ${ordinal} posto`}: ${item.spokenTitle}${where ? `, ${where}` : ''}.${salarySay(item.salary)}`;
}

/**
 * @param {{ items: object[], day: string }} input `items` are describeJob()
 *   results, best first (rank 1). 3 to 5 items.
 * @returns {{ script: object, factsSheet: string, allowedNumbers: number[] }}
 */
export function buildJobScript({ items, day }) {
  if (!Array.isArray(items) || items.length < 3) throw new Error('un video di classifica ha bisogno di almeno 3 offerte');
  const n = Math.min(5, items.length);
  const ranked = items.slice(0, n);
  const hook = HOOKS[rotationIndex(day, 'job-hook', HOOKS.length)];
  const follow = FOLLOWS[rotationIndex(day, 'job-follow', FOLLOWS.length)];
  const outro = OUTROS[rotationIndex(day, 'job-outro', OUTROS.length)];

  const scenes = [{
    type: 'hook',
    say: hook.say(n),
    show: { kicker: hook.kicker, title: hook.title },
  }];

  // The countdown walks from the bottom: pairs of ranks per scene, the winner alone.
  const order = ranked.map((item, i) => ({ item, rank: i + 1 })).reverse();
  const groups = [];
  for (let i = 0; i < order.length; i += 2) groups.push(order.slice(i, i + 2));
  for (const group of groups) {
    scenes.push({
      type: 'ranking',
      say: group.map(({ item, rank }) => itemSay(item, ORDINALS[rank - 1])).join(' '),
      show: {
        title: group.length === 1 && group[0].rank === 1 ? 'Al primo posto' : 'Il conto alla rovescia',
        items: group.map(({ item, rank }) => ({
          rank,
          title: item.shownTitle,
          subtitle: [item.company, item.place].filter(Boolean).join(' · ') || undefined,
          value: salaryShow(item.salary),
        })),
      },
    });
  }

  const winner = ranked[0];
  if (winner.views > 0) {
    scenes.push({
      type: 'number',
      say: `Il primo posto ha avuto ${winner.views} visite in un giorno solo.`,
      show: { label: 'Visite ieri al primo posto', value: winner.views, unit: 'visite' },
    });
  }
  scenes.push({ type: 'follow', say: follow, show: { text: 'Ogni giorno la classifica delle offerte più viste' } });
  scenes.push({
    type: 'recap',
    say: `Ricapitolando: il podio è ${ranked.slice(0, 3).map((item) => item.spokenTitle).join(', poi ')}.`,
    show: {
      title: 'Il podio di ieri',
      rows: ranked.slice(0, 3).map((item, i) => ({ badge: String(i + 1), text: item.shownTitle })),
    },
  });
  scenes.push({
    type: 'outro',
    say: outro.say,
    show: { question: outro.question, cta: outro.cta },
  });

  const script = {
    ...scriptEnvelope({
      kind: 'job',
      day,
      sourceUrl: `${SITE_URL}${winner.path}/`,
      sourceLabel: 'frontaliereticino.ch · offerte di lavoro più viste',
    }),
    scenes: scenes.map((scene) => ({ ...scene, say: speakable(scene.say) })),
    summary: `Le ${n} offerte di lavoro più viste dai frontalieri ieri, dal ${ORDINALS[n - 1]} al primo posto.`,
  };
  return {
    script,
    factsSheet: jobFactsSheet(ranked),
    allowedNumbers: ranked.map((_, i) => i + 1),
  };
}
