import { describe, expect, it } from 'vitest';

import { groupIdenticalListings } from '../services/jobListGrouping';

const excerpt = 'Per un nostro cliente cerchiamo un elettricista per la manutenzione e la risoluzione dei guasti su impianti industriali.';
const job = (id: string, company: string, extra: Record<string, unknown> = {}) => ({
  id, company, title: 'Elettricista', addressLocality: 'Zürich', descriptionPreview: excerpt, ...extra,
});

describe('identical listings', () => {
  it('lists one ad published by several agencies and names the others', () => {
    const { jobs, alsoFrom } = groupIdenticalListings([job('1', 'fachkraft.ch'), job('2', 'STA Personal'), job('3', 'Stellentreff'), job('4', 'STA Personal')]);
    expect(jobs.map((j) => j.id)).toEqual(['1']);
    expect(alsoFrom.get('1')).toEqual(['STA Personal', 'Stellentreff']);
  });

  it.each([
    ['another place', { addressLocality: 'Uster' }],
    ['another title', { title: 'Elettricista capo' }],
    ['another text', { descriptionPreview: `Ristorante cerca un cuoco. ${excerpt}` }],
    ['another declared salary', { salarySource: 'reported', salaryMin: 80000, salaryMax: 90000 }],
    ['no usable text', { descriptionPreview: 'Cerchiamo te.' }],
  ])('keeps apart %s', (_case, extra) => {
    expect(groupIdenticalListings([job('1', 'A'), job('2', 'B', extra)]).jobs).toHaveLength(2);
  });

  it('leaves a single publisher repeats alone', () => {
    const list = [job('1', 'Lonza'), job('2', 'Lonza')];
    expect(groupIdenticalListings(list).jobs).toBe(list);
  });
});
