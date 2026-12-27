import { describe, expect, it } from 'vitest';
import { createPreviousJobAliasOwnership } from '../build-plugins/shared/previousJobAliasOwnership';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { buildActiveJobBridgePathPlan, emitActiveJobCanonAliases } from '../build-plugins/shared/jobCanonBridgePaths';

// A posting closed and republished under a new id keeps the old address in the
// lists of both copies. The archived copy used to block the redirect for both,
// which left the address on the canton listing.
const old = 'fornello-clinique-exemple';
const copy = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  url: `https://jobs.example.ch/job/74400016822${id}`,
  title: 'Cuisinier(ère)',
  company: 'Clinique Exemple',
  companyKey: 'clinique-exemple',
  location: 'Genève',
  canton: 'GE',
  slug: `${old}-${id}`,
  slugByLocale: { de: `koch-clinique-exemple-${id}` },
  previousSlugsByLocale: { de: [old] },
  ...extra,
});
const active = copy('8743329');
const admitted = (archived: Array<Record<string, unknown>>, open: Array<Record<string, unknown>> = [active]): boolean => {
  const ownership = createPreviousJobAliasOwnership(new Set([old]), undefined, new Set(), new Set(), open);
  const job = open[0];
  for (const record of archived) ownership.observeArchive(record as never, old);
  return ownership.admitRendered('de', 'GE', old, job as never);
};

describe('old address claimed by an archived copy of the same advertisement', () => {
  it('follows the republished posting', () => {
    expect(admitted([copy('8228829', { title: 'Cuisinier (ère)' })])).toBe(true);
  });

  it.each([
    ['another role', { title: 'Infirmier(ère)' }],
    ['another town', { location: 'Carouge' }],
    ['another employer', { companyKey: 'autre-clinique' }],
    ['an unreadable title', { title: '-' }],
  ])('stays with the archive for %s', (_name, extra) => {
    expect(admitted([copy('8228829', extra)])).toBe(false);
  });

  it('stays unredirected when one of the archived claimants is something else', () => {
    expect(admitted([copy('8228829'), copy('7000001', { title: 'Infirmier(ère)' })])).toBe(false);
  });

  it('blocks a moved same-identity alias from the native and Worker routes across cantons', () => {
    const standing = copy('8228829', { canton: 'ZH', location: 'Dietlikon', slugByLocale: { de: old } });
    const moved = copy('8228829', { canton: 'AG', location: 'Untersiggenthal' });
    const ownership = createPreviousJobAliasOwnership(new Set([old]), undefined, new Set(), new Set(), [moved]);
    ownership.observeArchive(standing as never, old);
    const target = buildCanonicalJobDetailPath('de', 'AG', moved.slugByLocale.de);

    expect(ownership.admitRendered('de', 'AG', old, moved as never)).toBe(false);
    expect(ownership.admitWorkerDestination('de', old, target)).toBe(false);
    expect(ownership.admitCrossLocaleDestination('de', old, target)).toBe(false);
  });

  it('blocks a moved same-identity cross-locale alias when only another locale carries the old slug', () => {
    const standing = copy('8228829', {
      canton: 'ZH', location: 'Dietlikon',
      slugByLocale: { de: old }, previousSlugsByLocale: {},
    });
    const moved = copy('8228829', {
      canton: 'AG', location: 'Untersiggenthal',
      slugByLocale: { de: 'current-de', en: 'current-en' },
      previousSlugsByLocale: { en: [old] },
    });
    const target = buildCanonicalJobDetailPath('de', 'AG', 'current-de');
    const makeOwnership = () => {
      const ownership = createPreviousJobAliasOwnership(new Set([old]), undefined, new Set(), new Set(), [moved]);
      ownership.observeArchive(standing as never, old);
      ownership.observeCrossLocaleTargets([moved as never], (route) => route === target);
      return ownership;
    };

    const renderedOwnership = makeOwnership();
    expect(renderedOwnership.admitCrossLocaleDestination('de', old, target)).toBe(true);
    const rendered = buildActiveJobBridgePathPlan([moved as never], {
      winners: {},
      reservedHubSlugs: new Set(),
      admitPreviousJobAlias: renderedOwnership.admitRendered,
      admitsHistoricalAlias: () => true,
    });
    expect(rendered.bridgePaths.some((bridge) =>
      bridge.kind === 'crossLocale' && bridge.locale === 'de' && bridge.slug === old,
    )).toBe(false);

    const workerOwnership = makeOwnership();
    expect(workerOwnership.admitCrossLocaleDestination('de', old, target)).toBe(true);
    const aliases = new Map<string, string>();
    emitActiveJobCanonAliases([moved as never], {
      winners: {},
      reservedHubSlugs: new Set(),
      entryForSlug: () => undefined,
      // This is the callback the production Worker receives from buildSignals.
      admitPreviousJobAlias: workerOwnership.admitWorker,
      admitCrossLocaleDestination: workerOwnership.admitCrossLocaleDestination,
      emitAlias: (slug, locale, destination) => aliases.set(`${locale}:${slug}`, destination),
    });
    expect(aliases.has(`de:${old}`)).toBe(false);
  });

  it.each([
    ['as its localized slug', { slugByLocale: { de: old } }],
    ['with no localized slug to tell', { slugByLocale: {}, slug: old }],
  ])('stays where the closed copy still has its page, %s', (_name, extra) => {
    expect(admitted([copy('8228829', extra)])).toBe(false);
  });

  it('stays unredirected while two open postings carry the advertisement', () => {
    expect(admitted([copy('8228829')], [active, copy('8743330')])).toBe(false);
  });

  it('publishes the redirect for the destination it admitted', () => {
    const ownership = createPreviousJobAliasOwnership(new Set([old]));
    ownership.observeArchive(copy('8228829') as never, old);
    ownership.admitRendered('de', 'GE', old, active as never);
    const target = buildCanonicalJobDetailPath('de', 'GE', active.slugByLocale.de);
    expect(ownership.admitWorkerDestination('de', old, target)).toBe(true);
    expect(ownership.admitWorker('de', 'GE', old, active as never)).toBe(true);
  });
});
