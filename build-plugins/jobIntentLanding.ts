import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { resolveJobCanton } from './shared/cantonSection';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import type { JobLandingLocale, LandingJobLink } from './jobEditorialLanding';

/**
 * Demand-qualified, non-taxonomic job intents.
 *
 * Keep this list deliberately small: these pages are emitted only when the
 * live inventory reaches the same five-job floor used by canton landings.
 * The first two intents are backed by the observed Ticino search clusters
 * "tedesco/german-speaking" and "senza esperienza/without experience".
 */
export const JOB_INTENT_KEYS = ['german-speaking', 'without-experience', 'weekend'] as const;
export type JobIntentKey = (typeof JOB_INTENT_KEYS)[number];
export const JOB_INTENT_MIN_INDEXABLE_JOBS = 5;

type JobLike = Record<string, any>;

type IntentCopy = {
  slug: string;
  title: string;
  heading: string;
  description: (count: number) => string;
  intro: string;
  countsLabel: string;
  feedLabel: string;
  latestLabel: string;
  relatedLabel: string;
  openAllLabel: string;
};

const INTENT_COPY: Record<JobIntentKey, Record<JobLandingLocale, IntentCopy>> = {
  'german-speaking': {
    it: {
      slug: 'lavoro-tedesco-ticino',
      title: 'Lavoro con tedesco in Ticino | Offerte aggiornate',
      heading: 'Lavoro in Ticino per chi parla tedesco',
      description: (count) => `Scopri ${count} offerte in Ticino che richiedono o valorizzano il tedesco, con annunci attivi e candidatura diretta.`,
      intro: 'Questa selezione raccoglie gli annunci in cui il tedesco è indicato come requisito o vantaggio concreto. Controlla sempre il livello richiesto nella descrizione e verifica la sede, perché la conoscenza del tedesco è particolarmente utile nei ruoli a contatto con clienti, turismo, sanità e aziende attive in tutta la Svizzera.',
      countsLabel: 'annunci con tedesco',
      feedLabel: 'Offerte che valorizzano il tedesco',
      latestLabel: 'Nuovi annunci degli ultimi 3 giorni',
      relatedLabel: 'Altri percorsi di ricerca',
      openAllLabel: 'Vedi tutte le offerte in Ticino',
    },
    en: {
      slug: 'german-speaking-jobs-ticino',
      title: 'German-speaking jobs in Ticino | Updated listings',
      heading: 'German-speaking jobs in Ticino',
      description: (count) => `Browse ${count} active Ticino jobs that require or value German, with direct links to the employer application.`,
      intro: 'This selection groups listings where German is stated as a requirement or a concrete advantage. Check the requested level in each description and confirm the work location: German is especially useful in customer-facing, tourism, healthcare and Switzerland-wide roles.',
      countsLabel: 'jobs mentioning German',
      feedLabel: 'Jobs that value German',
      latestLabel: 'New listings from the last 3 days',
      relatedLabel: 'Other search paths',
      openAllLabel: 'See all jobs in Ticino',
    },
    de: {
      slug: 'deutschsprachige-jobs-tessin',
      title: 'Deutschsprachige Jobs im Tessin | Aktuelle Stellen',
      heading: 'Deutschsprachige Jobs im Tessin',
      description: (count) => `Entdecken Sie ${count} aktive Stellen im Tessin, in denen Deutsch verlangt oder ausdrücklich geschätzt wird.`,
      intro: 'Diese Auswahl bündelt Stellenanzeigen, in denen Deutsch als Voraussetzung oder konkreter Vorteil genannt wird. Prüfen Sie das geforderte Niveau in jeder Anzeige und den Arbeitsort: Deutsch ist besonders bei Kundenkontakt, Tourismus, Gesundheit und schweizweit tätigen Unternehmen hilfreich.',
      countsLabel: 'Stellen mit Deutsch',
      feedLabel: 'Stellen, die Deutsch voraussetzen oder schätzen',
      latestLabel: 'Neue Anzeigen der letzten 3 Tage',
      relatedLabel: 'Weitere Suchwege',
      openAllLabel: 'Alle Jobs im Tessin ansehen',
    },
    fr: {
      slug: 'emplois-germanophones-tessin',
      title: 'Emplois avec allemand au Tessin | Offres à jour',
      heading: 'Emplois germanophones au Tessin',
      description: (count) => `Consultez ${count} offres actives au Tessin qui demandent ou valorisent l’allemand, avec candidature directe.`,
      intro: 'Cette sélection rassemble les annonces où l’allemand est indiqué comme exigence ou avantage concret. Vérifiez le niveau demandé dans chaque descriptif et le lieu de travail : l’allemand est particulièrement utile dans la relation client, le tourisme, la santé et les entreprises présentes dans toute la Suisse.',
      countsLabel: 'offres avec allemand',
      feedLabel: 'Offres qui valorisent l’allemand',
      latestLabel: 'Nouvelles offres des 3 derniers jours',
      relatedLabel: 'Autres parcours de recherche',
      openAllLabel: 'Voir toutes les offres au Tessin',
    },
  },
  'without-experience': {
    it: {
      slug: 'lavoro-senza-esperienza-ticino',
      title: 'Lavoro senza esperienza in Ticino | Offerte aggiornate',
      heading: 'Lavoro in Ticino senza esperienza',
      description: (count) => `Trova ${count} offerte in Ticino per profili junior, prima esperienza o ingresso nel settore, aggiornate e candidabili online.`,
      intro: 'Questa pagina raccoglie gli annunci che parlano di prima esperienza, profili junior, formazione interna o ingresso nel ruolo. Leggi con attenzione i requisiti: “junior” non significa sempre “senza esperienza” e alcune posizioni richiedono comunque un diploma, una lingua o una disponibilità specifica.',
      countsLabel: 'annunci per profili junior',
      feedLabel: 'Offerte per chi entra nel settore',
      latestLabel: 'Nuovi annunci degli ultimi 3 giorni',
      relatedLabel: 'Altri percorsi di ricerca',
      openAllLabel: 'Vedi tutte le offerte in Ticino',
    },
    en: {
      slug: 'jobs-without-experience-ticino',
      title: 'Jobs without experience in Ticino | Updated listings',
      heading: 'Jobs in Ticino without experience',
      description: (count) => `Find ${count} Ticino jobs for junior profiles, first experience or career entry, with direct online applications.`,
      intro: 'This page groups listings mentioning first experience, junior profiles, training or entry into the role. Read the requirements carefully: “junior” does not always mean “no experience”, and some roles still require a qualification, language or specific availability.',
      countsLabel: 'jobs for junior profiles',
      feedLabel: 'Jobs for people entering the field',
      latestLabel: 'New listings from the last 3 days',
      relatedLabel: 'Other search paths',
      openAllLabel: 'See all jobs in Ticino',
    },
    de: {
      slug: 'jobs-ohne-erfahrung-tessin',
      title: 'Jobs ohne Erfahrung im Tessin | Aktuelle Stellen',
      heading: 'Jobs im Tessin ohne Erfahrung',
      description: (count) => `Finden Sie ${count} Stellen im Tessin für Juniorprofile, Berufseinstieg oder erste Erfahrung mit direkter Online-Bewerbung.`,
      intro: 'Diese Seite bündelt Anzeigen für Berufseinsteiger, Juniorprofile, interne Ausbildung oder den Einstieg in eine neue Rolle. Lesen Sie die Anforderungen genau: „Junior“ bedeutet nicht immer „ohne Erfahrung“; manche Stellen verlangen weiterhin einen Abschluss, Sprachkenntnisse oder besondere Verfügbarkeit.',
      countsLabel: 'Stellen für Juniorprofile',
      feedLabel: 'Stellen für den Berufseinstieg',
      latestLabel: 'Neue Anzeigen der letzten 3 Tage',
      relatedLabel: 'Weitere Suchwege',
      openAllLabel: 'Alle Jobs im Tessin ansehen',
    },
    fr: {
      slug: 'emplois-sans-experience-tessin',
      title: 'Emplois sans expérience au Tessin | Offres à jour',
      heading: 'Emplois au Tessin sans expérience',
      description: (count) => `Trouvez ${count} offres au Tessin pour profils juniors, première expérience ou entrée dans un métier.`,
      intro: 'Cette page rassemble les annonces qui mentionnent une première expérience, un profil junior, une formation interne ou une entrée dans le métier. Lisez les exigences avec attention : « junior » ne veut pas toujours dire « sans expérience » et certains postes demandent un diplôme, une langue ou une disponibilité particulière.',
      countsLabel: 'offres pour profils juniors',
      feedLabel: 'Offres pour débuter dans le métier',
      latestLabel: 'Nouvelles offres des 3 derniers jours',
      relatedLabel: 'Autres parcours de recherche',
      openAllLabel: 'Voir toutes les offres au Tessin',
    },
  },
  weekend: {
    it: {
      slug: 'lavoro-weekend-ticino',
      title: 'Lavoro nel weekend in Ticino | Offerte aggiornate',
      heading: 'Lavoro nel weekend in Ticino',
      description: (count) => `Consulta ${count} offerte attive in Ticino con turni o disponibilità richiesti nel fine settimana.`,
      intro: 'Verifica nell’annuncio i giorni e gli orari richiesti: alcuni posti prevedono turni nel fine settimana oltre a quelli feriali.',
      countsLabel: 'offerte con lavoro nel fine settimana',
      feedLabel: 'Offerte con turni nel weekend',
      latestLabel: 'Nuovi annunci degli ultimi 3 giorni',
      relatedLabel: 'Altri percorsi di ricerca',
      openAllLabel: 'Vedi tutte le offerte in Ticino',
    },
    en: {
      slug: 'weekend-jobs-ticino',
      title: 'Weekend jobs in Ticino | Updated listings',
      heading: 'Weekend jobs in Ticino',
      description: (count) => `Browse ${count} active jobs in Ticino that mention weekend shifts or weekend availability.`,
      intro: 'Check the days and hours in each listing. Some roles include weekend shifts alongside weekdays.',
      countsLabel: 'jobs with weekend work',
      feedLabel: 'Jobs with weekend shifts',
      latestLabel: 'New listings from the last 3 days',
      relatedLabel: 'Other search paths',
      openAllLabel: 'See all jobs in Ticino',
    },
    de: {
      slug: 'wochenendjobs-tessin',
      title: 'Wochenendjobs im Tessin | Aktuelle Stellen',
      heading: 'Wochenendjobs im Tessin',
      description: (count) => `Entdecken Sie ${count} aktive Stellen im Tessin mit Wochenendschichten oder erforderlicher Wochenendverfügbarkeit.`,
      intro: 'Prüfen Sie die vorgesehenen Tage und Arbeitszeiten. Bei manchen Stellen kommen Wochenendschichten zu den Werktagen hinzu.',
      countsLabel: 'Stellen mit Wochenendarbeit',
      feedLabel: 'Stellen mit Wochenendschichten',
      latestLabel: 'Neue Anzeigen der letzten 3 Tage',
      relatedLabel: 'Weitere Suchwege',
      openAllLabel: 'Alle Jobs im Tessin ansehen',
    },
    fr: {
      slug: 'emplois-week-end-tessin',
      title: 'Emplois le week-end au Tessin | Offres à jour',
      heading: 'Emplois le week-end au Tessin',
      description: (count) => `Consultez ${count} offres actives au Tessin avec des services le week-end ou une disponibilité demandée.`,
      intro: 'Vérifiez les jours et les horaires dans chaque annonce. Certains postes prévoient aussi des services en semaine.',
      countsLabel: 'offres avec travail le week-end',
      feedLabel: 'Offres avec des services le week-end',
      latestLabel: 'Nouvelles offres des 3 derniers jours',
      relatedLabel: 'Autres parcours de recherche',
      openAllLabel: 'Voir toutes les offres au Tessin',
    },
  },
};

// Work signals must qualify the days in the same clause. Check each field
// separately so a title or a general requirement cannot qualify opening hours.
const WEEKEND_DAYS = /\b(?:week[ -]?ends?|fine settimana|sabat[oi]|domenic(?:a|he|ale|ali)|saturdays?|sundays?|wochenend(?:e[ns]?)?|samstag(?:s|en)?|sonntag(?:s|en)?|samedis?|dimanches?)\b/g;
const WEEKEND_WORK = /\b(?:lavor(?:o|are|ando)|turn[oi]|work(?:ing)?|shifts?|arbeit(?:en)?|schicht(?:en)?|einsatz(?:e)?|travail(?:ler)?|service en salle)\b/g;
const WEEKEND_COMPOUND_WORK = /\bwochenend(?:arbeit|dienst(?:e)?|schicht(?:en)?|einsatz)\b/g;
const WEEKEND_AVAILABILITY_DE = 'wochenendverfugbarkeit';
const OWN_TEAM_DE = String.raw`fur\s+(?:dieses|unser)\s+team`;
const REQUIRED_WEEKEND_AVAILABILITY_DE = new RegExp([
  String.raw`${WEEKEND_AVAILABILITY_DE}\s+(?:(?:ist\s+)?erforderlich|wird\s+vorausgesetzt)(?:\s+${OWN_TEAM_DE})?`,
  String.raw`${OWN_TEAM_DE}\s+(?:ist\s+${WEEKEND_AVAILABILITY_DE}\s+erforderlich|wird\s+${WEEKEND_AVAILABILITY_DE}\s+vorausgesetzt)`,
  String.raw`${WEEKEND_AVAILABILITY_DE}\s+ist\s+${OWN_TEAM_DE}\s+erforderlich`,
].map((phrase) => String.raw`^\s*${phrase}\s*[.!]?\s*$`).join('|'));
const WEEKEND_AVAILABILITY = /\b(?:disponibilita|availability|available|bereitschaft|disponibilite|disponible)\b/g;
const DIRECT_TIME_LINK = /^(?:[\s:,-]|\b(?:anche|il|i|la|le|nel|nei|nelle|al|ai|alla|alle|durante|in|per|richiest[oaie]|on|at|over|during|for|required|am|an|zum|fur|auch|erforderlich|les|du|en|pour|pendant|de|demandee|requise|exigee)\b)*$/;
const AVAILABILITY_OTHER_OBJECT = /\b(?:parcheggi[oa]|parking|car parks?|parkplatze?|taxis?|navett[ae]|shuttles?|navettes?|services?|servizi[oa]|dienstleistungen?)\b/;
const RECRUITMENT_CONTEXT = /\b(?:colloqui[oi]|selezion[ei]|interviews?|entretiens?|selection|vorstellungs(?:gesprach|gesprache)|bewerbungs(?:gesprach|gesprache))\b/;
const RECRUITMENT_DETAILS = /\b(?:dettagli (?:al|in sede di) colloquio|details? (?:at|during) (?:the )?interview|details? (?:im|beim) vorstellungsgesprach|details? (?:a|lors de) l['’]entretien)\b/g;
const SHIFT_MODIFIERS = /\b(?:seral[ei]|notturn[oi]|diurn[oi]|mattutin[oi]|a rotazione|alternat[oi]|evening|night|daytime|rotating|early|late|abwechselnd|wechselnd|sp[ae]t|nachts?|de jour|de nuit|en soiree|tournants?)\b/g;
const FRENCH_DUTY_CONTEXT = /\b(?:(?:horaires? de travail|missions? du poste|vos missions|taches? du poste|vos taches)\s*[:–-]|(?:le candidat|la candidate|vous)\s+(?:(?:doit|doivent|devra|devez|devrez)\s+)?(?:assur(?:e|ez|er)|effectu(?:e|ez|er))\b)/;
const FRENCH_PRIMARY_DUTY_HEADING = /^\s*(?:vos )?missions? principales?\s*[:–-]/;
const FRENCH_DUTY_NEGATION = /\baucun(?:e|s|es)?\s+(?:(?:prestation|mission|horaire) de\s+)?service en salle\b/;
const EXPERIENCE_EXCEPTION = /\b(?:senza (?:alcuna )?esperienza|(?:without (?:any )?|no )experience|ohne (?:jegliche )?(?:berufs)?erfahrung|sans (?:aucune )?experience)\b/g;
const WEEKEND_EXCLUDED_CONTEXT = /\b(?:non|nessun[oa]?|senza|mai|esclus[oaie]|facoltativ[oaie]|liber[oi]|riposo|tempo libero|chius[oi]|apert[oi]|apertura|event[oi]|no|not|never|without|off|free|leisure|excluded|optional|closed|opening|open hours|events?|festival|kein(?:e[nsrm]?)?|nicht|nie|ohne|ausgeschlossen|ausgenommen|freiwillig(?:e[nsrm]?)?|frei(?:e[nsrm]?)?|freizeit|geschlossen|geoffnet|offnungszeiten|veranstaltung(?:en)?|pas|jamais|sans|exclu(?:e|s|es)?|facultati(?:f|ve)s?|repos|temps libre|libres?|ferme(?:e|s|es)?|ouvert(?:e|s|es)?|ouverture|evenement(?:s)?)\b/;
const APPLICATION_DEADLINE = /\b(?:apply|application|postul\w*|candidatur\w*|bewerb\w*)\b/;
const DEADLINE_PREPOSITION = /\b(?:by|before|avant|bis|entro)\s*$/;
const SCHEDULE_LINK = /\b(?:da concordare|days are|rotate|im wechsel|werktags|en rotation)\b/g;
// These words describe when the work takes place or how often it recurs.
const SCHEDULE_OCCURRENCE = /\b(?:si svolg(?:e|ono)|si (?:tiene|tengono)|includ(?:e[sd]?|ono)|comprend(?:e|ono)|find(?:et|en)|prevu(?:e|s|es)?)\b/g;
const SCHEDULE_FREQUENCY = /\b(?:ogni|alcun[ei]|alternat[ei]|every|some|alternating|jede[nsrm]?|manch(?:e|en|em|er|es)|chaque|certains?|certaines)\b/g;
const SHIFT_SERVICE_LOCATION = /^\s+(?:office|help desk|desk)\b/;
const OPENING_HOURS_PROPOSITION = /^\s*(?:(?:our\s+)?opening hours|offnungszeiten)\b/;
// A comma can introduce a qualifier for the same shift. Bare determiners
// such as "no" still need a schedule object to avoid attaching another condition.
const FOLLOWING_REQUIREMENT_NEGATION = new RegExp([
  String.raw`^\s*no\s+(?:(?:requirements?|obligation)(?:\s+for this (?:role|position))?\s*$|(?:requirements?|obligation)\s+to\s+work\b|(?:weekend|saturday|sunday)\s+(?:availability|shifts?)\b)`,
  String.raw`^\s*nessun\s+obbligo(?:\s+(?:per (?:questo ruolo|il fine settimana)|di lavorare)\b|\s*$)`,
  String.raw`^\s*keine\s+pflicht(?:\s+zur\s+(?:wochenend|samstags|sonntags)arbeit\b|\s*$)`,
  String.raw`^\s*aucune\s+(?:obligation(?:\s+de\s+travailler\b|\s*$)|disponibilite\s+le\s+week[ -]?end\b)`,
].join('|'));
const SATURDAY_REFERENCE = /\b(?:saturdays?|sabat[oi]|samedis?|samstag(?:s|en|s?arbeit)?)\b/;
const SUNDAY_REFERENCE = /\b(?:sundays?|domenic(?:a|he|ale|ali)|dimanches?|sonntag(?:s|en|s?arbeit)?)\b/;
const OTHER_SCHEDULE_CONDITION = /\b(?:overtime|straordinar[io]+|uberstunden|heures? supplementaires?|public holidays?|festivi|feiertage?|jours feries)\b/;
const FOLLOWING_SCHEDULE_QUALIFIER = /^\s*(?:not|never|optional|excluded|non|facoltativ\w*|esclus\w*|nicht|freiwillig(?:e[nsrm]?)?|ausgeschlossen|pas|facultati\w*|exclu\w*)\b/;
const VENUE_AFTER_WORK = /^\s+(?:at\s+(?:the\s+)?|al\s+|beim\s+|au\s+)festival\b/;
const REQUIRED_BY_NEGATION = /^\s*,?\s*(?:(?:are|is)\s+)?not\s+optional\b/;
const OTHER_ROLE = '(?:supervisors?|managers?|team leaders?|other (?:roles|teams|employees))';
const OTHER_ROLE_ONLY = new RegExp(`\\b(?:only for ${OTHER_ROLE}|for ${OTHER_ROLE} only)\\b`);
const OTHER_TEAM_ASSIGNMENT = /\b(?:belongs?\s+to|(?:is|are)\s+assigned\s+to)\s+(?:another\s+team|(?:the\s+)?other\s+teams?)\b/;
const WEEKEND_SIGNAL_DISTANCE = 55;
const WEEKEND_CONTEXT_DISTANCE = 80;
const DAY_LIST_WORDS = /\b(?:lunedi|martedi|mercoledi|giovedi|venerdi|giorn[oi]|festivi|e|ed|o|compres[oi]|inclus[oi]|monday|tuesday|wednesday|thursday|friday|public holidays?|and|or|including|included|montag|dienstag|mittwoch|donnerstag|freitag|feiertage?|und|oder|einschlie(?:ss|ß)lich|lundi|mardi|mercredi|jeudi|vendredi|jours feries|et|ou|compris|inclus)\b/g;
const CLOCK_TIME = String.raw`(?:[01]?\d|2[0-3])(?::[0-5]\d|\s*h(?:\s*[0-5]\d)?|\s*(?:am|pm|uhr))?`;
const CLOCK_RANGE = new RegExp(`\\b(?:(?:dalle\\s+)?${CLOCK_TIME}\\s+alle\\s+${CLOCK_TIME}|(?:from\\s+)?${CLOCK_TIME}\\s+to\\s+${CLOCK_TIME}|(?:von\\s+)?${CLOCK_TIME}\\s+bis\\s+${CLOCK_TIME}|de\\s+${CLOCK_TIME}\\s+a\\s+${CLOCK_TIME}|${CLOCK_TIME}\\s*[–-]\\s*${CLOCK_TIME})\\b`, 'g');
const SHIFT_DURATION = /\b(?:(?:di|of|von|de)\s+)?(?:\d{1,2}|otto|eight|acht|huit)\s+(?:ore|hours?|stunden?|heures?)\b/g;
const SHIFT_REQUIREMENT = /\b(?:obbligatori[oaie]|richiest[oaie]|required|mandatory|erforderlich|verpflichtend|obligatoires?|requis(?:es?)?)\b/g;
const WEEKDAY_SPAN = '(?:giorni feriali|dal lunedi al venerdi|(?:on )?weekdays|(?:from )?monday to friday|werktags|(?:von )?montag bis freitag|jours ouvrables|(?:du )?lundi au vendredi)';
const EXCLUSIVE_SCHEDULE = '(?:esclusivamente|soltanto|solo|only|exclusively|ausschlie(?:ss|ß)lich|nur|uniquement|seulement)';
const WEEKDAYS_ONLY = new RegExp(`\\b(?:${EXCLUSIVE_SCHEDULE}\\s+${WEEKDAY_SPAN}|${WEEKDAY_SPAN}\\s+${EXCLUSIVE_SCHEDULE})\\b`);
const WEEKDAY_OPENING_BEFORE_REQUIRED_SHIFT = new RegExp(
  `^\\s*(?:our\\s+)?opening\\s+hours\\s*:?(?:\\s+are)?\\s*(?:weekdays|monday\\s*(?:[–—-]|\\s+to\\s+)\\s*friday)(?:\\s+${CLOCK_RANGE.source})?\\s*,\\s*(?=(?:(?:mandatory\\s+(?:week[ -]?ends?|saturdays?|sundays?)\\s+shifts?|(?:week[ -]?ends?|saturdays?|sundays?)\\s+shifts?\\s+(?:are\\s+)?(?:required|mandatory))|(?:week[ -]?ends?|saturdays?|sundays?)\\s+availability\\s+(?:is\\s+)?required)(?=$|[\\s,.;!?]))`,
);
// A comma before a fresh affirmative requirement separates two propositions.
// Ordinary commas remain in the clause, including lists of days and exclusions.
const WEEKEND_REQUIREMENT_START = new RegExp(`,\\s*(?=(?:${
  [
    'e richiest[oaie]|si richied[eo]|si esige',
    '(?:candidates?|applicants?|you) (?:must|are required to)|(?:we|the role) require[s]?',
    'bereitschaft\\b[^,;]*\\b(?:ist erforderlich|wird vorausgesetzt)|vorausgesetzt wird',
    'disponibilite\\b[^,;]*\\b(?:exigee|requise)|(?:il faut|nous exigeons)',
  ].join('|')
})\\b)`);

function isDayList(text: string): boolean {
  return DIRECT_TIME_LINK.test(text.replace(CLOCK_RANGE, ' ').replace(WEEKEND_DAYS, ' ').replace(DAY_LIST_WORDS, ' '));
}

// A named day limits the exclusion to that day. An unspecified weekend
// requirement can still be met on the other day.
function qualifierAppliesToSchedule(qualifier: string, schedule: string): boolean {
  const excludesSaturday = SATURDAY_REFERENCE.test(qualifier);
  const excludesSunday = SUNDAY_REFERENCE.test(qualifier);
  if (excludesSaturday || excludesSunday) {
    if (excludesSaturday && excludesSunday) return true;
    return (excludesSaturday && SATURDAY_REFERENCE.test(schedule))
      || (excludesSunday && SUNDAY_REFERENCE.test(schedule));
  }
  return !OTHER_SCHEDULE_CONDITION.test(qualifier);
}

function matchesWeekendClause(clause: string): boolean {
  const text = clause.replace(EXPERIENCE_EXCEPTION, ' ').replace(RECRUITMENT_DETAILS, ' ')
    .replace(WEEKDAY_OPENING_BEFORE_REQUIRED_SHIFT, '');
  // The existing opening-hours exception removes only a stated work requirement.
  if (OPENING_HOURS_PROPOSITION.test(text)) return false;

  const workSignals = [...text.matchAll(WEEKEND_WORK)];
  const availabilitySignals = [...text.matchAll(WEEKEND_AVAILABILITY)];
  const proposition = (start: number, end: number, schedule?: string) => {
    const left = start > 0 ? text.lastIndexOf(',', start - 1) + 1 : 0;
    const right = text.indexOf(',', end);
    if (right < 0) return { before: text.slice(left, end), after: text.slice(end) };
    const next = text.indexOf(',', right + 1);
    const qualifier = text.slice(right + 1, next < 0 ? text.length : next);
    const isQualifier = FOLLOWING_SCHEDULE_QUALIFIER.test(qualifier) || FOLLOWING_REQUIREMENT_NEGATION.test(qualifier);
    const qualifiesSchedule = isQualifier && qualifierAppliesToSchedule(qualifier, schedule ?? text.slice(left, right));
    const stop = qualifiesSchedule ? (next < 0 ? text.length : next) : right;
    return { before: text.slice(left, end), after: text.slice(end, stop) };
  };
  const excludes = (context: string) => WEEKEND_EXCLUDED_CONTEXT.test(context)
    || context.split(',').some((part) => FOLLOWING_REQUIREMENT_NEGATION.test(part))
    || RECRUITMENT_CONTEXT.test(context) || OTHER_ROLE_ONLY.test(context)
    || OTHER_TEAM_ASSIGNMENT.test(context);

  for (const compound of text.matchAll(WEEKEND_COMPOUND_WORK)) {
    const { before, after } = proposition(compound.index, compound.index + compound[0].length);
    if (!excludes(before + after)) return true;
  }
  return [...text.matchAll(WEEKEND_DAYS)].some((day) => {
    const dayEnd = day.index + day[0].length;
    const contextFor = (signal: RegExpMatchArray, work: boolean) => {
      const start = Math.min(signal.index, day.index);
      const end = Math.max(signal.index + signal[0].length, dayEnd);
      const { before, after } = proposition(start, end, day[0]);
      return before + (work ? after.replace(VENUE_AFTER_WORK, '').replace(REQUIRED_BY_NEGATION, '') : after);
    };
    if (DEADLINE_PREPOSITION.test(text.slice(0, day.index))) {
      const { before, after } = proposition(day.index, dayEnd);
      if (APPLICATION_DEADLINE.test(before + after)) return false;
    }
    const gapToDay = (signal: RegExpMatchArray) => {
      const signalEnd = signal.index + signal[0].length;
      return signal.index < day.index ? text.slice(signalEnd, day.index) : text.slice(dayEnd, signal.index);
    };
    const staysInSchedule = (signal: RegExpMatchArray, gap: string) => {
      const comma = gap.indexOf(',');
      if (comma < 0) return true;
      const signalEnd = signal.index + signal[0].length;
      if (signal.index > day.index) {
        const heading = text.slice(0, dayEnd + comma);
        const followsCommaDirectly = gap.slice(comma + 1).trim() === '';
        const nextComma = text.indexOf(',', signalEnd);
        const shiftDetail = text.slice(signalEnd, nextComma < 0 ? text.length : nextComma);
        return followsCommaDirectly && isDayList(heading)
          && DIRECT_TIME_LINK.test(shiftDetail.replace(CLOCK_RANGE, ' ').replace(SHIFT_DURATION, ' ')
            .replace(SHIFT_MODIFIERS, ' ').replace(SHIFT_REQUIREMENT, ' '));
      }
      // A following comma can continue the schedule only with day-list items.
      // Inspect the end of the day's item too, so "Saturday has a market"
      // does not qualify as a scheduled day just because it starts with one.
      const firstComma = signalEnd + comma;
      const signalClause = text.slice(text.lastIndexOf(',', signal.index) + 1, firstComma);
      if (WEEKDAYS_ONLY.test(signalClause)) return false;
      const listStart = firstComma + 1;
      const nextComma = text.indexOf(',', dayEnd);
      const continuation = text.slice(listStart, nextComma < 0 ? text.length : nextComma);
      return isDayList(continuation);
    };
    // With a nearby amenity, a generic mention of work cannot qualify the day.
    // A work schedule can still use shift modifiers; standalone availability cannot.
    return workSignals.some((signal) => {
      const context = contextFor(signal, true);
      if (excludes(context)) return false;
      const hasOtherAvailability = AVAILABILITY_OTHER_OBJECT.test(context);
      if (signal[0] === 'service en salle') {
        const dutyPrefixStart = Math.max(0, signal.index - WEEKEND_CONTEXT_DISTANCE);
        const dutyPrefix = text.slice(dutyPrefixStart, signal.index);
        const startsWithHeading = dutyPrefixStart === 0 && FRENCH_PRIMARY_DUTY_HEADING.test(dutyPrefix);
        if ((!startsWithHeading && !FRENCH_DUTY_CONTEXT.test(dutyPrefix)) || FRENCH_DUTY_NEGATION.test(context)) return false;
      }
      if (/^shifts?$/.test(signal[0]) && SHIFT_SERVICE_LOCATION.test(text.slice(signal.index + signal[0].length))) return false;
      const gap = gapToDay(signal);
      if (gap.length > WEEKEND_SIGNAL_DISTANCE || !staysInSchedule(signal, gap)) return false;
      const scheduleGap = gap.replace(SHIFT_MODIFIERS, ' ');
      if (hasOtherAvailability) return DIRECT_TIME_LINK.test(scheduleGap);
      return isDayList(scheduleGap.replace(SHIFT_DURATION, ' ').replace(SCHEDULE_LINK, ' ')
        .replace(SCHEDULE_OCCURRENCE, ' ').replace(SCHEDULE_FREQUENCY, ' '));
    }) || availabilitySignals.some((signal) => {
      const context = contextFor(signal, false);
      if (excludes(context) || AVAILABILITY_OTHER_OBJECT.test(context)) return false;
      const gap = gapToDay(signal);
      if (signal.index > day.index && gap.includes(',')) return false;
      return gap.length <= WEEKEND_SIGNAL_DISTANCE && staysInSchedule(signal, gap) && DIRECT_TIME_LINK.test(gap);
    });
  });
}

function matchesWeekendWork(job: JobLike): boolean {
  return [job.title, job.description, job.requirements].flat().some((field) => {
    if (typeof field !== 'string') return false;
    const text = field.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    // A later sentence can qualify this requirement, so inspect the whole field.
    if (REQUIRED_WEEKEND_AVAILABILITY_DE.test(text)) return true;
    return text.split(/[.!?;\r\n•]+|\b(?:ma|but|aber|mais)\b/)
      .some((sentence) => sentence.split(WEEKEND_REQUIREMENT_START).some(matchesWeekendClause));
  });
}

const INTENT_MATCHERS: Record<JobIntentKey, (job: JobLike) => boolean> = {
  weekend: matchesWeekendWork,
  'german-speaking': (job) => {
    const text = intentText(job);
    return /\b(?:tedesc\w*|deutsch\w*|german(?:[- ]speaking|ophone)?\w*|allemand\w*)\b/i.test(text);
  },
  'without-experience': (job) => {
    const text = intentText(job);
    return /\b(?:senza\s+esperienza|prima\s+esperienza|anche\s+senza|without(?:\s+any)?\s+experience|no\s+experience|entry[- ]level|inexperienced|sans\s+exp[ée]rience|ohne\s+erfahrung|berufseinsteiger|quereinsteiger|junior)\b/i.test(text);
  },
};

function normalizeSpace(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function intentText(job: JobLike): string {
  return [
    job.title,
    job.description,
    job.requirements,
    job.skills,
    job.languages,
    job.language,
    job.languageRequirements,
    job.experienceLevel,
  ].map(normalizeSpace).filter(Boolean).join(' ');
}

function freshnessDate(job: JobLike, now?: Date): Date | null {
 const reported = resolveReportedPostingDate(job, now);
 return reported ? new Date(reported) : null;
}

function isInLast3Days(jobDate: Date | null, now: Date): boolean {
  if (!jobDate) return false;
  const elapsed = now.getTime() - jobDate.getTime();
  return elapsed >= 0 && elapsed <= 3 * 24 * 60 * 60 * 1000;
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith('/') ? value : `${value}/`;
}

function buildJobHref(
  baseUrl: string,
  locale: JobLandingLocale,
  job: JobLike,
  jobSlug: string,
  legacySectionSlug: string,
): string {
  return `${baseUrl.replace(/\/+$/, '')}${buildCanonicalJobDetailPath(
    locale,
    job,
    jobSlug,
    undefined,
    legacySectionSlug,
  )}`;
}

function sortByFreshness(jobs: JobLike[], now: Date): JobLike[] {
  return [...jobs].sort((a, b) => {
    const aTime = freshnessDate(a, now)?.getTime() || 0;
    const bTime = freshnessDate(b, now)?.getTime() || 0;
    if (bTime !== aTime) return bTime - aTime;
    return normalizeSpace(a.title).localeCompare(normalizeSpace(b.title), 'it', { sensitivity: 'base' });
  });
}

function toLinkedJobs(
  jobs: JobLike[],
  locale: JobLandingLocale,
  options: { baseUrl: string; localePrefix: string; sectionSlug: string; localizedSlug: (job: JobLike, locale: JobLandingLocale) => string },
  max: number,
  now: Date,
): LandingJobLink[] {
  return sortByFreshness(jobs, now).slice(0, max).map((job) => {
    const localizedTitles = job.titleByLocale as Record<string, unknown> | undefined;
    return {
      title: normalizeSpace(localizedTitles && typeof localizedTitles[locale] === 'string' ? localizedTitles[locale] : job.title || 'Offerta lavoro'),
      company: normalizeSpace(job.company),
      location: normalizeSpace(job.location),
      href: buildJobHref(
        options.baseUrl,
        locale,
        job,
        options.localizedSlug(job, locale),
        options.sectionSlug,
      ),
      postingDateSource: job.postingDateSource,
      datePosted: freshnessDate(job, now)?.toISOString(),
      titleByLocale: Object.fromEntries(Object.entries(localizedTitles || {}).filter(([, value]) => typeof value === 'string')) as Partial<Record<JobLandingLocale, string>>,
      companyKey: typeof job.companyKey === 'string' ? job.companyKey : undefined,
      canton: typeof job.canton === 'string' ? job.canton : undefined,
      contract: typeof job.contract === 'string' ? job.contract : undefined,
      salaryMin: typeof job.salaryMin === 'number' ? job.salaryMin : undefined,
      salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : undefined,
      featured: job.featured === true,
      logo: typeof job.logo === 'string' ? job.logo : undefined,
      addressLocality: typeof job.addressLocality === 'string' ? job.addressLocality : undefined,
      companyDomain: typeof job.companyDomain === 'string' ? job.companyDomain : undefined,
      url: typeof job.url === 'string' ? job.url : undefined,
      id: typeof job.id === 'string' ? job.id : undefined,
      slug: typeof job.slug === 'string' ? job.slug : undefined,
      category: typeof job.category === 'string' ? job.category : undefined,
    };
  });
}

function dedupeLatest(latest: LandingJobLink[], feed: LandingJobLink[]): LandingJobLink[] {
  const seen = new Set(feed.map((job) => job.href));
  return latest.filter((job) => !seen.has(job.href));
}

export function getJobIntentLandingSlug(locale: JobLandingLocale, intentKey: JobIntentKey): string {
  return INTENT_COPY[intentKey][locale].slug;
}

export function resolveJobIntentKeyBySlug(value: string): JobIntentKey | null {
  const slug = normalizeSpace(value).toLowerCase();
  return JOB_INTENT_KEYS.find((key) => Object.values(INTENT_COPY[key]).some((copy) => copy.slug === slug)) || null;
}

export function matchesJobIntent(job: JobLike, intentKey: JobIntentKey): boolean {
  return INTENT_MATCHERS[intentKey](job);
}

/** Count indexable intent candidates without constructing a landing model. */
export function countJobIntentLandingMatches(
  jobs: readonly JobLike[],
  intentKey: JobIntentKey,
  canton: string = 'TI',
): number {
  let count = 0;
  for (const job of jobs) {
    if (resolveJobCanton(job) === canton && matchesJobIntent(job, intentKey)) count++;
  }
  return count;
}

export type JobIntentLandingModel = {
  kind: 'intent';
  intentKey: JobIntentKey;
  slug: string;
  title: string;
  heading: string;
  description: string;
  intro: string;
  countsLabel: string;
  totalJobs: number;
  feed: { label: string; jobs: LandingJobLink[] };
  latestLabel: string;
  /** Every job of the last days, also the ones the first list already shows. */
  latestCount: number;
  latestJobs: LandingJobLink[];
  relatedLabel: string;
  relatedLinks: Array<{ label: string; href: string; count: number }>;
  openAllLabel: string;
};

export function buildJobIntentLandingModel(options: {
  jobs: JobLike[];
  locale: JobLandingLocale;
  intentKey: JobIntentKey;
  canton?: string;
  now?: string | Date;
  localizedSlug: (job: JobLike, locale: JobLandingLocale) => string;
  baseUrl: string;
  sectionSlug: string;
  localePrefix: string;
}): JobIntentLandingModel {
  const canton = options.canton || 'TI';
  const copy = INTENT_COPY[options.intentKey][options.locale];
  const now = options.now instanceof Date ? options.now : new Date(options.now || new Date().toISOString());
  const matches = options.jobs.filter((job) => resolveJobCanton(job) === canton && matchesJobIntent(job, options.intentKey));
  const latest = matches.filter((job) => isInLast3Days(freshnessDate(job, now), now));
  const feed = toLinkedJobs(matches, options.locale, options, 18, now);
  const latestJobs = dedupeLatest(toLinkedJobs(latest, options.locale, options, 12, now), feed);
  const relatedLinks = JOB_INTENT_KEYS
    .filter((key) => key !== options.intentKey)
    .map((key) => {
      const count = countJobIntentLandingMatches(options.jobs, key, canton);
      return {
        label: INTENT_COPY[key][options.locale].heading,
        href: ensureTrailingSlash(`${options.baseUrl.replace(/\/+$/, '')}${`${options.localePrefix}/${options.sectionSlug}/${getJobIntentLandingSlug(options.locale, key)}`.replace(/\/+/g, '/')}`),
        count,
      };
    })
    .filter((link) => link.count >= JOB_INTENT_MIN_INDEXABLE_JOBS);

  return {
    kind: 'intent',
    intentKey: options.intentKey,
    slug: copy.slug,
    title: copy.title,
    heading: copy.heading,
    description: copy.description(matches.length),
    intro: copy.intro,
    countsLabel: copy.countsLabel,
    totalJobs: matches.length,
    feed: { label: copy.feedLabel, jobs: feed },
    latestLabel: copy.latestLabel,
    latestCount: latest.length,
    latestJobs,
    relatedLabel: copy.relatedLabel,
    relatedLinks,
    openAllLabel: copy.openAllLabel,
  };
}
