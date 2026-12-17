import { describe, expect, it } from 'vitest';

import { GENERIC_TITLE_WORDS, namesAJob, shortJobRole } from '../scripts/lib/social-explainer-speech.mjs';
import { describeJob } from '../scripts/lib/social-explainer-script-job.mjs';

describe('a job title that names no job is not a role', () => {
  // The ad of the first real run: «Concorso generale permanente 2026», Ente Case Anziani Mendrisiotto, Mendrisio.
  // The countdown said «Primo: permanente 2026, a Mendrisio». One rule, no exception for that ad.
  const notRoles = [
    'Concorso generale permanente 2026',
    'Concorso permanente 2026',
    'Permanente 2026',
    'Posto fisso',
    'Offerta di lavoro',
    'Offerta di lavoro - Fisioterapia/Ergoterapia',
    'Lavoro a tempo parziale - Commissione nella cella frigorifera (2 turni a settimana)',
    'Temporaneo/a presso il Servizio clienti internazionale FR/DE (t) 80-100%',
    'Interno',
    'Posizione dell\'università',
    'Anno nuovo, avventura nuova! Cerco talento linguistico con cuore e spirito di squadra',
    '2026',
    'Nuova posizione 100% (m/f/d)',
  ];
  for (const title of notRoles) {
    it(`skips «${title}»`, () => {
      expect(shortJobRole(title)).toBeNull();
    });
  }

  const roles: Array<[string, string]> = [
    ['Operatore di produzione', 'operatore di produzione'],
    ['Docente permanente 2026', 'docente permanente 2026'],
    ['Infermiere / infermiera 80-100%', 'infermiere o infermiera'],
    ['Cuoco', 'cuoco'],
    ['Autista categoria C 100% (m/f/d)', 'autista categoria C'],
    ['Aiuto cuoco', 'aiuto cuoco'],
    ['Chef de partie', 'chef de partie'],
    ['1° MRT al 100%', '1° MRT'],
    ['Magazziniere', 'magazziniere'],
    ['Impiegata amministrativa a tempo pieno', 'impiegata amministrativa a tempo pieno'],
  ];
  for (const [title, role] of roles) {
    it(`keeps «${title}»`, () => {
      expect(shortJobRole(title)?.role).toBe(role);
    });
  }

  it('the rule is the one test «what is left after the generic words, the years and the place»', () => {
    expect(namesAJob('permanente 2026')).toBe(false);
    expect(namesAJob('docente permanente 2026')).toBe(true);
    expect(namesAJob('MRT')).toBe(true); // an acronym of capitals is a trade
    expect(namesAJob('lavoro a Mendrisio', 'Mendrisio')).toBe(false);
    expect(namesAJob('addetto Mendrisio', 'Mendrisio')).toBe(true);
    expect(GENERIC_TITLE_WORDS.has('permanente')).toBe(true);
    expect(GENERIC_TITLE_WORDS.has('docente')).toBe(false);
  });

  it('the option that switches the rule off exists only to measure what it drops', () => {
    expect(shortJobRole('Concorso generale permanente 2026', { requireTrade: false })?.role).toBe('permanente 2026');
  });

  it('describeJob passes the rule through: such an ad never reaches the podium', () => {
    const pick = { slug: 'ecam-1', path: '/lavoro-ticino/ecam-1', views: 90 };
    expect(describeJob(pick, { title: 'Concorso generale permanente 2026', company: 'Ente Case Anziani Mendrisiotto (ECAM)', addressLocality: 'Mendrisio' })).toBeNull();
    expect(describeJob(pick, { title: 'Infermiere diplomato', company: 'Ente Case Anziani Mendrisiotto (ECAM)', addressLocality: 'Mendrisio' })).toMatchObject({ slug: 'ecam-1' });
  });
});
