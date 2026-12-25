import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  captureJobCanonActiveOwners,
  jobCanonOwnerHandoff,
  bindJobCanonActiveOwnerAdmission,
  loadJobCanonSourceOwners,
} from '../build-plugins/shared/jobCanonActiveOwners';
import {
  buildActiveJobBridgePathPlan,
  emitActiveJobCanonAliases,
  planActiveJobCanonAliases,
} from '../build-plugins/shared/jobCanonBridgePaths';
import { jobCanonRedirectMapPlugin } from '../build-plugins/jobCanonRedirectMapPlugin';
import { setJobCanonOrderingFields } from '../build-plugins/shared/jobCanonInputs';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { buildJobPagesManifest, JOB_PAGES_MANIFEST_FILE } from '../build-plugins/shared/jobPagesManifest.mjs';
import {
  _resetJobsSeoPagesSignalForTests,
  registerJobsSeoPagesProducer,
  resolveJobsSeoPagesFlushed,
} from '../build-plugins/shared/buildSignals';
import { jobCanonV2ShardKey } from '../services/jobSlugShards';
import { makeKey as winnerKey, type WinnersFile } from '../services/previousSlugWinners';

vi.mock('../build-plugins/jobsSeoPagesPlugin', () => ({
  buildReservedHubSlugs: () => new Set<string>(),
  compareActiveJobsByStableOrder: () => 0,
}));

const loadJobCanonActiveOwnerAdmission = (
  root: string, slugMap: string, served: (route: string) => boolean, env: NodeJS.ProcessEnv,
) => bindJobCanonActiveOwnerAdmission(loadJobCanonSourceOwners(root, env), root, slugMap, served);

const sourceSha = 'a'.repeat(40);
const sliceTree = 'b'.repeat(40);
const generation = '123456789';
const old = 'old-posting';
const current = 'current-posting';
const fullPath = buildCanonicalJobDetailPath('de', 'BE', old);
const destination = buildCanonicalJobDetailPath('de', 'BE', current);
const original = { id: 'original-01', url: 'https://ats.example/job/Orig-title/1420504833/', canton: 'BE', slugByLocale: { de: old } };
const active = {
  id: 'rival-01',
  url: 'https://ats.example/job/Rival-title/1382572533/',
  canton: 'BE',
  slug: 'current-posting-it',
  slugByLocale: { de: current },
  previousSlugsByLocale: { de: [old] },
};
const roots: string[] = [];
const previousEnv = { ...process.env };

function setup(raw: unknown[] = [original], targets = [active]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-owner-'));
  roots.push(root);
  const slice = path.join(root, 'source.json');
  const slugmap = path.join(root, 'dist/data/jobs-slug-map.json');
  fs.mkdirSync(path.dirname(slugmap), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(slice, JSON.stringify(raw));
  fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(targets));
  fs.writeFileSync(slugmap, JSON.stringify(targets));
  const prepared = captureJobCanonActiveOwners([slice], sourceSha, generation, sliceTree);
  fs.writeFileSync(path.join(root, jobCanonOwnerHandoff), prepared);
  const env = {
    GITHUB_SHA: sourceSha,
    DEPLOY_BUILD_ID: generation,
    JOB_CANON_ACTIVE_OWNER_REQUIRED: '1',
    JOB_CANON_ACTIVE_OWNER_SHA256: createHash('sha256').update(prepared).digest('hex'),
  };
  return { root, slugmap, env };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  for (const key of ['BUILD_LOCALE', 'GITHUB_SHA', 'DEPLOY_BUILD_ID',
    'JOB_CANON_ACTIVE_OWNER_REQUIRED', 'JOB_CANON_ACTIVE_OWNER_SHA256']) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
  _resetJobsSeoPagesSignalForTests();
});

describe('pre-prep canonical owners', () => {
  it.each([
    ['BL', 'BASILEA', 'kochin-koch-confederazione-liestal', 'confederazione-ticino-782506e883f0'],
    ['AR', 'APPENZELLO', 'protected-appenzell', 'appenzell-example'],
  ])('round-trips %s through canonical scope %s', (member, group, previousLeaf, id) => {
    const source = { ...original, id, canton: member, slugByLocale: { de: previousLeaf } };
    const final = { ...active, id, url: source.url, canton: group };
    const canonical = buildCanonicalJobDetailPath('de', group, current);
    const { root, slugmap, env } = setup([source, { ...source, canton: group }], [final]);
    const owners = loadJobCanonSourceOwners(root, env)!;
    expect(owners.forPath(buildCanonicalJobDetailPath('de', group, previousLeaf))).toBeTruthy();
    expect(bindJobCanonActiveOwnerAdmission(owners, root, slugmap, (route) => route === canonical)!
      ('de', previousLeaf, canonical)).toBe(true);
  });

  it('refuses unknown and noncanonical scope claims even with a matching digest', () => {
    const unresolved = ['ZZ', 'Appen', 'Lucer', 'Walli', ' '].map((canton, index) => ({
      ...original, canton, location: 'Bern', slugByLocale: { de: `unresolved-location-${index}` },
    }));
    const { root, slugmap, env } = setup([original, ...unresolved],
      [{ ...active, id: original.id, url: original.url, canton: 'Lucer' }]);
    const owners = loadJobCanonSourceOwners(root, env)!;
    for (const row of unresolved) expect(owners.forAlias('de', row.slugByLocale.de)).toBeUndefined();
    expect(bindJobCanonActiveOwnerAdmission(owners, root, slugmap, () => true)!
      ('de', old, buildCanonicalJobDetailPath('de', 'LU', current))).toBe(false);
    const file = path.join(root, jobCanonOwnerHandoff);
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const invalid of ['ZZ', 'CH', 'BL', 'BASILEA-OTHER']) {
      snapshot.claims[0][0] = invalid;
      const bytes = JSON.stringify(snapshot);
      fs.writeFileSync(file, bytes);
      expect(() => loadJobCanonSourceOwners(root, {
        ...env, JOB_CANON_ACTIVE_OWNER_SHA256: createHash('sha256').update(bytes).digest('hex'),
      })).toThrow(/invalid owner claim scope/);
    }
  });

  it('denies competing ATS, preserves unrelated exact physical routes and ordinary history', () => {
    const { root, slugmap, env } = setup();
    const admit = loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!;
    expect(admit('de', old, destination)).toBe(false);
    expect(admit('de', old, destination, fullPath)).toBe(false);
    expect(admit('de', old, destination, buildCanonicalJobDetailPath('de', 'ZH', old))).toBe(true);
    expect(admit('fr', old, destination)).toBe(true);
    expect(admit('de', 'an-unclaimed-historic-leaf', destination)).toBe(true);
    const bridges = buildActiveJobBridgePathPlan([active], {
      winners: {}, reservedHubSlugs: new Set(), admitsHistoricalAlias: admit,
    });
    expect(bridges.bridgePaths.some((bridge) => bridge.path === fullPath)).toBe(false);
    expect(bridges.bridgePaths.some((bridge) => bridge.path === buildCanonicalJobDetailPath('de', 'TI', old))).toBe(true);
    expect(planActiveJobCanonAliases(bridges, () => undefined, undefined, admit).aliases)
      .not.toContainEqual(expect.objectContaining({ slug: old, locale: 'de' }));
  });

  it('preserves a proven same-owner, served continuation and denies unknown or ambiguous identity', () => {
    const same = { ...active, id: original.id, url: original.url };
    const positive = setup([original], [same]);
    expect(loadJobCanonActiveOwnerAdmission(positive.root, positive.slugmap, () => true, positive.env)!
      ('de', old, destination)).toBe(true);
    expect(loadJobCanonActiveOwnerAdmission(positive.root, positive.slugmap, () => false, positive.env)!
      ('de', old, destination)).toBe(false);
    const duplicate = setup([original, { ...original, id: 'other-owner' }], [same]);
    expect(loadJobCanonActiveOwnerAdmission(duplicate.root, duplicate.slugmap, () => true, duplicate.env)!
      ('de', old, destination)).toBe(false);
    const changed = setup([original], [{ ...same, url: original.url.toLowerCase() }]);
    expect(loadJobCanonActiveOwnerAdmission(changed.root, changed.slugmap, () => true, changed.env)!
      ('de', old, destination)).toBe(false);
  });

  it('keeps a retired declaration, a previous alias and unresolved canton out of the canonical claim set', () => {
    const { root, slugmap, env } = setup([
      { ...original, expired: true },
      { ...original, canton: 'ZZ' },
      { ...original, slugByLocale: { en: old }, previousSlugsByLocale: { de: [old] } },
    ]);
    const admit = loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!;
    expect(admit('de', old, destination)).toBe(true);
    expect(admit('en', old, destination)).toBe(false);
  });

  it('holds exact unknown owners and protects early full-content bridge paths', () => {
    const known = setup();
    const knownOwners = loadJobCanonSourceOwners(known.root, known.env)!;
    expect(knownOwners.admitsPhysicalBridge(fullPath, active)).toBe(false);
    expect(knownOwners.admitsPhysicalBridge(fullPath, original)).toBe(true);
    expect(knownOwners.admitsPhysicalBridge(buildCanonicalJobDetailPath('de', 'TI', old), active)).toBe(true);
    const unknown = setup([{ ...original, url: null }], [{ ...active, id: original.id, url: original.url }]);
    const unknownOwners = loadJobCanonSourceOwners(unknown.root, unknown.env)!;
    expect(unknownOwners.admitsPhysicalBridge(fullPath, original)).toBe(false);
    expect(loadJobCanonActiveOwnerAdmission(unknown.root, unknown.slugmap, () => true, unknown.env)!
      ('de', old, destination)).toBe(false);
  });

  it('keeps the previous slug of a record that prep renamed when its URL names no single posting', () => {
    // A PDF vacancy notice: the slice holds the broken slug, prep publishes a clean one.
    const url = 'https://careers.example/dam/open-positions/platform%20assistant.pdf';
    const broken = 'platform-object-object-assistant';
    const source = { id: 'careers-pdf-01', url, canton: 'BE', slug: broken, slugByLocale: { it: broken },
      title: 'Platform Assistant' };
    const slugByLocale = { it: 'platform-assistant', en: 'platform-assistant-en',
      de: 'platform-assistent', fr: 'assistant-plateforme' };
    const previousSlugsByLocale = { it: [broken], en: [broken], de: [broken], fr: [broken] };
    const final = { ...source, slug: slugByLocale.it, slugByLocale, previousSlugsByLocale };
    const { root, slugmap, env } = setup([source], [final]);
    const admit = loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!;
    const bridges = buildActiveJobBridgePathPlan([final], {
      winners: {}, reservedHubSlugs: new Set(), admitsHistoricalAlias: admit,
    });
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(bridges.bridgePaths).toContainEqual(expect.objectContaining({
        path: buildCanonicalJobDetailPath(locale, 'BE', broken),
        targetPath: buildCanonicalJobDetailPath(locale, 'BE', slugByLocale[locale]),
        kind: 'previousSlug',
      }));
    }
    // Redirects only: no physical copy is claimed on this weaker identity.
    expect(loadJobCanonSourceOwners(root, env)!
      .admitsPhysicalBridge(buildCanonicalJobDetailPath('de', 'BE', broken), final)).toBe(false);
    // The same careers URL under another id proves nothing: the route stays held.
    const rival = setup([source], [{ ...final, id: 'careers-pdf-02' }]);
    expect(loadJobCanonActiveOwnerAdmission(rival.root, rival.slugmap, () => true, rival.env)!
      ('de', broken, buildCanonicalJobDetailPath('de', 'BE', slugByLocale.de),
        buildCanonicalJobDetailPath('de', 'BE', broken))).toBe(false);
  });

  it.each([
    ['another trade on the same careers page', 'infermiere-di-reparto-acme-bern', 'Contabile', false],
    ['the same trade renamed', 'infermiere-di-reparto-acme-bern', 'Infermiere di reparto', true],
    ['a repaired placeholder slug', 'website-object-object-digital-platforms-assistant-lakeside-con-possibilita-di-lavoro',
      'Website & Digital Platforms Assistant', true],
    ['related trades that open with the same letters', 'verkaufer-acme-bern', 'Verkaufsberater', true],
    ['an advert word shared with the title', 'stellenangebot-acme-bern', 'Stellenangebot Elektriker', false],
    ['only advert words', 'offerta-lavoro-collaboratore-bern', 'Offerta di lavoro: collaboratore contabile', false],
    ['nothing left after place and markers', 'bern-100-m-w-d', 'Elektriker Bern (m/w/d)', false],
    ['another trade behind shared advert words', 'job-offer-electrician-bern', 'Job offer: plumber', false],
  ])('asks the old slug of a postingless URL to name the current role: %s', (_name, previous, title, admitted) => {
    const source = { id: 'careers-page-01', url: 'https://careers.example/jobs/open-position.pdf', canton: 'BE',
      slug: previous, slugByLocale: { de: previous } };
    const final = { ...source, title, titleByLocale: { de: title }, slugByLocale: { de: current },
      company: previous.includes('lakeside') ? 'Lakeside Film Festival' : 'Acme',
      location: previous.includes('lakeside') ? 'Lakeside (con possibilità di lavoro parziale da remoto)' : 'Bern',
      previousSlugsByLocale: { de: [previous] } };
    const { root, slugmap, env } = setup([source], [final]);
    expect(loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!(
      'de', previous, destination, buildCanonicalJobDetailPath('de', 'BE', previous),
    )).toBe(admitted);
  });

  it.each([
    ['the same posting listed twice', 'Infermiere di reparto', true],
    ['two different postings', 'Contabile', false],
  ])('refuses a repeated id on a postingless URL unless both rows are one posting: %s', (_name, second, admitted) => {
    const previous = 'infermiere-di-reparto-acme-bern';
    const source = { id: 'careers-page-02', url: 'https://careers.example/jobs/open-position.pdf', canton: 'BE',
      slug: previous, slugByLocale: { de: previous } };
    const row = (title: string) => ({ ...source, title, titleByLocale: { de: title }, slugByLocale: { de: current },
      company: 'Acme', location: 'Bern', previousSlugsByLocale: { de: [previous] } });
    // The row naming the role comes last: its words alone would admit the slug.
    const { root, slugmap, env } = setup([source], [row(second), row('Infermiere di reparto')]);
    expect(loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!(
      'de', previous, destination, buildCanonicalJobDetailPath('de', 'BE', previous),
    )).toBe(admitted);
  });

  it('redirects the master-slug address of a record whose URL names no single posting', () => {
    const job = { id: 'careers-pdf-03', url: 'https://careers.example/dam/open-positions/notice.pdf',
      canton: 'BE', slug: 'platform-assistant', slugByLocale: { de: 'platform-assistent' },
      title: 'Platform Assistant', previousSlugsByLocale: { de: [] as string[] } };
    const { root, slugmap, env } = setup([job], [job]);
    const admit = loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!;
    const emitted: string[] = [];
    emitActiveJobCanonAliases([job], {
      winners: {}, reservedHubSlugs: new Set(), entryForSlug: () => undefined,
      admitsEarlyBridge: admit, admitDestination: admit,
      emitAlias: (slug, locale) => { if (slug === job.slug) emitted.push(locale); },
    });
    expect(emitted).toContain('de');
  });

  it('claims locale fallbacks and master bridges by exact identity while leaving verified history bridges live', () => {
    const masterBridgeJob = {
      ...original,
      slug: 'master-bridge-posting',
      slugByLocale: { de: 'localized-bridge-posting' },
    };
    const bridgePath = buildCanonicalJobDetailPath('de', 'BE', masterBridgeJob.slug);
    const bridgeFixture = setup([masterBridgeJob]);
    const bridgeOwners = loadJobCanonActiveOwnerAdmission(
      bridgeFixture.root, bridgeFixture.slugmap, () => true, bridgeFixture.env,
    )!;
    const sourceOwners = loadJobCanonSourceOwners(bridgeFixture.root, bridgeFixture.env)!;
    const snapshot = JSON.parse(fs.readFileSync(path.join(bridgeFixture.root, jobCanonOwnerHandoff), 'utf8'));
    const bridgeClaim = snapshot.claims.find((claim: unknown[]) => (
      Array.isArray(claim) && (claim[3] as Record<string, string[]> | undefined)?.de?.includes(masterBridgeJob.slug)
    ));
    expect(snapshot.schema).toBe('job-canon-preprep-active-owners-v2');
    expect((bridgeClaim?.[3] as Record<string, string[]> | undefined)?.de)
      .toEqual(expect.arrayContaining(['localized-bridge-posting', masterBridgeJob.slug]));
    expect(sourceOwners.forPath(bridgePath)).toBeTruthy();
    expect(sourceOwners.admitsPhysicalBridge(bridgePath, masterBridgeJob)).toBe(true);
    expect(sourceOwners.admitsPhysicalBridge(bridgePath, active)).toBe(false);
    expect(sourceOwners.matchesArchive(bridgePath, { ...masterBridgeJob, expiredAt: '2026-12-01T00:00:00.000Z' })).toBe(true);
    expect(sourceOwners.matchesArchive(bridgePath, active)).toBe(false);
    expect(bridgeOwners('de', masterBridgeJob.slug, destination, bridgePath)).toBe(false);

    const fallbackJob = { ...original, slug: 'fallback-master-posting', slugByLocale: { de: '   ' } };
    const fallbackPath = buildCanonicalJobDetailPath('de', 'BE', fallbackJob.slug);
    const fallbackFixture = setup([fallbackJob]);
    const fallbackOwners = loadJobCanonSourceOwners(fallbackFixture.root, fallbackFixture.env)!;
    expect(fallbackOwners.forPath(fallbackPath)).toBeTruthy();
    expect(fallbackOwners.admitsPhysicalBridge(fallbackPath, fallbackJob)).toBe(true);

    const unknownJob = { ...fallbackJob, url: null };
    const unknownFixture = setup([unknownJob]);
    const unknownOwners = loadJobCanonSourceOwners(unknownFixture.root, unknownFixture.env)!;
    expect(unknownOwners.forPath(fallbackPath)).toBeNull();
    expect(unknownOwners.admitsPhysicalBridge(fallbackPath, fallbackJob)).toBe(false);

    const unknownBridgeJob = {
      ...original,
      url: null,
      slug: 'unknown-master-bridge',
      slugByLocale: { de: 'unknown-localized-route' },
    };
    const unknownBridgePath = buildCanonicalJobDetailPath('de', 'BE', unknownBridgeJob.slug);
    const unknownBridgeFixture = setup([unknownBridgeJob]);
    const unknownBridgeOwners = loadJobCanonSourceOwners(unknownBridgeFixture.root, unknownBridgeFixture.env)!;
    const unknownBridgeSnapshot = JSON.parse(fs.readFileSync(
      path.join(unknownBridgeFixture.root, jobCanonOwnerHandoff), 'utf8',
    ));
    expect(unknownBridgeSnapshot.schema).toBe('job-canon-preprep-active-owners-v2');
    expect(unknownBridgeSnapshot.claims).toContainEqual([
      'BE', null, null, expect.objectContaining({ de: expect.arrayContaining([unknownBridgeJob.slug]) }),
    ]);
    expect(unknownBridgeOwners.forPath(unknownBridgePath)).toBeNull();
    expect(unknownBridgeOwners.admitsPhysicalBridge(unknownBridgePath, masterBridgeJob)).toBe(false);

    const verifiedHistoryPath = buildCanonicalJobDetailPath('de', 'BE', 'unclaimed-history-leaf');
    expect(sourceOwners.admitsPhysicalBridge(verifiedHistoryPath, masterBridgeJob)).toBe(true);
  });

  it('elects the exact owner before a persisted rival and elects the unrelated TI mirror independently', () => {
    const ownerTarget = { ...active, id: original.id, url: original.url, slugByLocale: { de: 'owner-posting' } };
    const exactTarget = buildCanonicalJobDetailPath('de', 'BE', 'owner-posting');
    const tiMirror = buildCanonicalJobDetailPath('de', 'TI', old);
    const { root, slugmap, env } = setup([original], [active, ownerTarget]);
    const admit = loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, env)!;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const winners: WinnersFile = {
      [winnerKey('BE', 'de', old)]: {
        canton: 'BE', winnerJobIdentifier: active.id, decidedAt: yesterday, lastSeenAt: yesterday,
        winnerCanonical: current, score: 1, candidatesCount: 2,
      },
    };
    const plan = buildActiveJobBridgePathPlan([active, ownerTarget], {
      winners, reservedHubSlugs: new Set(), admitsHistoricalAlias: admit,
    });
    expect(plan.bridgePaths.find((bridge) => bridge.path === fullPath)?.targetPath).toBe(exactTarget);
    expect(plan.bridgePaths.find((bridge) => bridge.path === tiMirror)?.targetPath).toBe(destination);
    const retainedWinner = plan.resolvedWinners[winnerKey('BE', 'de', old)];
    expect(retainedWinner.winnerJobIdentifier).toBe(active.id);
    expect(retainedWinner.lastSeenAt).toBe(plan.winnerNowIso);
    const laterPlan = buildActiveJobBridgePathPlan([active, ownerTarget], {
      winners: plan.resolvedWinners, reservedHubSlugs: new Set(), admitsHistoricalAlias: admit,
    });
    expect(laterPlan.bridgePaths.find((bridge) => bridge.path === fullPath)?.targetPath).toBe(exactTarget);
    expect(laterPlan.bridgePaths.find((bridge) => bridge.path === tiMirror)?.targetPath).toBe(destination);
    const writes: string[] = [];
    emitActiveJobCanonAliases([active, ownerTarget], {
      winners, reservedHubSlugs: new Set(), entryForSlug: () => undefined, admitDestination: admit,
      emitAlias: (slug, locale, target) => {
        if (slug === old && locale === 'de') writes.push(target + '/');
      },
    });
    expect(writes).toEqual([exactTarget]);
  });

  it('does not reserve a denied early legacy TI mirror against its exact owner', () => {
    const ownerTarget = { ...active, id: original.id, url: original.url };
    const earlyRival = {
      ...active, slug: old, slugByLocale: { de: 'unrelated-de-current' },
      previousSlugsByLocale: { de: [] },
    };
    const tiMirror = buildCanonicalJobDetailPath('de', 'TI', old);
    const { root, slugmap, env } = setup([{ ...original, canton: 'TI' }], [earlyRival, ownerTarget]);
    const sourceOwners = loadJobCanonSourceOwners(root, env)!;
    const admit = bindJobCanonActiveOwnerAdmission(sourceOwners, root, slugmap, () => true)!;
    const plan = buildActiveJobBridgePathPlan([earlyRival, ownerTarget], {
      winners: {}, reservedHubSlugs: new Set(), admitsHistoricalAlias: admit,
      admitsEarlyBridge: sourceOwners.admitsPhysicalBridge,
    });
    expect(plan.bridgePaths.find((bridge) => bridge.path === tiMirror)?.sourceJobIdentifier).toBe(original.id);
  });

  it('rejects missing digest, changed bytes and wrong generation before planning', () => {
    const { root, slugmap, env } = setup();
    for (const bad of [
      { JOB_CANON_ACTIVE_OWNER_REQUIRED: '1' },
      { ...env, JOB_CANON_ACTIVE_OWNER_SHA256: 'd'.repeat(64) },
      { ...env, DEPLOY_BUILD_ID: '987654321' },
    ]) {
      expect(() => loadJobCanonActiveOwnerAdmission(root, slugmap, () => true, bad)).toThrow(/pre-prep owner/);
    }
  });

  it.each(['registry', 'active', 'same-owner'] as const)('applies ownership in actual map emission for %s', async (kind) => {
    const jobs = kind === 'same-owner' ? [{ ...active, id: original.id, url: original.url }] : [active];
    const { root, env } = setup([original], jobs);
    Object.assign(process.env, env, { BUILD_LOCALE: 'it' });
    if (kind === 'registry') writeAllKnownJobSlugs({ [old]: { de: destination } }, root);
    else writeAllKnownJobSlugs({}, root);
    setJobCanonOrderingFields(jobs);
    fs.writeFileSync(path.join(root, 'dist', JOB_PAGES_MANIFEST_FILE),
      JSON.stringify(buildJobPagesManifest({ paths: [destination], buildCommit: sourceSha })));
    registerJobsSeoPagesProducer({ activePageManifest: true });
    resolveJobsSeoPagesFlushed();
    const plugin = jobCanonRedirectMapPlugin(root);
    await (plugin.closeBundle as () => Promise<void>).call(plugin);
    const shard = path.join(root, 'dist/job-canon/v2', jobCanonV2ShardKey(old) + '.json');
    const entry = fs.existsSync(shard) ? JSON.parse(fs.readFileSync(shard, 'utf8'))[old] : undefined;
    if (kind === 'same-owner') expect(entry?.alias?.de).toBe(destination.slice(0, -1));
    else expect(entry?.alias?.de).toBeUndefined();
    const emitted: string[] = [];
    emitActiveJobCanonAliases(jobs, {
      winners: {}, reservedHubSlugs: new Set(), entryForSlug: () => undefined,
      emitAlias: (slug, locale) => { if (slug === old) emitted.push(locale); },
    });
    expect(emitted).toContain('de');
  });
  it.each(['competing-ats', 'same-owner'] as const)('only emits a different canton same-leaf prefix for %s', async (kind) => {
    const moved = { ...active, canton: 'ZH', slugByLocale: { de: old }, previousSlugsByLocale: { de: [] } };
    const job = kind === 'same-owner' ? { ...moved, id: original.id, url: original.url } : moved;
    const rendered = buildCanonicalJobDetailPath('de', 'ZH', old);
    const { root, env } = setup([original], [job]);
    Object.assign(process.env, env, { BUILD_LOCALE: 'it' });
    writeAllKnownJobSlugs({ [old]: { de: rendered } }, root);
    setJobCanonOrderingFields([job]);
    fs.writeFileSync(path.join(root, 'dist', JOB_PAGES_MANIFEST_FILE),
      JSON.stringify(buildJobPagesManifest({ paths: [rendered], buildCommit: sourceSha })));
    registerJobsSeoPagesProducer({ activePageManifest: true });
    resolveJobsSeoPagesFlushed();
    const plugin = jobCanonRedirectMapPlugin(root);
    await (plugin.closeBundle as () => Promise<void>).call(plugin);
    const shard = path.join(root, 'dist/job-canon/v2', jobCanonV2ShardKey(old) + '.json');
    const entry = fs.existsSync(shard) ? JSON.parse(fs.readFileSync(shard, 'utf8'))[old] : undefined;
    if (kind === 'same-owner') expect(entry?.de).toBe(rendered.slice(0, -(old.length + 2)));
    else expect(entry?.de).toBeUndefined();
  });

  it('records an active locale route even when only another locale was emitted', async () => {
    const { root, env } = setup([original], [active]);
    Object.assign(process.env, env, { BUILD_LOCALE: 'it' });
    writeAllKnownJobSlugs({}, root);
    setJobCanonOrderingFields([active]);
    const rendered = buildCanonicalJobDetailPath('it', active, active.slug);
    fs.writeFileSync(path.join(root, 'dist', JOB_PAGES_MANIFEST_FILE),
      JSON.stringify(buildJobPagesManifest({ paths: [rendered], buildCommit: sourceSha })));
    registerJobsSeoPagesProducer({ activePageManifest: true });
    resolveJobsSeoPagesFlushed();

    const plugin = jobCanonRedirectMapPlugin(root);
    await (plugin.closeBundle as () => Promise<void>).call(plugin);
    const slug = active.slugByLocale.de;
    const canonical = buildCanonicalJobDetailPath('de', active, slug);
    const shard = path.join(root, 'dist/job-canon/v2', jobCanonV2ShardKey(slug) + '.json');
    const entry = JSON.parse(fs.readFileSync(shard, 'utf8'))[slug];
    expect(entry.activeCantonRoots.de).toBe(canonical.slice(0, -slug.length - 1));
    expect(entry.de).toBeUndefined();
  });

});
