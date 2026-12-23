import { describe, expect, it } from 'vitest';
import { expiredCrossLocaleAliasTarget, mayNeedCrossLocaleAlias } from '../build-plugins/shared/expiredCrossLocaleAlias';

const english = 'recycling-worker-example-lausanne';
const french = 'collaborateur-dechetterie-example-lausanne';
const wrongSection = `/fr/trouver-emploi-tessin/${english}/`;
const archive = {
  slug: 'addetto-ecocentro-example-lausanne',
  slugByLocale: { it: 'addetto-ecocentro-example-lausanne', en: english, de: 'recyclist-example-lausanne', fr: french },
  previousSlugs: [french],
  title: 'Collaborateur déchetterie',
  company: 'Example',
  location: 'Lausanne',
  canton: 'VD',
};
const target = (row: typeof archive, slug = english, locale: 'it' | 'en' | 'de' | 'fr' = 'fr', registered = wrongSection) => ({
  target: expiredCrossLocaleAliasTarget(row, slug, locale, registered),
  candidate: mayNeedCrossLocaleAlias(row, slug, (asked) => (asked === locale ? registered : undefined)),
});

describe('slug of one language registered under another in a wrong canton', () => {
  it('resolves to the page of the same posting in the requested language', () => {
    expect(target(archive)).toEqual({ target: `/fr/trouver-emploi-vaud/${french}/`, candidate: true });
    expect(target(archive, english, 'it', `/cerca-lavoro-ticino/${english}/`))
      .toEqual({ target: '/cerca-lavoro-vaud/addetto-ecocentro-example-lausanne/', candidate: true });
  });

  it.each([
    ['the registry already names the right section', archive, english, 'fr', `/fr/trouver-emploi-vaud/${english}/`],
    ['the registry path ends in another slug', archive, english, 'fr', `/fr/trouver-emploi-tessin/${french}/`],
    ['the slug belongs to no language of the record', archive, 'other-role-example-lausanne', 'fr', '/fr/trouver-emploi-tessin/other-role-example-lausanne/'],
    ['the record used the slug in that language too', { ...archive, previousSlugs: [english] }, english, 'fr', wrongSection],
    ['the record has no slug of its own in that language', { ...archive, slugByLocale: { en: english } as typeof archive.slugByLocale }, english, 'fr', wrongSection],
  ] as const)('does nothing when %s', (_reason, row, slug, locale, registered) => {
    expect(target(row as typeof archive, slug, locale, registered)).toEqual({ target: null, candidate: false });
  });

  it('refuses a destination whose town contradicts the recorded canton', () => {
    expect(target({ ...archive, canton: 'ZH' }).target).toBeNull();
    expect(target({ ...archive, location: 'Alzenau', canton: 'SG' }).target).toBeNull();
  });
});
