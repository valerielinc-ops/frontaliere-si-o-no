// Archive lane: after a complete build, the next ones leave the unchanged
// expired-job pages to their published copy. What they write plus what they
// keep must be the site a complete build of the same data writes.
// The cases that take several builds each; the ones that protect the lane on
// every pull request are in the shorter expired-archive-{invariant,new-data,
// switch,plan} files.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { JOBS_PAGE_SIZE } from '../build-plugins/seoHubsData';
import { describeRetainedList } from '../scripts/ci/shard-retained.mjs';
import { clean, complete, footerOf, laneRoot, restOfBuild, rowsOf, shortBuild, union, useLaneRoot, type Built, type Sweep } from './helpers/archiveLane';
import { sweep } from './helpers/expiredSweepSite';

useLaneRoot();

describe('archive lane in the jobs SEO build', () => {
  it('with the same data, writes and keeps exactly the complete site', async () => {
    const reference = await complete();
    expect(footerOf(reference.manifest).archive).toMatchObject({ rendered: true, run: '100' });
    const short = await shortBuild(reference);
    const { counts, problems, ok } = union(reference, short, reference, true);
    clean(problems);
    expect(ok).toBe(true);
    // Every page of the two postings closed long ago; the recent one is listed.
    const aged = Object.keys(reference.tree).filter((file) => /(alfa|bravo)-bern\/index\.html$/.test(file));
    expect(aged.length).toBeGreaterThan(0);
    expect(rowsOf(short, 'R').sort()).toEqual(aged.sort());
    expect(counts).toMatchObject({ kept: aged.length, keptWithOtherText: 0 });
    expect(rowsOf(short, 'W').length).toBeGreaterThan(0);
    expect(rowsOf(short, 'D')).toEqual([]);
    expect(footerOf(short.manifest)).toMatchObject({ retained: describeRetainedList(short.list) });
    // Pages were kept in every section: it vouches for none.
    expect(footerOf(short.manifest).archive).toEqual({ rendered: false, run: '100', sections: {} });
  }, 600_000);

  it('with new data, renders what closed, reopened or changed', async () => {
    const reference = await complete({ names: ['alfa', 'bravo', 'charlie'] });
    // One address of bravo was seen in Google since: that page is indexable again.
    const bravo = Object.keys(reference.tree).find((file) => /de-sachbearbeitung-bravo-bern\/index\.html$/.test(file))!;
    expect(reference.tree[bravo]).toContain('noindex');
    const now: Sweep = { names: ['alfa', 'bravo', 'charlie', 'delta'], open: ['charlie'], impressed: [`/${path.dirname(bravo)}/`] };
    const today = await complete(now);
    const short = await shortBuild(reference, {}, now);
    const { problems, counts } = union(today, short, reference);
    clean(problems);
    expect(counts.kept).toBeGreaterThan(0);
    const kept = rowsOf(short, 'R').join(' ');
    expect(kept).toMatch(/alfa/);
    expect(kept).not.toMatch(/charlie|delta/);
    expect(rowsOf(short, 'W')).toContain(bravo);
    expect(short.archive).toMatch(/ demand=[1-9]/);
    expect(short.tree[bravo]).not.toContain('noindex');
    // Known to the ledger, so each has a line that says what became of it.
    expect([...rowsOf(short, 'W'), ...rowsOf(short, 'D')].join(' ')).toMatch(/charlie/);
  }, 600_000);

  it('renders everything when it cannot tell what is online', async () => {
    const reference = await complete();
    const full = Object.keys(reference.tree).length;
    const scope = Object.keys(footerOf(reference.manifest).archive.pages)[0];
    const whole = async (short: Promise<Built>, message: RegExp) => {
      const built = await short;
      expect(built.archive).toMatch(message);
      expect(Object.keys(built.tree)).toHaveLength(full);
      return built;
    };
    // This leg alone goes back to a complete one, and does not sign for it.
    const lost = await whole(shortBuild(reference, {}, { previous: path.join(laneRoot(), 'missing.jsonl') }), /every page is rendered, the ledger cannot be used/);
    expect(footerOf(lost.manifest).archive).not.toHaveProperty('run');
    expect(fs.existsSync(lost.list)).toBe(false);
    await whole(shortBuild(reference, {}, { previousManifest: undefined }), /every page is rendered/);
    const outside = await sweep(laneRoot(), { env: { INCREMENTAL_MANIFEST: '1' } });
    await whole(shortBuild(reference, {}, { previousManifest: outside.manifest }), /did not use the archive lane/);
    // A change of the pages taken back: the ledger is good again, what is online is of the change.
    const between = await complete({ env: { EXPIRED_ARCHIVE_RUN: '101', EXPIRED_ARCHIVE_CODE: 'b' } });
    await whole(shortBuild(reference, {}, { previousManifest: between.manifest, env: { EXPIRED_ARCHIVE_CODE: 'a' } }), /are made by b, now a/);
    // A section the plan leaves out is rendered whole, and the build says so.
    const { pages } = footerOf(reference.manifest).archive;
    const left = await whole(shortBuild(reference, { scopes: ['de/another-section'] }), /section=[1-9]/);
    expect(footerOf(left.manifest).archive).toEqual({ rendered: false, run: '100', sections: pages });
    // The incremental post-walk looks for every page of the build before in dist.
    const walked = await whole(shortBuild(reference, {}, { env: { POST_WALK_INCREMENTAL: '1' } }), /every page is rendered: POST_WALK_INCREMENTAL=1/);
    expect(fs.existsSync(walked.list)).toBe(false);
    expect(footerOf(walked.manifest).archive).toMatchObject({ rendered: true, pages });
    // An unreadable archive file: its pages would look like dropped ones.
    const torn = await whole(shortBuild(reference, {}, { broken: true }), /part of the archive could not be read/);
    expect(fs.existsSync(torn.list)).toBe(false);
    expect(footerOf(torn.manifest)).not.toHaveProperty('archive');
    // Nor one that is not in the checkout: the postings did not disappear.
    const bare = await shortBuild(reference, {}, { missing: true });
    expect(bare.archive).toMatch(/part of the archive could not be read/);
    expect(fs.existsSync(bare.list)).toBe(false);
    expect(footerOf(bare.manifest)).not.toHaveProperty('archive');
    // One page replaced since: that one is rendered, the others are not.
    const page = Object.keys(reference.tree).find((file) => /alfa-bern\/index\.html$/.test(file) && file.startsWith(`${scope}/`))!;
    const one = await shortBuild(reference, { rewritten: [path.dirname(page)] });
    expect(one.archive).toMatch(/rewritten=1/);
    expect(one.tree).toHaveProperty([page]);
    expect(rowsOf(one, 'W')).toContain(page);
  }, 900_000);
});

it('does not vouch for a section when more postings disappeared than a night explains', async () => {
  const reference = await complete({ names: ['alfa', 'bravo', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] });
  const short = await shortBuild(reference, { scopes: [] }, { names: ['alfa', 'bravo'] });
  expect(short.archive).toMatch(/left undeclared, their shards will not publish/);
  expect(rowsOf(short, 'R')).toEqual([]);
  expect(footerOf(short.manifest).archive).toEqual({ rendered: false, run: '100', sections: {} });
}, 600_000);

describe('pages the rest of the build depends on', () => {
  const pageOf = (built: Built, name: string) => Object.keys(built.tree).find((file) => file.endsWith(`/de-sachbearbeitung-${name}-bern/index.html`))!;

  it('renders the pages copied into another language, wherever the registry has them', async () => {
    const site: Sweep = { names: ['alfa', 'xray', 'yankee'], assembled: ['xray', 'yankee'], registryCanton: { yankee: 'TI' } };
    const reference = await complete(site);
    const copies = Object.keys(reference.tree).filter((file) => /^de\/.*\/(en|fr)-sachbearbeitung-(xray|yankee)-bern\//.test(file));
    expect(copies).toHaveLength(4);
    const short = await shortBuild(reference, {}, site);
    clean(union(reference, short, reference, true).problems);
    expect(rowsOf(short, 'W')).toEqual(expect.arrayContaining([pageOf(reference, 'xray'), pageOf(reference, 'yankee')]));
    expect(rowsOf(short, 'R')).toContain(pageOf(reference, 'alfa'));
    expect(short.archive).toMatch(/ needed=[1-9]/);
  }, 600_000);

  it('renders again what the short build before it replaced', async () => {
    const reference = await complete();
    const alfa = pageOf(reference, 'alfa');
    const between = await shortBuild(reference, {}, { edited: ['alfa'] });
    expect(between.tree[alfa]).toContain('Teilzeit');
    // The text is back to what the ledger has; the page online is not.
    const last = await shortBuild(reference, {}, { previousManifest: between.manifest });
    expect(rowsOf(last, 'W')).toContain(alfa);
    expect(rowsOf(last, 'R')).toContain(pageOf(reference, 'bravo'));
    const online = { ...between, tree: { ...reference.tree, ...between.tree } };
    clean(union(reference, last, online, true).problems);
  }, 600_000);

  it('decides again about an address whose owner is gone', async () => {
    // The registry gives alfa the German address of bravo: refused while bravo is there.
    const site: Sweep = { names: ['alfa', 'bravo', 'charlie'], borrowed: { alfa: 'bravo' } };
    const reference = await complete(site);
    expect(reference.tree[pageOf(reference, 'bravo')]).toContain('im Team bravo');
    const now = { ...site, names: ['alfa', 'charlie'] };
    const short = await shortBuild(reference, {}, now);
    // Neither alfa's record nor its row in the registry changed.
    expect(short.archive).toMatch(/ record=0 routes=[1-9]/);
    clean(union(await complete(now), short, reference).problems);
  }, 600_000);

  it('does not fail when the few pages it renders cannot attest the publication', async () => {
    const reference = await complete();
    const now: Sweep = { names: ['alfa', 'bravo', 'charlie'], undescribed: ['charlie'] };
    const short = await shortBuild(reference, {}, now);
    clean(union(await complete(now), short, reference).problems);
    const evidence = JSON.parse(short.tree['assets/expired-archive-evidence-de.json']);
    expect(evidence).toMatchObject({ partial: true, locale: 'de' });
    expect(evidence.entries.length).toBeGreaterThan(0);
  }, 600_000);
});

describe('plugins after the jobs one', () => {
  it.each(['en', 'fr'] as const)('write the same site whether the archive pages are in dist or only online (%s)', async (locale) => {
    const names = Array.from({ length: JOBS_PAGE_SIZE / 2 + 2 }, (_, index) => `n${index}`);
    const site: Sweep = { locale, names, open: ['offen'], then: restOfBuild };
    const reference = await complete(site);
    const short = await shortBuild(reference, {}, site);
    expect(rowsOf(short, 'R').length).toBeGreaterThan(JOBS_PAGE_SIZE);
    clean(union(reference, short, reference, true).problems);
  }, 300_000);
});
