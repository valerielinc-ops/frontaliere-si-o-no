/**
 * Deterministic, quota-free content builder for the weekly "best/worst dogane"
 * ranking digest (evergreen sibling of events-digest-content.mjs, same
 * pattern: one stable id/slug per canton, body refreshed weekly, no LLM/no
 * quota). Ticino is the original article and the default; the other border
 * cantons are listed in BORDER_RANKING_CANTONS.
 *
 * Needs crossing display names / regions / per-crossing page links from
 * `build-plugins/borderWaitData.ts` (a `.ts` module) — so, unlike the pure
 * `border-wait-ranking.mjs` aggregation lib, this file must run under `tsx`
 * (or vitest, which transforms TS the same way), never plain `node`. Same
 * split as scripts/check-border-data-health.mjs. `services/borderWaitFormat.ts`
 * is the same kind of `.ts` dependency — shared with the React widget so the
 * two never render two different roundings of the same minute value.
 */
import {
  BORDER_WAIT_CROSSINGS,
  BORDER_CROSSING_DISPLAY,
  CROSSING_TO_REGION,
  REGION_TO_COUNTRY,
  isTicinoCrossing,
  buildOggiPath,
  buildRootHubPath,
} from '../../build-plugins/borderWaitData.ts';
import { fmtMinutes, fmtSignedMinutesDelta } from '../../services/borderWaitFormat.ts';
import { BORDER_WAIT_CADENCE } from './border-wait-cadence.mjs';
import { MIN_SAMPLES_FOR_RANKING } from './border-wait-ranking.mjs';

/**
 * Stable, evergreen identity of the Ticino ranking — never changes (no date in
 * id/slug → no flooding). Equal to rankingArticleIdentity('TI').
 */
export const RANKING_ARTICLE_ID = 'classifica-dogane-ticino';
export const RANKING_ARTICLE_SLUGS = {
  it: 'classifica-dogane-ticino',
  en: 'ticino-border-crossing-ranking',
  de: 'rangliste-grenzuebergaenge-tessin',
  fr: 'classement-douanes-tessin',
};

/**
 * Place phrases of each border canton (URL group code of
 * data/canton-url-slugs.json), one slot per spot where the copy names the
 * canton. Ticino's slots reproduce the original Ticino-only wording byte for
 * byte, so `classifica-dogane-ticino` does not change by being parametrised.
 * `slug` is the per-locale canton slug of data/canton-url-slugs.json: the
 * article identity is derived from it (see rankingArticleIdentity).
 *
 * The other thirteen are the cantons/groups that have crossings in
 * data/borderCrossings.ts; there is no ranking for a canton without one.
 */
export const BORDER_RANKING_CANTONS = Object.freeze({
  TI: {
    slug: { it: 'ticino', en: 'ticino', de: 'tessin', fr: 'tessin' },
    it: { in: 'in Ticino', of: 'del Ticino', ofCanton: 'del Canton Ticino', eachCrossing: 'ogni dogana ticinese', atCrossings: 'sulle dogane ticinesi' },
    en: { name: 'Ticino', in: 'in Ticino', cantonCrossing: 'a Canton Ticino border crossing', everyCrossing: 'every Ticino border crossing', atCrossings: 'at Ticino border crossings' },
    de: { in: 'im Tessin', inCanton: 'im Kanton Tessin', everyCrossing: 'an jedem Tessiner Grenzübergang', atCrossings: 'an den Tessiner Grenzübergängen' },
    fr: { titleOf: 'des douanes tessinoises', of: 'du Tessin', ofCanton: 'du canton du Tessin', eachCrossing: 'chaque douane tessinoise', atCrossings: 'aux douanes tessinoises' },
  },
  GR: place({ it: 'grigioni', en: 'graubunden', de: 'graubunden', fr: 'grisons' }, ['nei Grigioni', 'dei Grigioni', 'del Canton Grigioni'], ['Graubünden', 'Canton Graubünden'], ['in Graubünden', 'im Kanton Graubünden'], ['des Grisons', 'du canton des Grisons']),
  VS: place({ it: 'vallese', en: 'valais', de: 'wallis', fr: 'valais' }, ['in Vallese', 'del Vallese', 'del Canton Vallese'], ['Valais', 'Canton Valais'], ['im Wallis', 'im Kanton Wallis'], ['du Valais', 'du canton du Valais']),
  GE: place({ it: 'ginevra', en: 'geneva', de: 'genf', fr: 'geneve' }, ['nel Canton Ginevra', 'del Canton Ginevra', 'del Canton Ginevra'], ['Geneva', 'Canton Geneva'], ['im Kanton Genf', 'im Kanton Genf'], ['du canton de Genève', 'du canton de Genève']),
  VD: place({ it: 'vaud', en: 'vaud', de: 'waadt', fr: 'vaud' }, ['nel Canton Vaud', 'del Canton Vaud', 'del Canton Vaud'], ['Vaud', 'Canton Vaud'], ['in der Waadt', 'im Kanton Waadt'], ['du canton de Vaud', 'du canton de Vaud']),
  NE: place({ it: 'neuchatel', en: 'neuchatel', de: 'neuenburg', fr: 'neuchatel' }, ['nel Canton Neuchâtel', 'del Canton Neuchâtel', 'del Canton Neuchâtel'], ['Neuchâtel', 'Canton Neuchâtel'], ['in Neuenburg', 'im Kanton Neuenburg'], ['de Neuchâtel', 'du canton de Neuchâtel']),
  JU: place({ it: 'giura', en: 'jura', de: 'jura', fr: 'jura' }, ['nel Giura', 'del Giura', 'del Canton Giura'], ['Jura', 'Canton Jura'], ['im Jura', 'im Kanton Jura'], ['du Jura', 'du canton du Jura']),
  SO: place({ it: 'soletta', en: 'solothurn', de: 'solothurn', fr: 'soleure' }, ['nel Canton Soletta', 'del Canton Soletta', 'del Canton Soletta'], ['Solothurn', 'Canton Solothurn'], ['im Kanton Solothurn', 'im Kanton Solothurn'], ['de Soleure', 'du canton de Soleure']),
  BASILEA: place({ it: 'basilea', en: 'basel', de: 'basel', fr: 'bale' }, ['nella regione di Basilea', 'della regione di Basilea', 'della regione di Basilea'], ['Basel', 'the Basel region'], ['in der Region Basel', 'in der Region Basel'], ['de la région de Bâle', 'de la région de Bâle']),
  AG: place({ it: 'argovia', en: 'aargau', de: 'aargau', fr: 'argovie' }, ['in Argovia', "dell'Argovia", 'del Canton Argovia'], ['Aargau', 'Canton Aargau'], ['im Aargau', 'im Kanton Aargau'], ["d'Argovie", "du canton d'Argovie"]),
  ZH: place({ it: 'zurigo', en: 'zurich', de: 'zurich', fr: 'zurich' }, ['nel Canton Zurigo', 'del Canton Zurigo', 'del Canton Zurigo'], ['Zurich', 'Canton Zurich'], ['im Kanton Zürich', 'im Kanton Zürich'], ['du canton de Zurich', 'du canton de Zurich']),
  SH: place({ it: 'sciaffusa', en: 'schaffhausen', de: 'schaffhausen', fr: 'schaffhouse' }, ['nel Canton Sciaffusa', 'del Canton Sciaffusa', 'del Canton Sciaffusa'], ['Schaffhausen', 'Canton Schaffhausen'], ['im Kanton Schaffhausen', 'im Kanton Schaffhausen'], ['du canton de Schaffhouse', 'du canton de Schaffhouse']),
  TG: place({ it: 'turgovia', en: 'thurgau', de: 'thurgau', fr: 'thurgovie' }, ['in Turgovia', 'della Turgovia', 'del Canton Turgovia'], ['Thurgau', 'Canton Thurgau'], ['im Thurgau', 'im Kanton Thurgau'], ['de Thurgovie', 'du canton de Thurgovie']),
  SG: place({ it: 'san-gallo', en: 'st-gallen', de: 'st-gallen', fr: 'saint-gall' }, ['nel Canton San Gallo', 'del Canton San Gallo', 'del Canton San Gallo'], ['St. Gallen', 'Canton St. Gallen'], ['im Kanton St. Gallen', 'im Kanton St. Gallen'], ['du canton de Saint-Gall', 'du canton de Saint-Gall']),
});

/** Slots of a non-Ticino canton from its few irregular phrases. */
function place(slug, [itIn, itOf, itOfCanton], [enName, enCanton], [deIn, deInCanton], [frOf, frOfCanton]) {
  return {
    slug,
    it: { in: itIn, of: itOf, ofCanton: itOfCanton, eachCrossing: `ogni dogana ${itOf}`, atCrossings: `sulle dogane ${itOf}` },
    en: { name: enName, in: `in ${enName}`, cantonCrossing: `a ${enCanton} border crossing`, everyCrossing: `every border crossing in ${enName}`, atCrossings: `at border crossings in ${enName}` },
    de: { in: deIn, inCanton: deInCanton, everyCrossing: `an jedem Grenzübergang ${deIn}`, atCrossings: `an den Grenzübergängen ${deIn}` },
    fr: { titleOf: `des douanes ${frOf}`, of: frOf, ofCanton: frOfCanton, eachCrossing: `chaque douane ${frOf}`, atCrossings: `aux douanes ${frOf}` },
  };
}

/**
 * Stable evergreen identity of a canton's ranking. Ticino keeps the original
 * id/slugs (asserted equal to RANKING_ARTICLE_ID/SLUGS by the tests).
 */
export function rankingArticleIdentity(canton = 'TI') {
  const profile = BORDER_RANKING_CANTONS[canton];
  if (!profile) throw new Error(`no border-wait ranking for canton ${canton}`);
  return {
    id: `classifica-dogane-${profile.slug.it}`,
    slugs: {
      it: `classifica-dogane-${profile.slug.it}`,
      en: `${profile.slug.en}-border-crossing-ranking`,
      de: `rangliste-grenzuebergaenge-${profile.slug.de}`,
      fr: `classement-douanes-${profile.slug.fr}`,
    },
  };
}

const COUNTRY_LABEL = {
  it: { IT: 'Italia', FR: 'Francia', DE: 'Germania', AT: 'Austria', LI: 'Liechtenstein' },
  en: { IT: 'Italy', FR: 'France', DE: 'Germany', AT: 'Austria', LI: 'Liechtenstein' },
  de: { IT: 'Italien', FR: 'Frankreich', DE: 'Deutschland', AT: 'Österreich', LI: 'Liechtenstein' },
  fr: { IT: 'Italie', FR: 'France', DE: 'Allemagne', AT: 'Autriche', LI: 'Liechtenstein' },
};

const LOCALES = ['it', 'en', 'de', 'fr'];
const MAX_TOP = 5;
const MAX_TABLE_ROWS = 20;

// Small, stable set (3 regions) — not imported from the i18n copy bundle to
// keep this a pure/no-dependency content builder; mirrors borderWaitData.ts's
// own precedent of deliberately duplicating a small stable constant across a
// module boundary (see that file's header comment).
const REGION_LABEL = {
  it: { 'ticino-como': 'Ticino–Como', 'ticino-varese': 'Ticino–Varese', 'ticino-verbano': 'Ticino–Verbano' },
  en: { 'ticino-como': 'Ticino–Como', 'ticino-varese': 'Ticino–Varese', 'ticino-verbano': 'Ticino–Verbano' },
  de: { 'ticino-como': 'Tessin–Como', 'ticino-varese': 'Tessin–Varese', 'ticino-verbano': 'Tessin–Verbano' },
  fr: { 'ticino-como': 'Tessin–Côme', 'ticino-varese': 'Tessin–Varèse', 'ticino-verbano': 'Tessin–Verbano' },
};

const MONTHS = {
  it: ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  de: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
};

function humanDate(dateIso, locale) {
  const [y, mo, d] = dateIso.split('-').map(Number);
  const month = MONTHS[locale][mo - 1];
  if (locale === 'de') return `${d}. ${month} ${y}`;
  return `${d} ${month} ${y}`;
}

/** "27 giugno – 3 luglio 2026" (same month collapses to a single month name). */
function humanDateRange(weekStart, weekEnd, locale) {
  const [ys, mos, ds] = weekStart.split('-').map(Number);
  const [ye, moe, de] = weekEnd.split('-').map(Number);
  if (ys === ye && mos === moe) {
    const month = MONTHS[locale][mos - 1];
    return locale === 'de' ? `${ds}.–${de}. ${month} ${ye}` : `${ds}–${de} ${month} ${ye}`;
  }
  return `${humanDate(weekStart, locale)} – ${humanDate(weekEnd, locale)}`;
}

function displayName(slug) {
  return BORDER_CROSSING_DISPLAY[slug] || slug;
}

function crossingLink(locale, slug) {
  return `[${displayName(slug)}](${buildOggiPath(locale, slug)})`;
}

/**
 * Zone of a crossing inside one canton's ranking. Ticino keeps its three
 * lake/province regions; every other canton's regions are named after the
 * foreign country they lead into (a canton has at most one region per
 * country, and the Italian-only BORDER_REGION_DISPLAY has no other locales).
 */
function zoneKey(canton, slug) {
  const region = CROSSING_TO_REGION[slug];
  if (!region) return null;
  return canton === 'TI' ? region : REGION_TO_COUNTRY[region] ?? null;
}

function zoneLabel(canton, locale, key) {
  if (!key) return '';
  return (canton === 'TI' ? REGION_LABEL[locale][key] : COUNTRY_LABEL[locale][key]) || '';
}

function regionLabel(locale, slug, canton = 'TI') {
  return zoneLabel(canton, locale, zoneKey(canton, slug));
}

function trendArrow(direction) {
  if (direction === 'worse') return '▲';
  if (direction === 'better') return '▼';
  return '→';
}

/** Fastest vs. slowest crossing within each zone that has ≥2 ranked crossings. */
function regionBreakdown(known, canton = 'TI') {
  const byRegion = new Map();
  for (const r of known) {
    const region = zoneKey(canton, r.slug);
    if (!region) continue;
    if (!byRegion.has(region)) byRegion.set(region, []);
    byRegion.get(region).push(r);
  }
  const rows = [];
  for (const [region, entries] of byRegion.entries()) {
    if (entries.length < 2) continue;
    const sorted = [...entries].sort((a, b) => a.avgMinutes - b.avgMinutes);
    rows.push({ region, fastest: sorted[0], slowest: sorted[sorted.length - 1] });
  }
  return rows;
}

const T = {
  it: {
    title: (p) => `Classifica delle dogane ${p.in}: le migliori e le peggiori per tempo di attesa`,
    excerpt: (p) =>
      `Ogni dogana ${p.of}, classificata per tempo medio di attesa: qual è la più veloce, qual è la più lenta, e quanti minuti di vita si guadagnano (o si perdono) a sceglierne una piuttosto che un’altra.`,
    imageAlt: (p) => `Traffico in coda a una dogana ${p.ofCanton}`,
    h1: (p) => `Le dogane ${p.of}, dalla più veloce alla più lenta`,
    weekOf: (rangeLabel) => `📅 Settimana del **${rangeLabel}**. ${BORDER_WAIT_CADENCE.it}`,
    intro: (p) =>
      `Ecco chi vince e chi perde questa settimana. La classifica confronta il tempo medio totale (avvicinamento + attesa al varco) di ${p.eachCrossing}, così sai in anticipo dove rischi di perdere tempo e dove invece puoi risparmiarlo.`,
    noData:
      'Non ci sono ancora abbastanza dati raccolti per stilare una classifica affidabile. Torna tra qualche giorno: la raccolta è continua e la pagina si aggiorna automaticamente.',
    bestH: 'Le 5 dogane più veloci',
    worstH: 'Le 5 dogane più lente',
    funFactCallout: (fact) =>
      `📊 **Il conto della vita perduta (o guadagnata).** Chi attraversa ogni giorno ${crossingLink('it', fact.worstSlug)} invece di ${crossingLink('it', fact.bestSlug)} perde in media **${fmtMinutes(fact.deltaMinutesPerCrossing)} in più a ogni passaggio**. Su base annua (2 passaggi al giorno, ~230 giornate lavorative) fanno **${fact.minutesPerYear.toLocaleString('it-CH')} minuti**, cioè **${fact.hoursPerYear} ore** — quasi ${fact.workingDaysLostPerYear} giornate intere passate in coda in più all'anno.`,
    moverImproved: (slug, deltaLabel) =>
      `🟢 **Chi è migliorata di più:** ${crossingLink('it', slug)} ha guadagnato **${deltaLabel}** rispetto alla settimana scorsa — se la eviti di solito, potrebbe valere la pena riprovarla.`,
    moverWorsened: (slug, deltaLabel) =>
      `🔴 **Chi è peggiorata di più:** ${crossingLink('it', slug)} ha perso **${deltaLabel}** rispetto alla settimana scorsa — se la usi abitualmente, meglio tenere d'occhio un'alternativa.`,
    tip: '💡 Prima di partire, controlla l’ultima attesa misurata al tuo valico abituale e l’ora della misura: se la coda è lunga, confronta un valico vicino o sposta la partenza.',
    tableH: 'Classifica completa',
    tableIntro:
      'Tempo medio totale (avvicinamento + attesa al varco) calcolato sugli ultimi 7 giorni. La colonna "Δ" mostra la variazione in minuti rispetto alla settimana precedente; la freccia ne indica la direzione.',
    colRank: '#',
    colCrossing: 'Dogana',
    colRegion: 'Zona',
    colWait: 'Attesa media',
    colDelta: 'Δ 7gg',
    colTrend: 'Tendenza',
    howH: 'Come leggere questi dati',
    how: `I tempi arrivano dalle misure del traffico sulle strade che portano ai valichi. ${BORDER_WAIT_CADENCE.it} La classifica usa una **media pesata** sugli ultimi 7 giorni — le ore con più rilevazioni contano di più, così un singolo picco isolato non falsa il quadro. Le dogane con poche rilevazioni non vengono classificate, per lo stesso motivo. La colonna "Δ 7gg" confronta la media di questa settimana con quella della settimana precedente (stessa finestra di 7 giorni, spostata indietro): un valore positivo (▲) significa che il valico è diventato più lento, uno negativo (▼) che è migliorato. Per il traffico live di ogni singolo valico vedi la [pagina traffico dogane](${buildRootHubPath('it')}).`,
    adviceH: 'Cosa fare con questi dati',
    adviceIntro:
      "Una classifica settimanale serve solo se la usi *prima* di partire, non dopo. Tre modi pratici di sfruttarla: scegli il valico più veloce della tua zona per gli spostamenti flessibili; se il tuo valico abituale è peggiorato molto rispetto alla settimana scorsa (vedi sopra), prova un'alternativa nella stessa zona per qualche giorno; e se puoi scegliere l'orario, ricorda che una media settimanale non distingue un'ora dall'altra — guarda le attese per ora sulla pagina del tuo valico.",
    regionH: 'Il confronto zona per zona',
    regionIntro: (label, fastLink, fastMin, slowLink, slowMin) =>
      `**${label}**: ${fastLink} è la più rapida (${fastMin}), ${slowLink} la più lenta (${slowMin}).`,
    weeklyRecap: (improved, worsened) => {
      if (improved === 0 && worsened === 0) return 'Questa settimana la situazione è rimasta sostanzialmente stabile su tutti i valichi monitorati.';
      return `Questa settimana ${improved} ${improved === 1 ? 'valico è migliorato' : 'valichi sono migliorati'} e ${worsened} ${worsened === 1 ? 'è peggiorato' : 'sono peggiorati'} in modo significativo rispetto alla settimana precedente — il traffico di confine cambia più spesso di quanto si pensi, per questo la classifica si aggiorna ogni settimana invece di restare fissa.`;
    },
    faq: (fact, p) => [
      {
        q: `Qual è la dogana più veloce ${p.of} oggi?`,
        a: fact
          ? `In base agli ultimi 7 giorni di dati, ${displayName(fact.bestSlug)} è la dogana con il tempo di attesa medio più basso. La classifica completa qui sopra si aggiorna ogni settimana.`
          : `La classifica si aggiorna ogni settimana in base ai dati di traffico raccolti ${p.atCrossings}.`,
      },
      {
        q: 'Con che frequenza vengono aggiornati i tempi di attesa?',
        a: `${BORDER_WAIT_CADENCE.it} La classifica di questo articolo si ricalcola una volta a settimana sulla media degli ultimi 7 giorni.`,
      },
      {
        q: 'Quanti minuti si perdono davvero scegliendo la dogana sbagliata?',
        a: fact
          ? `Nel confronto peggiore/migliore attuale, la differenza è di circa ${fmtMinutes(fact.deltaMinutesPerCrossing)} a passaggio: su due passaggi al giorno per circa 230 giornate lavorative fanno circa ${fact.hoursPerYear} ore all'anno.`
          : "Dipende dalla differenza tra la dogana scelta e l'alternativa più veloce nello stesso periodo: la stima si trova nel riquadro dedicato qui sopra, quando disponibile.",
      },
    ],
  },
  en: {
    title: (p) => `${p.name} border crossing ranking: the fastest and slowest for wait times`,
    excerpt: (p) =>
      `Every border crossing ${p.in}, ranked by average wait time: which one is fastest, which is slowest, and how many minutes of your life you gain (or lose) picking one over another.`,
    imageAlt: (p) => `Queuing traffic at ${p.cantonCrossing}`,
    h1: (p) => `${p.name} border crossings, from fastest to slowest`,
    weekOf: (rangeLabel) => `📅 Week of **${rangeLabel}**. ${BORDER_WAIT_CADENCE.en}`,
    intro: (p) =>
      `Here's who wins and who loses this week. The ranking compares the average total time (approach + checkpoint queue) at ${p.everyCrossing}, so you know in advance where you're likely to lose time — and where you can save it.`,
    noData:
      "Not enough data has been collected yet for a reliable ranking. Check back in a few days — collection is continuous and this page refreshes automatically.",
    bestH: 'The 5 fastest crossings',
    worstH: 'The 5 slowest crossings',
    funFactCallout: (fact) =>
      `📊 **The lost-life math.** Someone crossing every day at ${crossingLink('en', fact.worstSlug)} instead of ${crossingLink('en', fact.bestSlug)} loses, on average, **${fmtMinutes(fact.deltaMinutesPerCrossing)} extra per crossing**. Over a year (2 crossings/day, ~230 working days) that's **${fact.minutesPerYear.toLocaleString('en-CH')} minutes** — **${fact.hoursPerYear} hours**, or almost ${fact.workingDaysLostPerYear} full extra days stuck in traffic.`,
    moverImproved: (slug, deltaLabel) =>
      `🟢 **Biggest improvement:** ${crossingLink('en', slug)} gained **${deltaLabel}** versus last week — if you usually avoid it, it might be worth another try.`,
    moverWorsened: (slug, deltaLabel) =>
      `🔴 **Biggest worsening:** ${crossingLink('en', slug)} lost **${deltaLabel}** versus last week — if it's your usual crossing, keep an alternative in mind.`,
    tip: "💡 Before you leave, check the latest wait measured at your usual crossing and when it was taken: if the queue is long, compare a nearby crossing or shift your departure.",
    tableH: 'Full ranking',
    tableIntro:
      'Average total time (approach + checkpoint queue) over the last 7 days. The "Δ" column shows the change in minutes versus the previous week; the arrow shows its direction.',
    colRank: '#',
    colCrossing: 'Crossing',
    colRegion: 'Area',
    colWait: 'Avg. wait',
    colDelta: 'Δ 7d',
    colTrend: 'Trend',
    howH: 'How to read this data',
    how: `Wait times come from traffic measurements on the roads leading to each crossing. ${BORDER_WAIT_CADENCE.en} The ranking uses a **weighted average** over the last 7 days — hours with more readings count more, so a single isolated spike doesn't skew the picture. Crossings with too few readings are excluded for the same reason. The "Δ 7d" column compares this week's average with the previous week's (same 7-day window, shifted back): a positive value (▲) means the crossing got slower, a negative one (▼) means it improved. For live traffic at any single crossing, see the [border-wait hub](${buildRootHubPath('en')}).`,
    adviceH: 'What to actually do with this data',
    adviceIntro:
      "A weekly ranking is only useful if you act on it *before* you leave, not after. Three practical ways to use it: pick the fastest crossing in your area when your schedule is flexible; if your usual crossing got a lot worse this week (see above), try an alternative in the same area for a few days; and if you can choose your departure time, remember that a weekly average does not tell one hour from another — look at the waits by hour on the page of your crossing.",
    regionH: 'Area by area',
    regionIntro: (label, fastLink, fastMin, slowLink, slowMin) =>
      `**${label}**: ${fastLink} is the fastest (${fastMin}), ${slowLink} the slowest (${slowMin}).`,
    weeklyRecap: (improved, worsened) => {
      if (improved === 0 && worsened === 0) return 'This week the situation stayed largely stable across every monitored crossing.';
      return `This week ${improved} ${improved === 1 ? 'crossing' : 'crossings'} improved and ${worsened} ${worsened === 1 ? 'crossing' : 'crossings'} got significantly worse versus the previous week — border traffic shifts more often than people assume, which is why this ranking refreshes weekly instead of staying fixed.`;
    },
    faq: (fact, p) => [
      {
        q: `What's the fastest border crossing ${p.in} today?`,
        a: fact
          ? `Based on the last 7 days of data, ${displayName(fact.bestSlug)} has the lowest average wait time. The full ranking above refreshes weekly.`
          : `The ranking refreshes weekly based on traffic data collected ${p.atCrossings}.`,
      },
      {
        q: 'How often are wait times updated?',
        a: `${BORDER_WAIT_CADENCE.en} This article recalculates its ranking once a week on the average of the last 7 days.`,
      },
      {
        q: 'How many minutes do you really lose picking the wrong crossing?',
        a: fact
          ? `In the current worst-vs-best comparison, the gap is about ${fmtMinutes(fact.deltaMinutesPerCrossing)} per crossing — over two crossings a day for roughly 230 working days, that's about ${fact.hoursPerYear} hours a year.`
          : "It depends on the gap between your usual crossing and the fastest alternative in the same period — see the callout above when available.",
      },
    ],
  },
  de: {
    title: (p) => `Rangliste der Grenzübergänge ${p.in}: die schnellsten und langsamsten Wartezeiten`,
    excerpt: (p) =>
      `Jeder Grenzübergang ${p.in}, nach durchschnittlicher Wartezeit sortiert: welcher ist am schnellsten, welcher am langsamsten — und wie viele Minuten Lebenszeit man gewinnt (oder verliert), wenn man den einen statt den anderen wählt.`,
    imageAlt: (p) => `Stau an einem Grenzübergang ${p.inCanton}`,
    h1: (p) => `Die Grenzübergänge ${p.in}, vom schnellsten zum langsamsten`,
    weekOf: (rangeLabel) => `📅 Woche vom **${rangeLabel}**. ${BORDER_WAIT_CADENCE.de}`,
    intro: (p) =>
      `Wer gewinnt diese Woche, wer verliert? Die Rangliste vergleicht die durchschnittliche Gesamtzeit (Anfahrt + Wartezeit am Übergang) ${p.everyCrossing} — so weisst du im Voraus, wo du Zeit verlierst und wo du sie sparen kannst.`,
    noData:
      'Es liegen noch nicht genug Daten für eine verlässliche Rangliste vor. Schau in ein paar Tagen wieder vorbei — die Erhebung läuft kontinuierlich, die Seite aktualisiert sich automatisch.',
    bestH: 'Die 5 schnellsten Übergänge',
    worstH: 'Die 5 langsamsten Übergänge',
    funFactCallout: (fact) =>
      `📊 **Die Rechnung zur verlorenen Lebenszeit.** Wer täglich ${crossingLink('de', fact.worstSlug)} statt ${crossingLink('de', fact.bestSlug)} nimmt, verliert im Schnitt **${fmtMinutes(fact.deltaMinutesPerCrossing)} zusätzlich pro Grenzübertritt**. Aufs Jahr hochgerechnet (2 Übertritte/Tag, ~230 Arbeitstage) sind das **${fact.minutesPerYear.toLocaleString('de-CH')} Minuten** — **${fact.hoursPerYear} Stunden**, fast ${fact.workingDaysLostPerYear} ganze zusätzliche Tage im Stau.`,
    moverImproved: (slug, deltaLabel) =>
      `🟢 **Grösste Verbesserung:** ${crossingLink('de', slug)} hat gegenüber letzter Woche **${deltaLabel}** gewonnen — wer den Übergang sonst meidet, kann ihn wieder versuchen.`,
    moverWorsened: (slug, deltaLabel) =>
      `🔴 **Grösste Verschlechterung:** ${crossingLink('de', slug)} hat gegenüber letzter Woche **${deltaLabel}** verloren — wer ihn regelmässig nutzt, sollte eine Alternative im Blick behalten.`,
    tip: '💡 Prüfe vor der Abfahrt die letzte gemessene Wartezeit an deinem gewohnten Übergang und den Zeitpunkt der Messung: Ist die Schlange lang, vergleiche einen Übergang in der Nähe oder verschiebe die Abfahrt.',
    tableH: 'Vollständige Rangliste',
    tableIntro:
      'Durchschnittliche Gesamtzeit (Anfahrt + Wartezeit am Übergang) der letzten 7 Tage. Die Spalte "Δ" zeigt die Veränderung in Minuten gegenüber der Vorwoche; der Pfeil zeigt die Richtung.',
    colRank: '#',
    colCrossing: 'Übergang',
    colRegion: 'Zone',
    colWait: 'Ø Wartezeit',
    colDelta: 'Δ 7T',
    colTrend: 'Trend',
    howH: 'So liest du diese Daten',
    how: `Die Werte stammen aus Verkehrsmessungen auf den Strassen, die zu den Übergängen führen. ${BORDER_WAIT_CADENCE.de} Die Rangliste nutzt einen **gewichteten Durchschnitt** über die letzten 7 Tage — Stunden mit mehr Messungen zählen stärker, damit ein einzelner Ausreisser das Bild nicht verzerrt. Aus demselben Grund werden Übergänge mit zu wenigen Messungen ausgeschlossen. Die Spalte "Δ 7T" vergleicht den Durchschnitt dieser Woche mit dem der Vorwoche (gleiches 7-Tage-Fenster, zurückversetzt): ein positiver Wert (▲) bedeutet, der Übergang wurde langsamer, ein negativer (▼), er wurde besser. Live-Verkehr für einen einzelnen Übergang siehe [Übersicht Grenzwartezeiten](${buildRootHubPath('de')}).`,
    adviceH: 'Was du mit diesen Daten machen kannst',
    adviceIntro:
      'Eine wöchentliche Rangliste bringt nur etwas, wenn du sie *vor* der Abfahrt nutzt, nicht danach. Drei praktische Anwendungen: Bei flexiblem Zeitplan den schnellsten Übergang deiner Zone wählen; ist dein gewohnter Übergang diese Woche deutlich schlechter geworden (siehe oben), ein paar Tage eine Alternative in derselben Zone testen; und wenn du deine Abfahrtszeit wählen kannst: Ein Wochendurchschnitt unterscheidet nicht zwischen den Stunden — sieh dir die Wartezeiten nach Uhrzeit auf der Seite deines Übergangs an.',
    regionH: 'Der Vergleich nach Zone',
    regionIntro: (label, fastLink, fastMin, slowLink, slowMin) =>
      `**${label}**: ${fastLink} ist am schnellsten (${fastMin}), ${slowLink} am langsamsten (${slowMin}).`,
    weeklyRecap: (improved, worsened) => {
      if (improved === 0 && worsened === 0) return 'Diese Woche blieb die Lage an allen erfassten Übergängen weitgehend stabil.';
      return `Diese Woche haben sich ${improved} ${improved === 1 ? 'Übergang' : 'Übergänge'} verbessert und ${worsened} ${worsened === 1 ? 'Übergang' : 'Übergänge'} gegenüber der Vorwoche deutlich verschlechtert — der Grenzverkehr ändert sich öfter, als man denkt, deshalb wird diese Rangliste wöchentlich statt starr aktualisiert.`;
    },
    faq: (fact, p) => [
      {
        q: `Welcher Grenzübergang ${p.in} ist heute am schnellsten?`,
        a: fact
          ? `Basierend auf den letzten 7 Tagen hat ${displayName(fact.bestSlug)} die niedrigste durchschnittliche Wartezeit. Die vollständige Rangliste oben wird wöchentlich aktualisiert.`
          : `Die Rangliste wird wöchentlich anhand der ${p.atCrossings} erhobenen Verkehrsdaten aktualisiert.`,
      },
      {
        q: 'Wie oft werden die Wartezeiten aktualisiert?',
        a: `${BORDER_WAIT_CADENCE.de} Die Rangliste dieses Artikels wird einmal pro Woche aus dem Durchschnitt der letzten 7 Tage neu berechnet.`,
      },
      {
        q: 'Wie viele Minuten verliert man wirklich beim falschen Übergang?',
        a: fact
          ? `Im aktuellen Vergleich zwischen dem langsamsten und dem schnellsten Übergang beträgt der Unterschied rund ${fmtMinutes(fact.deltaMinutesPerCrossing)} pro Übertritt — bei zwei Übertritten täglich über rund 230 Arbeitstage sind das etwa ${fact.hoursPerYear} Stunden im Jahr.`
          : 'Das hängt vom Unterschied zwischen deinem üblichen Übergang und der schnellsten Alternative im selben Zeitraum ab — siehe den Kasten oben, sobald verfügbar.',
      },
    ],
  },
  fr: {
    title: (p) => `Classement ${p.titleOf} : les plus rapides et les plus lentes`,
    excerpt: (p) =>
      `Chaque douane ${p.of}, classée selon son temps d'attente moyen : laquelle est la plus rapide, laquelle est la plus lente, et combien de minutes de vie on gagne (ou on perd) en choisissant l'une plutôt que l'autre.`,
    imageAlt: (p) => `File de voitures à une douane ${p.ofCanton}`,
    h1: (p) => `Les douanes ${p.of}, de la plus rapide à la plus lente`,
    weekOf: (rangeLabel) => `📅 Semaine du **${rangeLabel}**. ${BORDER_WAIT_CADENCE.fr}`,
    intro: (p) =>
      `Voici qui gagne et qui perd cette semaine. Le classement compare le temps total moyen (approche + attente au poste) de ${p.eachCrossing}, pour savoir à l'avance où vous risquez de perdre du temps — et où vous pouvez en gagner.`,
    noData:
      "Pas encore assez de données collectées pour un classement fiable. Revenez dans quelques jours : la collecte est continue et cette page se met à jour automatiquement.",
    bestH: 'Les 5 douanes les plus rapides',
    worstH: 'Les 5 douanes les plus lentes',
    funFactCallout: (fact) =>
      `📊 **Le calcul de la vie perdue (ou gagnée).** Qui traverse chaque jour à ${crossingLink('fr', fact.worstSlug)} plutôt qu'à ${crossingLink('fr', fact.bestSlug)} perd en moyenne **${fmtMinutes(fact.deltaMinutesPerCrossing)} de plus à chaque passage**. Sur une année (2 passages/jour, ~230 jours ouvrés), cela fait **${fact.minutesPerYear.toLocaleString('fr-CH')} minutes** — **${fact.hoursPerYear} heures**, soit presque ${fact.workingDaysLostPerYear} journées entières passées en plus dans les bouchons.`,
    moverImproved: (slug, deltaLabel) =>
      `🟢 **Meilleure progression :** ${crossingLink('fr', slug)} a gagné **${deltaLabel}** par rapport à la semaine dernière — si vous l'évitez d'habitude, ça vaut peut-être le coup de réessayer.`,
    moverWorsened: (slug, deltaLabel) =>
      `🔴 **Plus forte dégradation :** ${crossingLink('fr', slug)} a perdu **${deltaLabel}** par rapport à la semaine dernière — si c'est votre douane habituelle, gardez une alternative en tête.`,
    tip: "💡 Avant de partir, vérifiez la dernière attente mesurée à votre douane habituelle et l’heure de la mesure : si la file est longue, comparez une douane voisine ou décalez votre départ.",
    tableH: 'Classement complet',
    tableIntro:
      'Temps total moyen (approche + attente au poste) sur les 7 derniers jours. La colonne « Δ » indique la variation en minutes par rapport à la semaine précédente ; la flèche en montre le sens.',
    colRank: '#',
    colCrossing: 'Douane',
    colRegion: 'Zone',
    colWait: 'Attente moy.',
    colDelta: 'Δ 7j',
    colTrend: 'Tendance',
    howH: 'Comment lire ces données',
    how: `Les temps proviennent de mesures du trafic sur les routes qui mènent aux douanes. ${BORDER_WAIT_CADENCE.fr} Le classement utilise une **moyenne pondérée** sur 7 jours — les heures avec le plus de mesures comptent davantage, pour qu'un pic isolé ne fausse pas le résultat. Les douanes avec trop peu de mesures sont exclues pour la même raison. La colonne « Δ 7j » compare la moyenne de cette semaine à celle de la semaine précédente (même fenêtre de 7 jours, décalée en arrière) : une valeur positive (▲) signifie que la douane est devenue plus lente, une valeur négative (▼) qu'elle s'est améliorée. Pour le trafic en direct d'une douane en particulier, voir le [hub trafic douanes](${buildRootHubPath('fr')}).`,
    adviceH: 'Que faire concrètement de ces données',
    adviceIntro:
      "Un classement hebdomadaire n'est utile que si vous vous en servez *avant* de partir, pas après. Trois façons concrètes de l'utiliser : choisissez la douane la plus rapide de votre zone quand votre horaire est flexible ; si votre douane habituelle s'est nettement dégradée cette semaine (voir ci-dessus), testez une alternative dans la même zone pendant quelques jours ; et si vous pouvez choisir votre heure de départ, rappelez-vous qu'une moyenne hebdomadaire ne distingue pas une heure d'une autre — regardez les attentes par heure sur la page de votre douane.",
    regionH: 'La comparaison zone par zone',
    regionIntro: (label, fastLink, fastMin, slowLink, slowMin) =>
      `**${label}** : ${fastLink} est la plus rapide (${fastMin}), ${slowLink} la plus lente (${slowMin}).`,
    weeklyRecap: (improved, worsened) => {
      if (improved === 0 && worsened === 0) return "Cette semaine, la situation est restée globalement stable sur toutes les douanes surveillées.";
      return `Cette semaine, ${improved} ${improved === 1 ? 'douane s\'est améliorée' : 'douanes se sont améliorées'} et ${worsened} ${worsened === 1 ? 's\'est nettement dégradée' : 'se sont nettement dégradées'} par rapport à la semaine précédente — le trafic frontalier change plus souvent qu'on ne le pense, c'est pourquoi ce classement est actualisé chaque semaine plutôt que figé.`;
    },
    faq: (fact, p) => [
      {
        q: `Quelle est la douane la plus rapide ${p.of} aujourd'hui ?`,
        a: fact
          ? `Sur la base des 7 derniers jours, ${displayName(fact.bestSlug)} affiche le temps d'attente moyen le plus bas. Le classement complet ci-dessus est mis à jour chaque semaine.`
          : `Le classement est mis à jour chaque semaine à partir des données de trafic collectées ${p.atCrossings}.`,
      },
      {
        q: "À quelle fréquence les temps d'attente sont-ils mis à jour ?",
        a: `${BORDER_WAIT_CADENCE.fr} Cet article recalcule son classement une fois par semaine sur la moyenne des 7 derniers jours.`,
      },
      {
        q: "Combien de minutes perd-on vraiment en choisissant la mauvaise douane ?",
        a: fact
          ? `Dans la comparaison actuelle pire/meilleure douane, l'écart est d'environ ${fmtMinutes(fact.deltaMinutesPerCrossing)} par passage — sur deux passages par jour pendant environ 230 jours ouvrés, cela représente environ ${fact.hoursPerYear} heures par an.`
          : "Cela dépend de l'écart entre votre douane habituelle et l'alternative la plus rapide sur la même période — voir l'encadré ci-dessus lorsqu'il est disponible.",
      },
    ],
  },
};

/**
 * Copy of the page while the ranking is SUSPENDED: the latest week has too few
 * verified readings, so the last published edition stays on the page as what
 * it is, a past week. Nothing here may say "today" or "this week" about those
 * numbers, and the yearly projection and the week-on-week advice are left out.
 */
const SUSPENDED = {
  it: {
    notice: (p) =>
      `⏸️ **Classifica sospesa: poche letture verificate.** In questo momento non ci sono abbastanza misure verificate ${p.atCrossings} per dire qual è la più veloce e quale la più lenta. Ne servono almeno ${MIN_SAMPLES_FOR_RANKING} a settimana per ogni valico: appena ci sono, la classifica riparte. Per l’attesa di adesso apri la [pagina traffico dogane](${buildRootHubPath('it')}) e guarda l’ultima misura del tuo valico.`,
    archive: (range) =>
      `📅 Qui sotto resta l’ultima classifica pubblicata, quella della settimana **${range}**. Racconta quei sette giorni, non la situazione di oggi.`,
    unverified:
      'È stata calcolata prima che cominciassimo a verificare ogni lettura: prendila come un’indicazione.',
    recap: (slow, slowMin, fast, fastMin) =>
      `In quella settimana la dogana più lenta è stata in media ${slow} (${slowMin}), la più rapida ${fast} (${fastMin}).`,
    bestH: 'Le 5 dogane più veloci in quella settimana',
    worstH: 'Le 5 dogane più lente in quella settimana',
    tableH: 'La classifica completa di quella settimana',
    tableIntro: (range) =>
      `Tempo medio totale (avvicinamento + attesa al varco) della settimana ${range}. La colonna "Δ" mostra la variazione in minuti rispetto alla settimana prima; la freccia ne indica la direzione.`,
    how: `I tempi arrivano dalle misure del traffico sulle strade che portano ai valichi. ${BORDER_WAIT_CADENCE.it} La classifica usa una **media pesata** sui sette giorni della settimana: le ore con più rilevazioni contano di più, così un singolo picco isolato non falsa il quadro. Un valico entra in classifica solo con almeno ${MIN_SAMPLES_FOR_RANKING} letture verificate; quando non bastano, la classifica si ferma, come adesso. La colonna "Δ 7gg" confronta la media di quella settimana con quella della settimana prima: un valore positivo (▲) significa che il valico era diventato più lento, uno negativo (▼) che era migliorato.`,
    adviceH: 'Che cosa fare intanto',
    advice:
      'Una classifica di una settimana passata non dice quale valico conviene oggi. Prima di partire guarda l’ultima attesa misurata al tuo valico e l’ora della misura; se la coda è lunga, confronta un valico vicino; e se puoi scegliere l’orario, guarda le attese per ora sulla pagina del tuo valico.',
    regionH: 'Zona per zona, in quella settimana',
    region: (label, fast, fastMin, slow, slowMin) =>
      `**${label}**: ${fast} è stata la più rapida (${fastMin}), ${slow} la più lenta (${slowMin}).`,
    faqAnswers: (range, fast, delta) => [
      `Adesso non si può dire: la classifica è sospesa perché le letture verificate sono troppo poche. Nell’ultima classifica pubblicata, quella della settimana ${range}, la più rapida era ${fast}. Per l’attesa di adesso guarda l’ultima misura sulla pagina del tuo valico.`,
      `${BORDER_WAIT_CADENCE.it} La classifica di questo articolo si ricalcola una volta a settimana, solo con i valichi che hanno almeno ${MIN_SAMPLES_FOR_RANKING} letture verificate. Adesso è sospesa.`,
      `Nell’ultima classifica pubblicata (settimana ${range}) la differenza tra la dogana più lenta e la più rapida era di circa ${delta} a passaggio. È la media di una sola settimana: nel corso dell’anno può cambiare molto.`,
    ],
  },
  en: {
    notice: (p) =>
      `⏸️ **Ranking suspended: too few verified readings.** Right now there are not enough verified measurements ${p.atCrossings} to say which one is fastest and which is slowest. Each crossing needs at least ${MIN_SAMPLES_FOR_RANKING} a week: as soon as they are in, the ranking resumes. For the wait right now, open the [border-wait hub](${buildRootHubPath('en')}) and check the latest measurement at your crossing.`,
    archive: (range) =>
      `📅 Below is the last published ranking, for the week of **${range}**. It describes those seven days, not today’s situation.`,
    unverified: 'It was calculated before we started verifying every reading: take it as an indication only.',
    recap: (slow, slowMin, fast, fastMin) =>
      `That week the slowest crossing on average was ${slow} (${slowMin}) and the fastest was ${fast} (${fastMin}).`,
    bestH: 'The 5 fastest crossings that week',
    worstH: 'The 5 slowest crossings that week',
    tableH: 'The full ranking for that week',
    tableIntro: (range) =>
      `Average total time (approach + checkpoint queue) in the week of ${range}. The "Δ" column shows the change in minutes versus the week before; the arrow shows its direction.`,
    how: `Wait times come from traffic measurements on the roads leading to each crossing. ${BORDER_WAIT_CADENCE.en} The ranking uses a **weighted average** over the seven days of the week: hours with more readings count more, so a single isolated spike doesn't skew the picture. A crossing is ranked only with at least ${MIN_SAMPLES_FOR_RANKING} verified readings; when there are not enough, the ranking stops, as it has now. The "Δ 7d" column compares that week's average with the week before: a positive value (▲) means the crossing had become slower, a negative one (▼) means it had improved.`,
    adviceH: 'What to do in the meantime',
    advice:
      'A ranking of a past week does not tell you which crossing is best today. Before you leave, check the latest wait measured at your crossing and when it was taken; if the queue is long, compare a nearby crossing; and if you can choose your departure time, look at the waits by hour on the page of your crossing.',
    regionH: 'Area by area, that week',
    region: (label, fast, fastMin, slow, slowMin) =>
      `**${label}**: ${fast} was the fastest (${fastMin}), ${slow} the slowest (${slowMin}).`,
    faqAnswers: (range, fast, delta) => [
      `We can't say right now: the ranking is suspended because there are too few verified readings. In the last published ranking, for the week of ${range}, the fastest was ${fast}. For the wait right now, check the latest measurement on the page of your crossing.`,
      `${BORDER_WAIT_CADENCE.en} This article recalculates its ranking once a week, using only the crossings with at least ${MIN_SAMPLES_FOR_RANKING} verified readings. It is suspended at the moment.`,
      `In the last published ranking (week of ${range}) the gap between the slowest and the fastest crossing was about ${delta} per trip. That is the average of a single week: it can change a lot over a year.`,
    ],
  },
  de: {
    notice: (p) =>
      `⏸️ **Rangliste ausgesetzt: zu wenige geprüfte Messungen.** Im Moment gibt es ${p.atCrossings} nicht genug geprüfte Messungen, um zu sagen, welcher am schnellsten und welcher am langsamsten ist. Pro Übergang und Woche braucht es mindestens ${MIN_SAMPLES_FOR_RANKING}: Sobald sie vorliegen, geht die Rangliste weiter. Für die Wartezeit von jetzt öffne die [Übersicht Grenzwartezeiten](${buildRootHubPath('de')}) und sieh dir die letzte Messung an deinem Übergang an.`,
    archive: (range) =>
      `📅 Unten steht die letzte veröffentlichte Rangliste, jene der Woche vom **${range}**. Sie beschreibt diese sieben Tage, nicht die Lage von heute.`,
    unverified:
      'Sie wurde berechnet, bevor wir jede einzelne Messung geprüft haben: Nimm sie nur als Anhaltspunkt.',
    recap: (slow, slowMin, fast, fastMin) =>
      `In jener Woche war ${slow} im Durchschnitt am langsamsten (${slowMin}), ${fast} am schnellsten (${fastMin}).`,
    bestH: 'Die 5 schnellsten Übergänge in jener Woche',
    worstH: 'Die 5 langsamsten Übergänge in jener Woche',
    tableH: 'Die vollständige Rangliste jener Woche',
    tableIntro: (range) =>
      `Durchschnittliche Gesamtzeit (Anfahrt + Wartezeit am Übergang) in der Woche vom ${range}. Die Spalte "Δ" zeigt die Veränderung in Minuten gegenüber der Woche davor; der Pfeil zeigt die Richtung.`,
    how: `Die Werte stammen aus Verkehrsmessungen auf den Strassen, die zu den Übergängen führen. ${BORDER_WAIT_CADENCE.de} Die Rangliste nutzt einen **gewichteten Durchschnitt** über die sieben Tage der Woche: Stunden mit mehr Messungen zählen stärker, damit ein einzelner Ausreisser das Bild nicht verzerrt. Ein Übergang kommt nur mit mindestens ${MIN_SAMPLES_FOR_RANKING} geprüften Messungen in die Rangliste; reichen sie nicht, wird sie ausgesetzt, so wie jetzt. Die Spalte "Δ 7T" vergleicht den Durchschnitt jener Woche mit der Woche davor: Ein positiver Wert (▲) bedeutet, der Übergang war langsamer geworden, ein negativer (▼), er war schneller geworden.`,
    adviceH: 'Was du in der Zwischenzeit tun kannst',
    advice:
      'Eine Rangliste aus einer vergangenen Woche sagt nicht, welcher Übergang heute besser ist. Prüfe vor der Abfahrt die letzte gemessene Wartezeit an deinem Übergang und den Zeitpunkt der Messung; ist die Schlange lang, vergleiche einen Übergang in der Nähe; und wenn du die Abfahrtszeit wählen kannst, sieh dir die Wartezeiten nach Uhrzeit auf der Seite deines Übergangs an.',
    regionH: 'Zone für Zone, in jener Woche',
    region: (label, fast, fastMin, slow, slowMin) =>
      `**${label}**: ${fast} war am schnellsten (${fastMin}), ${slow} am langsamsten (${slowMin}).`,
    faqAnswers: (range, fast, delta) => [
      `Das lässt sich im Moment nicht sagen: Die Rangliste ist ausgesetzt, weil es zu wenige geprüfte Messungen gibt. In der letzten veröffentlichten Rangliste, jener der Woche vom ${range}, war ${fast} am schnellsten. Für die Wartezeit von jetzt sieh dir die letzte Messung auf der Seite deines Übergangs an.`,
      `${BORDER_WAIT_CADENCE.de} Die Rangliste dieses Artikels wird einmal pro Woche neu berechnet, nur mit Übergängen, für die mindestens ${MIN_SAMPLES_FOR_RANKING} geprüfte Messungen vorliegen. Im Moment ist sie ausgesetzt.`,
      `In der letzten veröffentlichten Rangliste (Woche vom ${range}) betrug der Unterschied zwischen dem langsamsten und dem schnellsten Übergang rund ${delta} pro Übertritt. Das ist der Durchschnitt einer einzigen Woche: Übers Jahr kann er sich stark ändern.`,
    ],
  },
  fr: {
    notice: (p) =>
      `⏸️ **Classement suspendu : trop peu de mesures vérifiées.** En ce moment, il n'y a pas assez de mesures vérifiées ${p.atCrossings} pour dire laquelle est la plus rapide et laquelle est la plus lente. Il en faut au moins ${MIN_SAMPLES_FOR_RANKING} par semaine et par douane : dès qu'elles sont là, le classement reprend. Pour l'attente en ce moment, ouvrez le [hub trafic douanes](${buildRootHubPath('fr')}) et regardez la dernière mesure de votre douane.`,
    archive: (range) =>
      `📅 Ci-dessous, vous trouvez le dernier classement publié, celui de la semaine du **${range}**. Il décrit ces sept jours-là, pas la situation d'aujourd'hui.`,
    unverified:
      "Il a été calculé avant que nous commencions à vérifier chaque mesure : prenez-le comme une simple indication.",
    recap: (slow, slowMin, fast, fastMin) =>
      `Cette semaine-là, la douane la plus lente en moyenne a été ${slow} (${slowMin}), la plus rapide ${fast} (${fastMin}).`,
    bestH: 'Les 5 douanes les plus rapides cette semaine-là',
    worstH: 'Les 5 douanes les plus lentes cette semaine-là',
    tableH: 'Le classement complet de cette semaine-là',
    tableIntro: (range) =>
      `Temps total moyen (approche + attente au poste) de la semaine du ${range}. La colonne « Δ » indique la variation en minutes par rapport à la semaine d'avant ; la flèche en montre le sens.`,
    how: `Les temps proviennent de mesures du trafic sur les routes qui mènent aux douanes. ${BORDER_WAIT_CADENCE.fr} Le classement utilise une **moyenne pondérée** sur les sept jours de la semaine : les heures avec le plus de mesures comptent davantage, pour qu'un pic isolé ne fausse pas le résultat. Une douane n'est classée qu'avec au moins ${MIN_SAMPLES_FOR_RANKING} mesures vérifiées ; quand il n'y en a pas assez, le classement s'arrête, comme en ce moment. La colonne « Δ 7j » compare la moyenne de cette semaine-là à celle de la semaine d'avant : une valeur positive (▲) signifie que la douane était devenue plus lente, une valeur négative (▼) qu'elle s'était améliorée.`,
    adviceH: 'Que faire en attendant',
    advice:
      "Un classement d'une semaine passée ne dit pas quelle douane choisir aujourd'hui. Avant de partir, regardez la dernière attente mesurée à votre douane et l'heure de la mesure ; si la file est longue, comparez une douane voisine ; et si vous pouvez choisir votre heure de départ, regardez les attentes par heure sur la page de votre douane.",
    regionH: 'Zone par zone, cette semaine-là',
    region: (label, fast, fastMin, slow, slowMin) =>
      `**${label}** : ${fast} a été la plus rapide (${fastMin}), ${slow} la plus lente (${slowMin}).`,
    faqAnswers: (range, fast, delta) => [
      `Impossible de le dire en ce moment : le classement est suspendu, car il y a trop peu de mesures vérifiées. Dans le dernier classement publié, celui de la semaine du ${range}, la plus rapide était ${fast}. Pour l'attente en ce moment, regardez la dernière mesure sur la page de votre douane.`,
      `${BORDER_WAIT_CADENCE.fr} Cet article recalcule son classement une fois par semaine, uniquement avec les douanes qui ont au moins ${MIN_SAMPLES_FOR_RANKING} mesures vérifiées. Il est suspendu en ce moment.`,
      `Dans le dernier classement publié (semaine du ${range}), l'écart entre la douane la plus lente et la plus rapide était d'environ ${delta} par passage. C'est la moyenne d'une seule semaine : sur l'année, il peut beaucoup changer.`,
    ],
  },
};

/**
 * Body and FAQ of a suspended ranking, built from the last published edition.
 * The questions stay the ones of the live page (`T.faq`), so the page keeps its
 * structure; only the answers stop presenting an old week as the current one.
 */
function buildSuspendedSections({ locale, profile, canton, rangeLabel, verified, known, best, worst, tableRows, regions, trend }) {
  const t = T[locale];
  const s = SUSPENDED[locale];
  const fastest = known[0];
  const slowest = known[known.length - 1];
  // Una zona con lo stesso valore arrotondato non ha una più rapida e una più lenta.
  const told = regions.filter((r) => fmtMinutes(r.fastest.avgMinutes) !== fmtMinutes(r.slowest.avgMinutes));
  const regionLines = told.map((r) =>
    `- ${s.region(
      zoneLabel(canton, locale, r.region),
      crossingLink(locale, r.fastest.slug),
      fmtMinutes(r.fastest.avgMinutes),
      crossingLink(locale, r.slowest.slug),
      fmtMinutes(r.slowest.avgMinutes),
    )}`,
  );
  const answers = s.faqAnswers(
    rangeLabel,
    displayName(fastest.slug),
    fmtMinutes(slowest.avgMinutes - fastest.avgMinutes),
  );
  return {
    body1: [
      `## ${t.h1(profile)}`,
      s.notice(profile),
      verified ? s.archive(rangeLabel) : `${s.archive(rangeLabel)} ${s.unverified}`,
      s.recap(
        crossingLink(locale, slowest.slug),
        fmtMinutes(slowest.avgMinutes),
        crossingLink(locale, fastest.slug),
        fmtMinutes(fastest.avgMinutes),
      ),
    ].join('\n\n'),
    body2: [
      `## ${s.bestH}`,
      renderTable(locale, best, trend, t, canton),
      `## ${s.worstH}`,
      renderTable(locale, worst, trend, t, canton),
      `## ${s.tableH}`,
      s.tableIntro(rangeLabel),
      renderTable(locale, tableRows, trend, t, canton),
    ].join('\n\n'),
    body3: `## ${t.howH}\n\n${s.how}`,
    body4: [
      `## ${s.adviceH}`,
      s.advice,
      ...(regionLines.length ? [`### ${s.regionH}`, regionLines.join('\n')] : []),
    ].join('\n\n'),
    faq: t.faq(null, profile).map(({ q }, index) => ({ q, a: answers[index] })),
  };
}

/** Render a markdown ranking table for a slice of the sorted ranking array. */
function renderTable(locale, rows, trend, t, canton = 'TI') {
  const header = `| ${t.colRank} | ${t.colCrossing} | ${t.colRegion} | ${t.colWait} | ${t.colDelta} | ${t.colTrend} |`;
  const sep = '|---|---|---|---|---|---|';
  const body = rows
    .map((r) => {
      const tr = trend[r.slug];
      const arrow = tr ? trendArrow(tr.direction) : '–';
      const delta = tr && typeof tr.deltaMinutes === 'number' ? fmtSignedMinutesDelta(tr.deltaMinutes) : '–';
      return `| ${r.rank} | ${crossingLink(locale, r.slug)} | ${regionLabel(locale, r.slug, canton)} | ${fmtMinutes(r.avgMinutes)} | ${delta} | ${arrow} |`;
    })
    .join('\n');
  return [header, sep, body].join('\n');
}

/**
 * Build the full 4-locale article payload for the border-wait ranking digest
 * of ONE canton (default Ticino, the original article).
 * `suspended: true` renders the same edition as a past week (see SUSPENDED); it
 * needs the edition's own `weekStart`/`weekEnd` and at least two crossings.
 * `verified: false` adds that the edition predates the verified readings.
 * @param {{ ranking: Array<{slug:string, avgMinutes:number, totalSamples:number, rank:number}>, trend: Record<string, {direction:string, deltaMinutes:number}>, funFacts: object|null, weekStart?: string, weekEnd?: string, movers?: {improved: Array, worsened: Array}, todayIso: string, canton?: string, suspended?: boolean, verified?: boolean }} params
 */
export function buildBorderWaitRankingArticle({ ranking, trend, funFacts, weekStart, weekEnd, movers, todayIso, canton = 'TI', suspended = false, verified = true }) {
  const profile = BORDER_RANKING_CANTONS[canton];
  if (!profile) throw new Error(`no border-wait ranking for canton ${canton}`);
  const identity = rankingArticleIdentity(canton);
  // BORDER_WAIT_CROSSINGS covers every corridor (#4889/#4952). For Ticino the
  // builder itself excludes the non-Ticino slugs, as it always has. For any
  // other canton the CALLER passes a ranking already restricted to that
  // canton (the `canton` field of each crossing in the published ranking
  // window): regions do not map 1:1 to cantons (a Schaffhausen-corridor
  // crossing can sit in Thurgau), so the builder cannot re-derive it.
  const known = ranking.filter(
    (r) => BORDER_WAIT_CROSSINGS.includes(r.slug) && (canton !== 'TI' || isTicinoCrossing(r.slug)),
  );
  const best = known.slice(0, MAX_TOP);
  const worst = known.slice(-MAX_TOP).reverse();
  const tableRows = known.slice(0, MAX_TABLE_ROWS);
  const regions = regionBreakdown(known, canton);
  if (suspended && (known.length < 2 || !weekStart || !weekEnd)) {
    throw new Error(`a suspended ${canton} ranking needs the last published edition with its week`);
  }

  const content = {};
  const imageAlt = {};
  for (const locale of LOCALES) {
    const t = T[locale];
    const p = profile[locale];
    const hasData = known.length >= 2;
    const rangeLabel = weekStart && weekEnd ? humanDateRange(weekStart, weekEnd, locale) : humanDate(todayIso, locale);

    if (suspended) {
      content[locale] = {
        title: t.title(p),
        excerpt: t.excerpt(p),
        ...buildSuspendedSections({ locale, profile: p, canton, rangeLabel, verified, known, best, worst, tableRows, regions, trend }),
      };
      imageAlt[locale] = t.imageAlt(p);
      continue;
    }

    const moverLines = [];
    if (movers?.improved?.[0]) {
      moverLines.push(t.moverImproved(movers.improved[0].slug, fmtSignedMinutesDelta(movers.improved[0].deltaMinutes)));
    }
    if (movers?.worsened?.[0]) {
      moverLines.push(t.moverWorsened(movers.worsened[0].slug, fmtSignedMinutesDelta(movers.worsened[0].deltaMinutes)));
    }

    const body1 = hasData
      ? [
          `## ${t.h1(p)}`,
          '',
          t.weekOf(rangeLabel),
          '',
          t.intro(p),
          '',
          funFacts ? t.funFactCallout(funFacts) : '',
          '',
          ...moverLines,
          '',
          t.tip,
        ]
          .filter(Boolean)
          .join('\n')
      : `## ${t.h1(p)}\n\n${t.noData}`;

    const body2 = hasData
      ? [
          `## ${t.bestH}`,
          '',
          renderTable(locale, best, trend, t, canton),
          '',
          `## ${t.worstH}`,
          '',
          renderTable(locale, worst, trend, t, canton),
          '',
          `## ${t.tableH}`,
          '',
          t.tableIntro,
          '',
          renderTable(locale, tableRows, trend, t, canton),
        ].join('\n')
      : '';

    const body3 = `## ${t.howH}\n\n${t.how}`;

    const regionLines = regions.map((r) =>
      t.regionIntro(
        zoneLabel(canton, locale, r.region),
        crossingLink(locale, r.fastest.slug),
        fmtMinutes(r.fastest.avgMinutes),
        crossingLink(locale, r.slowest.slug),
        fmtMinutes(r.slowest.avgMinutes),
      ),
    );
    const improvedCount = movers?.improved?.length || 0;
    const worsenedCount = movers?.worsened?.length || 0;

    const body4 = hasData
      ? [
          `## ${t.adviceH}`,
          '',
          t.adviceIntro,
          '',
          t.weeklyRecap(improvedCount, worsenedCount),
          regionLines.length
            ? ['', `### ${t.regionH}`, '', ...regionLines.map((l) => `- ${l}`)].join('\n')
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

    content[locale] = {
      title: t.title(p),
      excerpt: t.excerpt(p),
      body1,
      body2,
      body3,
      body4,
      faq: t.faq(funFacts, p).map(({ q, a }) => ({ q, a })),
    };
    imageAlt[locale] = t.imageAlt(p);
  }

  return {
    id: identity.id,
    slugs: { ...identity.slugs },
    imageAlt,
    content,
    _rankedCount: known.length,
  };
}
