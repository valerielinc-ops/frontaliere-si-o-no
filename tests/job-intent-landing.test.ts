import { describe, expect, it } from 'vitest';
import {
  buildJobIntentLandingModel,
  countJobIntentLandingMatches,
  getJobIntentLandingSlug,
  JOB_INTENT_KEYS,
  matchesJobIntent,
  resolveJobIntentKeyBySlug,
} from '../build-plugins/jobIntentLanding';
import { activeJobDetailInventoryExclusionReason } from '../build-plugins/shared/activeJobDetailInventory.mjs';
import { dedupeListingInventoryById } from '../scripts/lib/listing-inventory-identity.mjs';
import { resolveEditorialJobLandingDescriptor } from '../build-plugins/jobEditorialLanding';
import { resolveSearchConsoleCompatTarget } from '../build-plugins/searchConsoleCompat';

function job(overrides: Record<string, unknown> = {}) {
  return {
    slug: String(overrides.slug || 'job-id'),
    title: String(overrides.title || 'Customer support'),
    company: 'Example AG',
    location: 'Lugano',
    canton: 'TI',
    description: '',
    postingDateSource: 'reported',
    postedDate: '2026-09-18T08:00:00.000Z',
    ...overrides,
  };
}

describe('job intent landings', () => {
  it('keeps a small, localized, trailing-slash intent URL set', () => {
    expect(JOB_INTENT_KEYS).toEqual(['german-speaking', 'without-experience', 'weekend']);
    expect(getJobIntentLandingSlug('it', 'german-speaking')).toBe('lavoro-tedesco-ticino');
    expect(getJobIntentLandingSlug('de', 'without-experience')).toBe('jobs-ohne-erfahrung-tessin');
    expect(resolveJobIntentKeyBySlug('emplois-sans-experience-tessin')).toBe('without-experience');
    expect(resolveEditorialJobLandingDescriptor('lavoro-tedesco-ticino')).toMatchObject({
      kind: 'intent',
      intentKey: 'german-speaking',
    });
    expect(resolveSearchConsoleCompatTarget('/cerca-lavoro-ticino/lavoro-tedesco-ticino/')).toEqual({
      canonicalPath: '/cerca-lavoro-ticino/lavoro-tedesco-ticino/',
      kind: 'legacy',
      locale: 'it',
    });
    expect(resolveSearchConsoleCompatTarget('/cerca-lavoro-san-gallo/lavoro-tedesco-ticino/')).toEqual({
      canonicalPath: '/cerca-lavoro-san-gallo/',
      kind: 'expired-job',
      locale: 'it',
    });
  });

  it('matches real language and entry-level signals without emitting empty intent pages', () => {
    const jobs = [
      job({ slug: 'de-1', title: 'Customer advisor Deutsch', description: 'Deutschsprachige Kundenberatung' }),
      job({ slug: 'de-2', title: 'German-speaking receptionist' }),
      job({ slug: 'de-3', title: 'Addetto clienti', languages: 'Tedesco B2' }),
      job({ slug: 'de-4', title: 'Conseiller clientèle', description: 'Allemand requis' }),
      job({ slug: 'de-5', title: 'Front office', description: 'Germanophone team' }),
      job({ slug: 'de-ge', title: 'Deutschsprachige Stelle', canton: 'GE' }),
      job({ slug: 'junior-1', title: 'Junior office assistant', description: 'Formazione interna' }),
      job({ slug: 'junior-2', title: 'Addetto prima esperienza' }),
      job({ slug: 'junior-3', title: 'Entry-level sales associate' }),
      job({ slug: 'junior-4', title: 'Assistant', description: 'Sans expérience acceptée' }),
      job({ slug: 'junior-5', title: 'Berufseinsteiger im Verkauf' }),
      job({ slug: 'other', title: 'Senior engineer', description: 'Five years experience required', canton: 'GE' }),
    ];

    const german = buildJobIntentLandingModel({
      jobs,
      locale: 'it',
      intentKey: 'german-speaking',
      now: '2026-09-18T12:00:00.000Z',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });
    expect(german.totalJobs).toBe(5);
    expect(countJobIntentLandingMatches(jobs, 'german-speaking')).toBe(german.totalJobs);
    expect(german.feed.jobs.map((item) => item.href)).toEqual(
      expect.arrayContaining([
        'https://frontaliereticino.ch/cerca-lavoro-ticino/de-1/',
      ]),
    );
    expect(german.relatedLinks).toEqual([
      expect.objectContaining({ count: 5 }),
    ]);

    const entry = buildJobIntentLandingModel({
      jobs,
      locale: 'it',
      intentKey: 'without-experience',
      now: '2026-09-18T12:00:00.000Z',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });
    expect(entry.totalJobs).toBe(5);
    expect(countJobIntentLandingMatches(jobs, 'without-experience')).toBe(entry.totalJobs);
    expect(entry.relatedLinks).toEqual([
      expect.objectContaining({ count: 5 }),
    ]);
  });
  it.each([
    ['Disponibilità al lavoro a turni, domeniche e festivi compresi', 'Turni diurni e weekend liberi'],
    ['Weekend shifts are required', 'Weekday shifts only. Opening hours on Saturdays'],
    ['Opening hours Monday–Friday, weekend shifts required', 'Weekday shifts only. Opening hours on Saturdays'],
    ['Bereitschaft zur Arbeit am Sonntag', 'Keine Arbeit am Wochenende'],
    ['Disponibilité demandée les samedis et dimanches', 'Travail en semaine. Événements le dimanche'],
  ])('recognizes explicit weekend requirements and excludes unrelated mentions', (positive, negative) => {
    expect(matchesJobIntent(job({ description: positive }), 'weekend')).toBe(true);
    expect(matchesJobIntent(job({ description: negative }), 'weekend')).toBe(false);
  });

  it.each([
    'Non è richiesta disponibilità a lavorare il sabato e la domenica.',
    'Orari di lavoro: da lunedì a venerdì, sabato escluso.',
    'Lavoro a turni dal lunedì al venerdì, sabato e domenica riservati al tempo libero del dipendente.',
    'The role never requires working on Saturdays or Sundays.',
    'Saturday and Sunday shifts are entirely optional.',
    'Travail du lundi au vendredi, samedi exclu.',
    'Festival de la ville le dimanche : service de restauration pour les visiteurs.',
    'Es ist keine Bereitschaft zur Arbeit am Samstag oder Sonntag erforderlich.',
    'Arbeitszeiten: Montag bis Freitag, Samstag ausgenommen.',
    'Samstags- und Sonntagsschichten sind freiwillig.',
    'Non è richiesta disponibilità a lavorare, né il sabato né la domenica.',
    'Lavoro a turni, sabato e domenica esclusi.',
  ])('excludes explicitly unrequired, optional or unrelated weekend work: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Disponibilità al lavoro nei fine settimana senza esperienza richiesta.',
    'Weekend shifts required; no experience needed.',
    'Arbeit am Samstag auch ohne Berufserfahrung möglich.',
    'Disponibilité le week-end, sans expérience préalable.',
  ])('keeps explicit weekend work alongside an experience waiver: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Non serve il patentino per il muletto, è richiesta disponibilità a lavorare il sabato.',
    'Non è richiesta esperienza nel settore, è richiesta disponibilità a lavorare il sabato.',
    'No driving licence required, candidates must be available for weekend shifts.',
    'Opening hours Monday–Friday, weekend shifts required.',
    'Opening hours: Monday–Friday, weekend shifts required.',
    'Opening hours weekdays, weekend shifts required.',
    'Opening hours weekdays, weekend availability is required.',
    'Our opening hours are Monday–Friday, weekend availability required.',
    'Our opening hours are Monday–Friday, mandatory weekend shifts.',
    'Opening hours Monday–Friday 09:00–17:00, weekend shifts required.',
    'Opening hours Monday–Friday, weekend shifts are mandatory.',
    'Opening hours Monday–Friday, Saturday shifts required.',
    'Opening hours Monday to Friday, Sunday shifts required.',
    'Opening hours Monday—Friday, Saturday shifts required.',
    'Opening hours Monday-Friday, Sunday shifts required.',
    'Opening hours Monday–Friday, weekend shifts are  required.',
    'Die Arbeitsstelle ist nicht befristet, Bereitschaft zur Arbeit am Samstag ist erforderlich.',
    'Le permis de conduire n’est pas nécessaire, disponibilité pour travailler le dimanche exigée.',
    'Disponibilità al lavoro il venerdì, sabato, domenica e festivi.',
  ])('keeps an independent weekend requirement and comma-separated day lists: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Opening hours for the mandatory weekend shift help desk are 09:00–12:00.',
    'Opening hours and staff shifts are posted on Saturday.',
    'Öffnungszeiten und Schichten werden am Samstag veröffentlicht.',
    'The weekend shift office opening hours are 9 am to 5 pm.',
    'Öffnungszeiten der Apotheke mit extern organisiertem Wochenenddienst: Samstag 10 bis 14 Uhr.',
    'No weekend shifts for this position, weekend shifts required for supervisors only.',
    'Opening hours Monday–Friday, weekend shifts mandatory-looking.',
    'Opening hours Monday–Friday, Saturday opening hours.',
    'Opening hours weekdays, your application is required by Sunday for weekday shifts.',
    'Opening hours Monday–Friday, a badge is required to access the weekend shift office.',
    'Apply by Sunday for weekday shifts.',
    'A badge is required to access the weekend shift office.',
    'Weekly shifts will be posted on Sunday.',
    'Postulez avant dimanche pour travailler du lundi au vendredi.',
    'Bis Sonntag bewerben für Schichten von Montag bis Freitag.',
    'Gli orari dei turni si pubblicano anche il sabato.',
    'Shifts are advertised on some Saturdays.',
    'Applications for shifts are accepted on alternating weekends.',
    'Die Schichten werden auch samstags veröffentlicht.',
    'Le planning de travail est publié chaque samedi.',
    'Opening hours Monday–Friday, weekend shifts not required.',
    'Non si lavora nei fine settimana, si richiede disponibilità per il colloquio di sabato.',
    'Il turno è feriale; disponibilità di parcheggio anche il sabato.',
    'Lavoro nei giorni feriali e disponibilità di parcheggio il sabato.',
    'Candidates must be available for a work interview on Saturday.',
    'Parking availability on Saturday.',
    'Bereitschaft für ein Vorstellungsgespräch am Sonntag.',
    'Disponibilité pour un entretien le dimanche.',
    'Disponibilité de la navette le dimanche.',
  ])('excludes interview and service availability: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Disponibilità fine settimana.',
    'Weekend availability required.',
    'Disponibilité demandée les samedis et dimanches.',
    'Bereitschaft am Wochenende.',
    'Colloqui il sabato, si richiede disponibilità a lavorare la domenica.',
    'Addetto al parcheggio con turno il sabato.',
  ])('keeps direct candidate availability and work in a separate proposition: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Turni il sabato e la domenica (dettagli al colloquio).',
    'Addetto al parcheggio con turni serali il sabato.',
    'Addetto al parcheggio, turni a rotazione il sabato.',
    'Evening shifts on Saturday (details during the interview).',
    'Horaires de travail : service en salle le dimanche.',
    'Le candidat assure ses missions de service en salle le samedi.',
    'Vous assurez le service en salle le dimanche.',
    'Aucun diplôme exigé. Missions du poste : service en salle le dimanche.',
    'Vos missions principales : service en salle le dimanche.',
    'Missions principales : service en salle le samedi et le dimanche.',
  ])('keeps a stated weekend duty with shift details or a recruitment note: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Turni facoltativi il sabato (dettagli al colloquio).',
    'Addetto al parcheggio con turni a rotazione, sabato escluso.',
    'Festival le dimanche : service en salle pour les visiteurs.',
    'Notre restaurant propose un service en salle le dimanche.',
    'Aucun service en salle le dimanche dans les missions du poste.',
    'Missions du poste : aucune prestation de service en salle le dimanche.',
    'Pour les clients, le restaurant peut assurer un service en salle le dimanche.',
    'Le restaurant présente ses missions principales et propose un service en salle le dimanche.',
    'Le restaurant présente ses missions principales : service en salle le dimanche.',
    'Nos missions principales : service en salle le dimanche pour les visiteurs.',
    'Vos missions principales : aucun service en salle le dimanche.',
  ])('keeps optional or unrelated work out of the weekend feed: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Work is Monday to Friday only, restaurant has a Saturday brunch.',
    'Arbeit ausschließlich von Montag bis Freitag, Samstag gibt es einen Markt.',
    'Turni dal lunedì al venerdì, sede vicino al mercato del sabato.',
  ])('does not attach a separate weekend statement to the work schedule: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Lavoro a turni, sabato e domenica.',
    'Turni da concordare, sabato, domenica e festivi compresi.',
    'Working days are Friday, Saturday and Sunday.',
    'Disponibilità nel lavorare a turni, giorni domenicali e festivi compresi.',
  ])('keeps a comma followed by a list of scheduled days: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'I turni si svolgono anche il sabato.',
    'I turni includono il sabato e la domenica.',
    'Shifts include Saturdays and Sundays.',
    'Die Schichten finden auch samstags statt.',
    'Travail prévu le samedi.',
    'You will work alternating weekends.',
    'You will work on some Saturdays.',
  ])('keeps weekend work expressed with occurrence and frequency: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Turni a rotazione, sabato e domenica dalle 10 alle 18.',
    'Shifts rotate, Saturday and Sunday from 10 am to 6 pm.',
    'Schichten im Wechsel, Samstag und Sonntag von 10 bis 18 Uhr.',
    'Travail en rotation, samedi et dimanche de 10 h à 18 h.',
    'Sabato e domenica, turni di otto ore.',
    'Saturday and Sunday, shifts of eight hours.',
    'Samstag und Sonntag, Schichten von acht Stunden.',
    'Samedi et dimanche, travail obligatoire.',
  ])('keeps explicit shift hours after a comma or a weekend heading: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Lavoro dal lunedì al venerdì, sabato mercato dalle 10 alle 18.',
    'Sabato e domenica, mercato vicino ai turni degli espositori.',
    'Saturday and Sunday, brunch is held from 10 am to 6 pm before the weekday shift.',
    'Samstag und Sonntag, Schichten sind nur werktags erforderlich.',
    'Samedi et dimanche, disponibilité.',
  ])('does not join a heading or a clock range to an unrelated occurrence: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Turni esclusivamente dal lunedì al venerdì, sabato 10–18, mercato di quartiere.',
    'Working hours weekdays only, Saturday 10 am to 6 pm, brunch for guests.',
    'Travail du lundi au vendredi uniquement, samedi de 10 h à 18 h, marché municipal.',
    'Arbeit ausschließlich von Montag bis Freitag, Samstag von 10 bis 18 Uhr, Markt auf dem Platz.',
  ])('does not extend a weekday-only shift to another clock range: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Lo sportello amministrativo apre esclusivamente dal lunedì al venerdì, è richiesta disponibilità a lavorare il sabato.',
    'Schichten werktags, Samstag und Sonntag.',
  ])('keeps a separate weekend requirement or a list without an exclusivity marker: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Interview on Monday, Saturday shifts required',
    'Saturday shifts required, no obligation to work on Sunday.',
    'Weekend shifts required, no obligation to work overtime.',
    'Turni sabato obbligatori, nessun obbligo di lavorare nei festivi.',
    'Travail le samedi, aucune obligation de travailler le dimanche.',
    'Schichten am Samstag, keine Pflicht zur Sonntagsarbeit.',
    'Sunday shifts required, no obligation to work on Saturday.',
    'Saturday shifts required, no weekend availability is required on Sunday.',
    'Weekend shifts required, no obligation to work on Sunday.',
    'Weekend shifts are required, no driving licence required.',
    'Turni sabato, nessun obbligo di patente.',
    'Schichten am Samstag, keine Pflicht zum Führerschein.',
    'Travail le samedi, aucune obligation de porter un uniforme.',
    'Weekend shifts are not required, Sunday shift belongs to our team.',
    'Weekend shifts are not required, Sunday shift is assigned to this role.',
    'Weekend shifts, not optional.',
    'Saturday shifts at the festival',
    'Weekend shifts are not optional',
    'Colloquio lunedì, turni il sabato.',
    'Vorstellungsgespräch am Montag, Arbeit am Samstag erforderlich.',
    'Entretien lundi, travail prévu le samedi.',
  ])('keeps explicit weekend duties beside independent context: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Weekend shifts are not required',
    'Sunday shifts required, no obligation to work on Sunday.',
    'Saturday shifts required, no obligation to work on Saturday.',
    'Weekend shifts required, no obligation to work on Saturday or Sunday.',
    'Saturday shifts required, no weekend availability is required on Saturday.',
    'Turni sabato obbligatori, nessun obbligo di lavorare il sabato.',
    'Travail le dimanche, aucune obligation de travailler le dimanche.',
    'Schichten am Sonntag, keine Pflicht zur Sonntagsarbeit.',
    'Weekend shifts, no requirement.',
    'Weekend shifts, no weekend availability is required for this role.',
    'Turni sabato, nessun obbligo.',
    'Schichten am Samstag, keine Pflicht.',
    'Travail le samedi, aucune obligation.',
    'Travail le samedi, aucune disponibilité le week-end n’est requise.',
    'Weekend shifts are not required, Sunday shift belongs to the other team.',
    'Weekend shifts are not required, Sunday shift is assigned to another team.',
    'Saturday shifts, not required.',
    'Saturday shifts at the festival are optional.',
    'Wochenendarbeit, freiwillig.',
    'Freiwillige Wochenendarbeit, weitere Informationen beim Vorstellungsgespräch.',
    'Interview on Saturday, weekday shifts required.',
    'Colloquio il sabato, turni feriali obbligatori.',
    'Vorstellungsgespräch am Samstag, Schichten nur werktags.',
    'Entretien le samedi, travail du lundi au vendredi.',
    'Festival on Saturday, work is Monday to Friday.',
  ])('keeps real exclusions and non-work occurrences out of the feed: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it.each([
    'Wochenendverfügbarkeit erforderlich',
    'Wochenendverfügbarkeit ist erforderlich.',
    'Wochenendverfügbarkeit ist für unser Team erforderlich',
    'Wochenendverfügbarkeit ist für dieses Team erforderlich.',
    'Wochenendverfügbarkeit erforderlich für dieses Team.',
    'Für dieses Team ist Wochenendverfügbarkeit erforderlich',
    'Wochenendverfügbarkeit wird vorausgesetzt.',
    'Für dieses Team wird Wochenendverfügbarkeit vorausgesetzt.',
    '  Wochenendverfügbarkeit   erforderlich!  ',
  ])('accepts required German compound availability: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(true);
  });

  it.each([
    'Wochenendverfügbarkeit ist freiwillig.',
    'Keine Wochenendverfügbarkeit erforderlich.',
    'Wochenendverfügbarkeit ist nicht erforderlich.',
    'Wochenendverfügbarkeit ist für unser Team nicht erforderlich.',
    'Wochenendverfügbarkeit ist für das andere Team erforderlich.',
    'Wochenendverfügbarkeit ist für unser Team erforderlich, aber nicht für diese Stelle.',
    'Wochenendverfügbarkeit ist für dieses Team erforderlich. Dies gilt nicht für diese Stelle.',
    'Wochenendverfügbarkeit des anderen Teams erforderlich.',
    'Nur für andere Teams ist Wochenendverfügbarkeit erforderlich.',
    'Wochenendverfügbarkeit erforderlich nur für das andere Team.',
    'Für das andere Team ist Wochenendverfügbarkeit erforderlich.',
    'Wochenendverfügbarkeit erforderlich, aber nur für das andere Team.',
    'Wochenendverfügbarkeit erforderlich, jedoch nur für das andere Team.',
    'Wochenendverfügbarkeit erforderlich, auch für andere Teams.',
    'Wochenendverfügbarkeit erforderlich, für das andere Team.',
    'Wochenendverfügbarkeit erforderlich, ausschließlich für andere Teams.',
    'Wochenendverfügbarkeit erforderlich des anderen Teams.',
    'Wochenendverfügbarkeit erforderlich, aber nicht für dieses Team.',
    'Wochenendverfügbarkeit erforderlich, jedoch nicht für dieses Team.',
    'Wochenendverfügbarkeit erforderlich, aber keine Pflicht für dieses Team.',
    'Wochenendverfügbarkeit erforderlich, jedoch keine Pflicht für dieses Team.',
    'Für dieses Team ist Wochenendverfügbarkeit erforderlich, auch für andere Teams.',
    'Wochenendverfügbarkeit erforderlich, aber nur für das andere Team übernimmt der Leiter die Planung.',
    'Nur für andere Teams ist Schichtplanung relevant, Wochenendverfügbarkeit erforderlich.',
    'Wochenendverfügbarkeit erforderlich; nicht für diese Stelle.',
    'Wochenendverfügbarkeit erforderlich. Dies gilt nicht für diese Stelle.',
    'Für dieses Team ist Wochenendverfügbarkeit erforderlich. Das gilt auch für andere Teams.',
    'Wochenendverfügbarkeit erforderlich; nur für das andere Team übernimmt der Leiter die Planung.',
    'Nur für andere Teams ist Schichtplanung relevant; Wochenendverfügbarkeit erforderlich.',
  ])('excludes German compound availability that is optional, negated or assigned elsewhere: %s', (description) => {
    expect(matchesJobIntent(job({ description }), 'weekend')).toBe(false);
  });

  it('counts every job of the last days, also the ones its first list already shows', () => {
    const jobs = ['2026-09-18', '2026-09-17', '2026-09-01'].map((day, i) => (
      job({ slug: `de-${i}`, title: 'Customer advisor Deutsch', postedDate: `${day}T08:00:00.000Z` })));
    const model = buildJobIntentLandingModel({
      jobs,
      locale: 'it',
      intentKey: 'german-speaking',
      now: '2026-09-18T12:00:00.000Z',
      localizedSlug: (record) => String(record.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });
    expect(model).toMatchObject({ totalJobs: 3, latestCount: 2, latestJobs: [] });
  });

  it('uses the same five active, distinct Ticino jobs in its feed and related links', () => {
    const now = new Date();
    const dates = (days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();
    const weekendJobs = Array.from({ length: 5 }, (_, index) => job({
      id: `weekend-${index}`,
      slug: `weekend-${index}`,
      description: index === 4
        ? 'Wochenendverfügbarkeit erforderlich'
        : 'Disponibilità al lavoro a turni, domeniche e festivi compresi. Tedesco B2.',
      requirements: index === 4 ? 'Deutsch B2.' : undefined,
      crawledAt: dates(-1),
      postedDate: dates(-1),
    }));
    const last = weekendJobs[4];
    const selectJobs = (scenario: Array<ReturnType<typeof job> & { expiredAt?: string }>) => dedupeListingInventoryById([
      ...scenario,
      weekendJobs[0],
      job({ ...last, id: 'outside-ti', canton: 'GR', location: 'Chur' }),
      job({ id: 'weekday-only', slug: 'weekday-only', description: 'Orari di lavoro: da lunedì a venerdì, sabato escluso.' }),
    ].filter((listing) => activeJobDetailInventoryExclusionReason(listing) === null));
    const options = {
      locale: 'it' as const,
      now,
      localizedSlug: (item: Record<string, unknown>) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    };

    const active = selectJobs(weekendJobs);
    const weekend = buildJobIntentLandingModel({ ...options, jobs: active, intentKey: 'weekend' });
    const german = buildJobIntentLandingModel({ ...options, jobs: active, intentKey: 'german-speaking' });
    expect(countJobIntentLandingMatches(active, 'weekend')).toBe(5);
    expect(weekend.totalJobs).toBe(5);
    expect(weekend.feed.jobs.map(({ id }) => id).sort()).toEqual(weekendJobs.map(({ slug }) => slug));
    expect(weekend.relatedLinks).toEqual([expect.objectContaining({
      href: 'https://frontaliereticino.ch/cerca-lavoro-ticino/lavoro-tedesco-ticino/', count: 5,
    })]);
    expect(german.relatedLinks).toEqual([expect.objectContaining({
      href: 'https://frontaliereticino.ch/cerca-lavoro-ticino/lavoro-weekend-ticino/', count: 5,
    })]);

    const belowFloor = selectJobs([...weekendJobs.slice(0, 4), { ...last, expiredAt: dates(-1) }]);
    expect(countJobIntentLandingMatches(belowFloor, 'weekend')).toBe(4);
    expect(buildJobIntentLandingModel({ ...options, jobs: belowFloor, intentKey: 'german-speaking' }).relatedLinks).toEqual([]);
  });

});
