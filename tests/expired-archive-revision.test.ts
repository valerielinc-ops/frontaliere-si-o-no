// The archive lane leaves expired-job pages online until their data change. A
// change of how they are made is not in the data. Most are noticed by the build
// itself (expired-archive-render-code.mjs, below); this notices the others, in
// the shapes a page can have, and asks for a new EXPIRED_ARCHIVE_REVISION.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXPIRED_ARCHIVE_REVISION } from '../scripts/lib/expired-archive-lane.mjs';
import { expiredPageCode, expiredPageCodeDigest } from '../scripts/lib/expired-archive-render-code.mjs';
import { sweep } from './helpers/expiredSweepSite';

/** The pages of these postings in the four languages, as of this revision. */
const KNOWN = { revision: 1, pages: 'be4db6ebd154edaf5b23cc43227d2585727e3d9800d975f253d3ea44b6deee50' };
const LOCALES = ['it', 'en', 'de', 'fr'];
const SHAPES: Record<string, object> = {
  alfa: {},
  lohn: { salaryMin: 82_000, salaryMax: 96_000, salaryCurrency: 'CHF', contract: 'Unbefristet', sector: 'Verwaltung', requirements: ['Abgeschlossene kaufmännische Ausbildung', 'Gute Italienischkenntnisse'], datePosted: '2026-05-04' },
  // The pay of an employee, estimated by us: today's estimate for an apprentice takes its place.
  lehre: { title: 'Lehrstelle Kauffrau/Kaufmann EFZ', contract: 'Lehrstelle', salaryMin: 60_000, salaryMax: 75_000, salaryCurrency: 'CHF', salarySource: 'estimated' },
  besuch: {},
  ohne: { employerAttribution: 'unverified' },
};

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-revision-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it('a change to the expired-job pages comes with a new revision', async () => {
  const digest = createHash('sha256');
  const pages: Record<string, string> = {};
  for (const locale of LOCALES) {
    const { tree } = await sweep(root, { locale, names: Object.keys(SHAPES), fields: SHAPES, visited: LOCALES.map((leaf) => `/cerca-lavoro-ticino/${leaf}-sachbearbeitung-besuch-bern/`), lean: 'minified' });
    for (const name of Object.keys(SHAPES)) {
      const files = Object.keys(tree).filter((file) => file.endsWith(`/${locale}-sachbearbeitung-${name}-bern/index.html`)).sort();
      expect(files.length, `${locale} ${name}`).toBeGreaterThan(0);
      for (const file of files) {
        expect(tree[file]).toMatch(/noindex/);
        pages[`${locale} ${name}`] = tree[file];
        digest.update(`${file}\n${tree[file]}\n`);
      }
    }
  }
  // Each posting shows what it is here for.
  expect(pages['de lohn']).toMatch(/Gehalt:.*82.*96.*Vertragsart:.*Unbefristet.*Branche:.*Verwaltung/s);
  expect(pages['de lehre']).toContain('Gehalt:');
  expect(pages['de lehre']).not.toMatch(/60[^0-9]?000/);
  expect(LOCALES.filter((locale) => pages[`${locale} besuch`].length > pages[`${locale} alfa`].length + 2_000)).toEqual(LOCALES);
  expect(pages['de ohne']).not.toContain('Beispiel Verwaltung AG');
  expect({ revision: EXPIRED_ARCHIVE_REVISION, pages: digest.digest('hex') }, [
    'The expired-job pages are made differently: raise EXPIRED_ARCHIVE_REVISION in',
    'scripts/lib/expired-archive-lane.mjs, or the ones already online keep the old version,',
    'and copy the new revision and digest into KNOWN.',
  ].join(' ')).toEqual(KNOWN);
}, 600_000);

describe('digest of the code that writes them', () => {
  /** The repo by links, with one file edited. */
  const edited = (file: string, edit: (source: string) => string) => {
    const site = fs.mkdtempSync(path.join(root, 'repo-'));
    const steps = file.split('/');
    steps.forEach((step, depth) => {
      const dir = steps.slice(0, depth).join('/');
      for (const name of fs.readdirSync(dir || '.')) if (name !== step) fs.symlinkSync(path.resolve(dir, name), path.join(site, dir, name));
      if (depth < steps.length - 1) fs.mkdirSync(path.join(site, dir, step));
    });
    const source = fs.readFileSync(file, 'utf8');
    expect(edit(source)).not.toBe(source);
    fs.writeFileSync(path.join(site, file), edit(source));
    return expiredPageCodeDigest(site);
  };
  const plugin = 'build-plugins/jobsSeoPagesPlugin.ts';
  const now = expiredPageCodeDigest(process.cwd());

  it.each<[string, string, (source: string) => string]>([
    ['the text in the plugin', plugin, (source) => source.replace('Scopri tutte le <a href', 'Vedi le <a href')],
    ['the name of a canton in it', plugin, (source) => source.replace("BS: { it: 'Basilea Città'", "BS: { it: 'Basilea'")],
    ['the pay in it', plugin, (source) => source.replace('export function formatActiveJobSalaryText(', '$&other: void, ')],
    ['the questions in it', plugin, (source) => source.replace('const getExpiredFaqHtml = (', '$&other: void, ')],
    ['the labels of the facts', 'build-plugins/shared/expiredJobCoreHtml.ts', (source) => source.replace("salary: 'Gehalt'", "salary: 'Lohn'")],
    ['the pay of apprentices', 'scripts/lib/training-pay.mjs', (source) => `${source}\nexport const other = 1;\n`],
  ])('changes with %s', (_, file, edit) => {
    expect(edited(file, edit)).not.toBe(now);
  });

  it.each<[string, string, (source: string) => string]>([
    ['a comment', 'build-plugins/shared/expiredJobCoreHtml.ts', (source) => `// A note.\n${source}`],
    ['the rest of the plugin', plugin, (source) => `${source}\nexport const other = 1;\n`],
    ['a page of an open job', plugin, (source) => source.replace('const activeCanonicalJobHref = (', '$&other: void, ')],
    ['the suggested jobs', 'build-plugins/shared/expiredRelatedJobsHtml.ts', (source) => `${source}\nexport const other = 1;\n`],
  ])('stays the same with %s', (_, file, edit) => {
    expect(edited(file, edit)).toBe(now);
  });

  it('is not made without the marks around that code', () => {
    expect(() => edited(plugin, (source) => source.replace('// END expired page\n', ''))).toThrow(/not marked/);
    expect(expiredPageCode(process.cwd()).modules).toEqual(expect.arrayContaining([
      'build-plugins/shared/archivedJobPosting.ts', 'build-plugins/shared/titleSuffix.ts', 'scripts/lib/structured-salary.mjs', 'services/crossBorderEmploymentFacts.ts',
    ]));
  });
});
