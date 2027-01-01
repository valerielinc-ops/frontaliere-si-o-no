import { describe, expect, it } from 'vitest';
import { selectArtificialySourceUpserts } from '../scripts/update-artificialy-jobs.mjs';

const linkedinJob = (location: string) => ({
  title: 'AI Engineer',
  url: 'https://www.linkedin.com/jobs/view/4462149285/',
  location,
});

const jazzHrJob = (location?: string) => ({
  title: 'AI Engineer',
  url: 'https://artificialy.applytojob.com/apply/TAfs0WG3gS/AI-Engineer',
  location,
});

describe('Artificialy cross-source identity quarantine', () => {
  it('keeps a same-title posting when both sources prove different cities', () => {
    const existing = [linkedinJob('Lugano')];
    const discovered = [jazzHrJob('Zurich')];

    expect(selectArtificialySourceUpserts(existing, discovered)).toEqual({
      items: discovered,
      quarantined: 0,
    });
  });

  it('keeps same-title postings in the same normalized city quarantined', () => {
    const existing = [linkedinJob('Zürich, Switzerland')];
    const discovered = [jazzHrJob('Zurich')];

    expect(selectArtificialySourceUpserts(existing, discovered)).toEqual({
      items: [],
      quarantined: 1,
    });
  });

  it('keeps language aliases of the same city quarantined', () => {
    const existing = [linkedinJob('Geneva')];
    const discovered = [jazzHrJob('Genève')];

    expect(selectArtificialySourceUpserts(existing, discovered)).toEqual({
      items: [],
      quarantined: 1,
    });
  });

  it('does not use an absent, country-only or multi-city location to disambiguate', () => {
    const existing = [linkedinJob('Lugano')];

    for (const location of [undefined, 'Switzerland', 'Geneva or Lausanne', 'Zurich and Basel']) {
      const discovered = [jazzHrJob(location)];
      expect(selectArtificialySourceUpserts(existing, discovered)).toEqual({
        items: [],
        quarantined: 1,
      });
    }
  });
});
