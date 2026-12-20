import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  createSmnClinicParser,
  normalizeClinicLabel,
  extractPostingDepartmentLabels,
  classifyZeroMatchRun,
  fetchOutcomeForZeroMatch,
  buildSmnClinicFetchResult,
  buildSmnClinicDescriptionFields,
  suggestDirectoryLabels,
} from '../scripts/lib/smn-clinic-job-parser.mjs';
import {
  matchesHopitalDeMoutierPosting,
} from '../scripts/lib/hopital-de-moutier-job-parser.mjs';
import {
  matchesKlinikSiloahPosting,
} from '../scripts/lib/klinik-siloah-job-parser.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Clinic matching consumes the hospital label on the official unfiltered
 * Swiss Medical Network board card. It does not read ATS metadata.
 */

function posting(overrides: Record<string, unknown> = {}) {
  return {
    id: '744000136408530',
    title: 'Chef de clinique en Pédopsychiatrie',
    location: 'Moutier',
    hospital: 'Hôpital de Moutier',
    ...overrides,
  };
}

describe('normalizeClinicLabel', () => {
  it('lowercases and strips diacritics', () => {
    expect(normalizeClinicLabel('Hôpital de Moutier')).toBe('hopital de moutier');
    expect(normalizeClinicLabel('Clinique de Valère')).toBe('clinique de valere');
  });

  it('collapses punctuation and whitespace runs', () => {
    expect(normalizeClinicLabel('Clinique Générale-Beaulieu')).toBe('clinique generale beaulieu');
    expect(normalizeClinicLabel("  Réseau   de l'Arc ")).toBe('reseau de l arc');
  });

  it('handles empty/nullish input', () => {
    expect(normalizeClinicLabel('')).toBe('');
    expect(normalizeClinicLabel(undefined as unknown as string)).toBe('');
  });
});

describe('extractPostingDepartmentLabels', () => {
  it('reads only the exact public hospital label', () => {
    expect(extractPostingDepartmentLabels(posting())).toEqual(['hopital de moutier']);
  });

  it('does not infer ownership from API-shaped department or brand fields', () => {
    expect(extractPostingDepartmentLabels({
      department: { label: 'Privatklinik Siloah' },
      customField: [{ fieldLabel: 'Department', valueLabel: "Réseau de l'Arc" }],
    })).toEqual([]);
  });

  it('ignores other custom fields and missing data', () => {
    expect(extractPostingDepartmentLabels({ hospital: '', customField: [{ fieldLabel: 'Brands', valueLabel: 'X' }] })).toEqual([]);
    expect(extractPostingDepartmentLabels({})).toEqual([]);
    expect(extractPostingDepartmentLabels(undefined as unknown as object)).toEqual([]);
  });
});

describe('createSmnClinicParser — matchesClinicPosting', () => {
  const parser = createSmnClinicParser({
    companyKey: 'test-clinic',
    companyName: 'Clinique Générale-Beaulieu',
    clinicCode: 'CGB',
    defaultCanton: 'GE',
    defaultCity: 'Genève',
    defaultPostalCode: '1206',
  });

  it('matches by public hospital label, diacritic/punctuation-insensitive', () => {
    expect(parser.matchesClinicPosting(posting({
      hospital: 'Clinique Generale Beaulieu',
    }))).toBe(true);
  });

  it('ignores ATS metadata when the public hospital label differs', () => {
    expect(parser.matchesClinicPosting(posting({
      hospital: 'Something Else',
      customField: [{ fieldLabel: 'Department', valueLabel: 'Clinique Générale-Beaulieu' }],
    }))).toBe(false);
  });

  it('rejects other clinics and empty postings', () => {
    expect(parser.matchesClinicPosting(posting())).toBe(false); // Hôpital de Moutier
    expect(parser.matchesClinicPosting({})).toBe(false);
  });

  it('does not match Brands custom field values', () => {
    expect(parser.matchesClinicPosting(posting({
      hospital: 'Other',
      customField: [{ fieldLabel: 'Brands', valueLabel: 'Clinique Générale-Beaulieu' }],
    }))).toBe(false);
  });

  it('matches stored jobs only on exact normalized company key or company name', () => {
    expect(parser.isCompanyJob({ companyKey: 'test-clinic', company: 'Clinique Générale-Beaulieu' })).toBe(true);
    expect(parser.isCompanyJob({ company: 'Clinique Generale Beaulieu' })).toBe(true);
    expect(parser.isCompanyJob({ company: 'Clinique Générale-Beaulieu Radiologie' })).toBe(false);
    expect(parser.isCompanyJob({ companyKey: 'test-clinic-other', company: 'Clinique Générale-Beaulieu' })).toBe(false);
    expect(parser.isCompanyJob({ companyKey: 'test-clinic', company: 'Privatklinik Siloah' })).toBe(false);
  });
});

describe('Hôpital de Moutier clinic attribution (issue #3857)', () => {
  it('matches its own department', () => {
    expect(matchesHopitalDeMoutierPosting(posting())).toBe(true);
  });

  it("matches network department Réseau de l'Arc only in Moutier city", () => {
    const rdaMoutier = posting({
      hospital: "Réseau de l'Arc",
    });
    expect(matchesHopitalDeMoutierPosting(rdaMoutier)).toBe(true);
  });

  it("rejects Réseau de l'Arc postings in other cities (Saint-Imier, Biel, Bellelay)", () => {
    for (const city of ['Saint-Imier', 'Biel', 'Bellelay']) {
      const rdaElsewhere = posting({
        hospital: "Réseau de l'Arc",
        location: city,
      });
      expect(matchesHopitalDeMoutierPosting(rdaElsewhere)).toBe(false);
    }
  });

  it('rejects sister-clinic departments even in Moutier context', () => {
    expect(matchesHopitalDeMoutierPosting(posting({
      hospital: 'Medizinisches Zentrum Biel',
    }))).toBe(false);
  });
});

describe('Privatklinik Siloah clinic attribution (issue #3859)', () => {
  it('matches only its own department', () => {
    expect(matchesKlinikSiloahPosting(posting({
      hospital: 'Privatklinik Siloah',
      location: 'Gümligen',
    }))).toBe(true);
  });

  it('rejects the Siloah sister units (distinct departments)', () => {
    for (const label of ['Ärztezentrum Siloah Liebefeld', 'Ärztezentrum Siloah Murten']) {
      expect(matchesKlinikSiloahPosting(posting({
        hospital: label,
        location: 'Liebefeld',
      }))).toBe(false);
    }
  });

  it('rejects unrelated clinics', () => {
    expect(matchesKlinikSiloahPosting(posting())).toBe(false);
  });
});

/**
 * Issue #7320: a clinic with no current openings and a renamed ATS department
 * look identical in the postings payload — the configured label is absent in
 * both cases. Only the tenant department directory tells them apart.
 */
describe('classifyZeroMatchRun (drift vs empty board, issue #7320)', () => {
  const targets = ['clinique de montchoisi'];

  it('reports "matched" when a configured label is in the payload, directory irrelevant', () => {
    expect(classifyZeroMatchRun({
      targets,
      seenLabels: new Set(['clinique de montchoisi', 'motionlab']),
      directoryLabels: null,
    })).toBe('matched');
  });

  it('reports "empty-board" when the department is still live in the directory', () => {
    expect(classifyZeroMatchRun({
      targets,
      seenLabels: new Set(['motionlab', 'swiss visio']),
      directoryLabels: new Set(['clinique de montchoisi', 'centre medical montchoisi']),
    })).toBe('empty-board');
  });

  it('reports "label-drift" only when the department is gone from the directory too', () => {
    expect(classifyZeroMatchRun({
      targets,
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['centre medical montchoisi', 'clinique de genolier']),
    })).toBe('label-drift');
  });

  it('reports "unverified" instead of guessing when the directory is unreachable', () => {
    expect(classifyZeroMatchRun({
      targets,
      seenLabels: new Set(['motionlab']),
      directoryLabels: null,
    })).toBe('unverified');
  });

  it('accepts a city-scoped label as payload evidence ("matched")', () => {
    expect(classifyZeroMatchRun({
      targets: ['hopital de moutier', 'reseau de l arc'],
      directoryTargets: ['hopital de moutier'],
      cityScopedTargets: ['reseau de l arc'],
      seenLabels: new Set(['reseau de l arc']),
      seenHomeCityLabels: new Set(['reseau de l arc']),
      directoryLabels: new Set(['reseau de l arc']),
    })).toBe('matched');
  });

  it('does not treat a city-scoped label seen outside the home city as a match', () => {
    expect(classifyZeroMatchRun({
      targets: ['hopital de moutier', 'reseau de l arc'],
      directoryTargets: ['hopital de moutier'],
      cityScopedTargets: ['reseau de l arc'],
      seenLabels: new Set(['reseau de l arc']),
      seenHomeCityLabels: new Set(),
      directoryLabels: new Set(['centre medical moutier']),
    })).toBe('label-drift');
  });

  it('ignores a city-scoped network brand in the DIRECTORY check (drift stays detectable)', () => {
    // "Réseau de l'Arc" is listed in the tenant directory whatever happens to
    // Moutier: counting it as evidence would permanently mute drift detection.
    expect(classifyZeroMatchRun({
      targets: ['hopital de moutier', 'reseau de l arc'],
      directoryTargets: ['hopital de moutier'],
      seenLabels: new Set(['clinique de genolier']),
      directoryLabels: new Set(['reseau de l arc']),
    })).toBe('label-drift');
  });

  it('still reports "empty-board" when the clinic\'s OWN label is in the directory', () => {
    expect(classifyZeroMatchRun({
      targets: ['hopital de moutier', 'reseau de l arc'],
      directoryTargets: ['hopital de moutier'],
      seenLabels: new Set(['clinique de genolier']),
      directoryLabels: new Set(['reseau de l arc', 'hopital de moutier']),
    })).toBe('empty-board');
  });

  it('falls back to targets when directoryTargets is omitted', () => {
    expect(classifyZeroMatchRun({
      targets,
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['clinique de montchoisi']),
    })).toBe('empty-board');
  });

  it('treats an EMPTY directory as a non-observation, not as drift', () => {
    // assertJsonListShape warns and returns [] on an unexpected envelope, so an
    // empty directory cannot be told apart from a degraded fetch.
    expect(classifyZeroMatchRun({
      targets,
      directoryTargets: targets,
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(),
    })).toBe('unverified');
  });

  it('reports "unverified" when the clinic has no own label to check', () => {
    expect(classifyZeroMatchRun({
      targets: ['reseau de l arc'],
      directoryTargets: [],
      seenLabels: new Set(['clinique de genolier']),
      directoryLabels: new Set(['reseau de l arc']),
    })).toBe('unverified');
  });

  it('defaults to "unverified" on empty input rather than throwing', () => {
    expect(classifyZeroMatchRun()).toBe('unverified');
  });

  it('accepts hierarchical and suffixed directory labels at a token boundary', () => {
    expect(classifyZeroMatchRun({
      targets: ['clinique de montchoisi'],
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['clinique de montchoisi radiologie']),
    })).toBe('empty-board');
    expect(classifyZeroMatchRun({
      targets: ['clinique de valere'],
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['clinique de valere vs']),
    })).toBe('empty-board');
  });

  it('keeps a real rename as drift and does not accept a substring', () => {
    expect(classifyZeroMatchRun({
      targets: ['clinique de montchoisi'],
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['centre medical montchoisi']),
    })).toBe('label-drift');
    expect(classifyZeroMatchRun({
      targets: ['clinique de montchoisi'],
      seenLabels: new Set(['motionlab']),
      directoryLabels: new Set(['clinique de montchoisiradiologie']),
    })).toBe('label-drift');
  });
});

describe('suggestDirectoryLabels', () => {
  const directory = [
    { label: 'Centre Médical Montchoisi' },
    { label: 'Clinique de Genolier' },
    { label: 'MotionLab' },
  ];

  it('surfaces rename candidates sharing a significant word', () => {
    expect(suggestDirectoryLabels(['clinique de montchoisi'], directory))
      .toEqual(['Centre Médical Montchoisi', 'Clinique de Genolier']);
  });

  it('ignores short filler words', () => {
    expect(suggestDirectoryLabels(['de la'], directory)).toEqual([]);
  });

  it('returns an empty list on empty input', () => {
    expect(suggestDirectoryLabels([], directory)).toEqual([]);
    expect(suggestDirectoryLabels(['motionlab'])).toEqual([]);
  });
});

describe('fetchOutcomeForZeroMatch (slice lastFetchOutcome, issue #7897)', () => {
  it('reports a label drift as selector_miss', () => {
    // The verdict the crawler-health monitor could never reach on its own: a
    // drifted run and an idle board both publish `total: 0`, so the streak gate
    // waited three days and then still only said "returned 0 jobs".
    expect(fetchOutcomeForZeroMatch('label-drift')).toBe('selector_miss');
  });

  it('reports a genuinely empty board as ok', () => {
    // Fetch and parse both worked — the clinic simply has no openings. `ok`
    // says nothing about the count, so the existing gates keep owning the run.
    expect(fetchOutcomeForZeroMatch('empty-board')).toBe('ok');
    expect(fetchOutcomeForZeroMatch('matched')).toBe('ok');
  });

  it('omits the field when the directory could not be read', () => {
    // `unverified` means the run separated nothing. Emitting `ok` here would
    // assert a healthy parser on no evidence — the #7320 guess-from-absence,
    // pointing the other way. Absent is a different claim, and the monitor
    // reads it as "no verdict" and falls back to the pre-#7897 behaviour.
    expect(fetchOutcomeForZeroMatch('unverified')).toBeNull();
  });

  it('omits the field for an unknown verdict rather than inventing one', () => {
    expect(fetchOutcomeForZeroMatch(undefined as unknown as 'matched')).toBeNull();
  });
});

describe('buildSmnClinicFetchResult (metadata survives array transforms, issue #8069)', () => {
  it('keeps the verdict outside the jobs array', () => {
    const result = buildSmnClinicFetchResult([
      { id: 'job-1' },
      { id: 'job-2' },
    ], 'selector_miss');
    const filteredJobs = result.jobs.filter((job) => job.id === 'job-2');

    expect(filteredJobs).toEqual([{ id: 'job-2' }]);
    expect(result.fetchOutcome).toBe('selector_miss');
    expect(filteredJobs.fetchOutcome).toBeUndefined();
  });
});

describe('buildSmnClinicDescriptionFields (the posting text, never a substitute paragraph)', () => {
  it('keeps a short real posting instead of replacing it (the factory used to require 30 words)', () => {
    const fields = buildSmnClinicDescriptionFields(
      posting({ description: 'Nous recherchons un chef de clinique en pédopsychiatrie pour notre service ambulatoire.' }),
      { title: 'Chef de clinique en Pédopsychiatrie', defaultSourceLang: 'fr' },
    );
    expect(fields.description).toBe('Nous recherchons un chef de clinique en pédopsychiatrie pour notre service ambulatoire.');
    expect(fields.sourceLang).toBe('fr');
    expect(fields.descriptionByLocale).toEqual({ fr: fields.description });
  });

  it('gives a posting without text no description', () => {
    const fields = buildSmnClinicDescriptionFields(posting(), { title: 'Chef de clinique en Pédopsychiatrie', defaultSourceLang: 'fr' });
    expect(fields.description).toBe('');
    expect(JSON.stringify(fields)).not.toMatch(/Poste ouvert|Offene Stelle|Posizione aperta|premier groupe hospitalier/);
  });
});
