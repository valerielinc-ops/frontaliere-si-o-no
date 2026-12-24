/**
 * RETRANS-FLAG — a crawler run must not raise `needsRetranslation` on a record
 * whose source text did not change and whose translations are complete.
 *
 * Fixtures are real slice records (anonymised: company, ids, URLs) taken from
 * three "Auto-update crawler group" commits of 2026-09-26, one per class:
 *   - source-unchanged   title/description/sourceLang byte-identical
 *   - source-formal-only one trailing space removed from the description
 *   - source-changed     the title became a different role (translations
 *                        still hold the OLD title in every locale)
 * In all three the crawler flipped the record from unflagged to flagged, and
 * translate-pending's own predicate calls every `after` complete.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetRetranslationBaselines,
  dropSpuriousRetranslationFlags,
  getRetranslationBaseline,
  recordRetranslationBaseline,
  retranslationSourceHash,
  snapshotRetranslationBaseline,
} from '../scripts/lib/crawler-retranslation-baseline.mjs';
import { isIncomplete } from '../scripts/lib/translation-incomplete.mjs';
import { cleanCrawlerArtifacts, normalizeDescriptionBullets } from '../scripts/lib/description-artifacts.mjs';
import {
  enrichJobLocalesDCC,
  seedCrawlerSlicesFromDataJobs,
  shouldMarkSkipAiRetranslation,
} from '../scripts/lib/dedicated-crawler-common.mjs';

type Job = Record<string, any>;
type Pair = { case: string; before: Job; after: Job };

const PAIRS: Pair[] = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'crawler-retranslation-flag', 'real-pairs.json'),
  'utf8',
));
const pair = (name: string): Pair => {
  const found = PAIRS.find((p) => p.case === name);
  if (!found) throw new Error(`fixture case missing: ${name}`);
  return structuredClone(found);
};

beforeEach(() => _resetRetranslationBaselines());

describe('retranslationSourceHash and paragraph order', () => {
  // Same paragraphs, new order: the agency sites (sta.jobs, Stellentreff,
  // Stellenpartner) reorder them on every visit; the hash must not re-raise
  // `needsRetranslation` for that. A changed paragraph still changes it.
  const job = (description: string) => ({ sourceLang: 'de', title: 'Zimmermann EFZ', description });
  const a = 'Erster Absatz über die Arbeit.\nZweiter Absatz über das Team.\n- Dritter Punkt im Profil';
  it('is the same for the same paragraphs in another order', () => {
    expect(retranslationSourceHash(job('- Dritter Punkt im Profil\nErster Absatz über die Arbeit.\nZweiter Absatz über das Team.')))
      .toBe(retranslationSourceHash(job(a)));
  });
  it('differs when a paragraph changes', () => {
    expect(retranslationSourceHash(job(a.replace('Team', 'Betrieb')))).not.toBe(retranslationSourceHash(job(a)));
  });
});

describe('retranslationSourceHash and the slice writer clean-up', () => {
  // The baseline is a stored slice, already through cleanCrawlerArtifacts +
  // normalizeDescriptionBullets; the crawl it is judged against is not yet.
  // What the writer is about to rewrite is not a changed source (2026-10-14:
  // 45/45 Decathlon and 204/204 Senevita live descriptions hashed differently
  // from their stored copy).
  const job = (description: string) => ({ sourceLang: 'fr', title: 'Vendeur sport', description });
  const raw = 'Vos missions : • Conseiller les clients • Tenir le rayon\nVotre profil : • Passionné de sport';
  const stored = normalizeDescriptionBullets(cleanCrawlerArtifacts(raw));
  it('premise: the writer rewrites this crawl', () => {
    expect(stored).not.toBe(raw);
  });
  it('hashes the crawl as the writer will store it', () => {
    expect(retranslationSourceHash(job(raw))).toBe(retranslationSourceHash(job(stored)));
  });
  it('ignores a paragraph the crawl repeats', () => {
    const once = 'Erster Absatz über die Arbeit.\nZweiter Absatz über das Team.';
    expect(retranslationSourceHash(job(`${once}\nZweiter Absatz über das Team.`)))
      .toBe(retranslationSourceHash(job(once)));
  });
  it('still changes when a bullet changes', () => {
    expect(retranslationSourceHash(job(raw.replace('Tenir le rayon', 'Gérer la caisse'))))
      .not.toBe(retranslationSourceHash(job(stored)));
  });
});

describe('retranslationSourceHash when one clean-up pass is not enough', () => {
  // 2026-12-21/23, burkhalter-group: 22 records identical but for their
  // timestamps were flagged by every crawl. The writer turns «## Ihr Profil:»
  // into «## \n• Ihr Profil:»; a second pass over the stored text also trims the
  // trailing space, so the baseline and the crawl hashed differently.
  const raw = 'Wir suchen eine Fachperson für den Service.\n\n## Ihr Profil:\n\nSie haben eine abgeschlossene Ausbildung.';
  const written = (text: string) => normalizeDescriptionBullets(cleanCrawlerArtifacts(text));
  const stored = written(raw);
  const job = (description: string) => ({
    id: 'service-1', sourceLang: 'de', title: 'Servicemonteur (100%)', description, needsRetranslation: true,
  });

  it('premise: a second pass rewrites the stored text', () => {
    expect(written(stored)).not.toBe(stored);
  });

  it('hashes the crawl like its stored copy', () => {
    expect(retranslationSourceHash(job(raw))).toBe(retranslationSourceHash(job(stored)));
  });

  it('drops the flag the crawl raises on the unchanged record', () => {
    const crawled: Job = job(raw);
    const report = dropSpuriousRetranslationFlags(
      [crawled],
      [{ ...job(stored), needsRetranslation: undefined }],
      { isIncomplete: () => false },
    );
    expect(report).toMatchObject({ dropped: 1, keptSourceChanged: 0 });
    expect(crawled.needsRetranslation).toBeUndefined();
  });
});

describe('fixture premises (what the crawler wrote on 2026-09-26)', () => {
  it.each(['source-unchanged', 'source-formal-only', 'source-changed'])(
    '%s: flag raised by the crawler on a record translate-pending calls complete',
    (name) => {
      const { before, after } = pair(name);
      expect(before.needsRetranslation).toBeUndefined();
      expect(after.needsRetranslation).toBe(true);
      // If this ever flips, the fixture no longer isolates the source-text rule.
      expect(isIncomplete(after)).toBe(false);
    },
  );
});

describe('retranslationSourceHash', () => {
  it('ignores formatting-only rewrites of the same words', () => {
    const { before, after } = pair('source-formal-only');
    expect(after.description).not.toBe(before.description);
    expect(retranslationSourceHash(after)).toBe(retranslationSourceHash(before));
  });

  it('changes when the wording of the source changes', () => {
    const { before, after } = pair('source-changed');
    expect(retranslationSourceHash(after)).not.toBe(retranslationSourceHash(before));
  });

  it('changes when only the source language is re-derived', () => {
    const { before } = pair('source-unchanged');
    expect(retranslationSourceHash({ ...before, sourceLang: 'fr' }))
      .not.toBe(retranslationSourceHash(before));
  });

  it('uses Italian source slots when sourceLang is absent', () => {
    const { before: fixtureBefore, after: fixtureAfter } = pair('source-unchanged');
    const before = structuredClone(fixtureBefore);
    const after = structuredClone(fixtureAfter);
    delete before.sourceLang;
    delete after.sourceLang;
    delete before.title;
    delete after.title;
    delete before.description;
    delete after.description;
    after.titleByLocale.it = `${after.titleByLocale.it} aggiornata`;

    expect(Object.keys(after.titleByLocale)).toEqual(expect.arrayContaining(['it', 'en', 'de', 'fr']));
    expect(Object.keys(after.descriptionByLocale)).toEqual(expect.arrayContaining(['it', 'en', 'de', 'fr']));
    expect(isIncomplete(after)).toBe(false);
    expect(retranslationSourceHash(after)).not.toBe(retranslationSourceHash(before));
  });
});

describe('dropSpuriousRetranslationFlags', () => {
  it('drops the flag raised on an unchanged, complete record', () => {
    const { before, after } = pair('source-unchanged');
    const report = dropSpuriousRetranslationFlags([after], [before], { isIncomplete });
    expect(after.needsRetranslation).toBeUndefined();
    expect(report).toMatchObject({ flagged: 1, dropped: 1 });
  });

  it('drops the flag when the source change is formatting only', () => {
    const { before, after } = pair('source-formal-only');
    const report = dropSpuriousRetranslationFlags([after], [before], { isIncomplete });
    expect(after.needsRetranslation).toBeUndefined();
    expect(report.dropped).toBe(1);
  });

  it('keeps the flag when the source text really changed, complete translations or not', () => {
    const { before, after } = pair('source-changed');
    const report = dropSpuriousRetranslationFlags([after], [before], { isIncomplete });
    expect(after.needsRetranslation).toBe(true);
    expect(report).toMatchObject({ dropped: 0, keptSourceChanged: 1 });
  });

  it('keeps a changed Italian source flag when sourceLang is absent', () => {
    const { before: fixtureBefore, after: fixtureAfter } = pair('source-unchanged');
    const before = structuredClone(fixtureBefore);
    const after = structuredClone(fixtureAfter);
    delete before.sourceLang;
    delete after.sourceLang;
    delete before.title;
    delete after.title;
    delete before.description;
    delete after.description;
    after.titleByLocale.it = `${after.titleByLocale.it} aggiornata`;

    expect(isIncomplete(after)).toBe(false);
    const report = dropSpuriousRetranslationFlags([after], [before], { isIncomplete });
    expect(after.needsRetranslation).toBe(true);
    expect(report).toMatchObject({ dropped: 0, keptSourceChanged: 1 });
  });

  it('keeps the flag when the translations are incomplete', () => {
    const { before, after } = pair('source-unchanged');
    const target = Object.keys(after.descriptionByLocale).find((l) => l !== after.sourceLang)!;
    after.descriptionByLocale[target] = '';
    const report = dropSpuriousRetranslationFlags([after], [before], { isIncomplete });
    expect(after.needsRetranslation).toBe(true);
    expect(report.keptIncomplete).toBe(1);
  });

  it('never clears a flag the previous run had already stored', () => {
    const { before, after } = pair('source-unchanged');
    const report = dropSpuriousRetranslationFlags(
      [after], [{ ...before, needsRetranslation: true }], { isIncomplete },
    );
    expect(after.needsRetranslation).toBe(true);
    expect(report.keptAlreadyFlagged).toBe(1);
  });

  it('keeps the flag of a record the previous run did not have', () => {
    const { after } = pair('source-unchanged');
    const report = dropSpuriousRetranslationFlags([after], [], { isIncomplete });
    expect(after.needsRetranslation).toBe(true);
    expect(report.keptNoBaseline).toBe(1);
  });

  it('reports the four retained causes as disjoint classes', () => {
    const changed = pair('source-changed');
    const incomplete = pair('source-unchanged');
    const alreadyFlagged = pair('source-unchanged');
    const newRecord = pair('source-unchanged');

    incomplete.after.descriptionByLocale.en = '';
    alreadyFlagged.before.id = 'fixture-already-flagged';
    alreadyFlagged.after.id = 'fixture-already-flagged';
    alreadyFlagged.before.needsRetranslation = true;
    newRecord.after.id = 'fixture-new-record';
    newRecord.after.url = 'https://example.test/jobs/fixture-new-record/';

    const jobs = [changed.after, incomplete.after, alreadyFlagged.after, newRecord.after];
    const report = dropSpuriousRetranslationFlags(
      jobs,
      [changed.before, incomplete.before, alreadyFlagged.before],
      { isIncomplete },
    );

    expect(report).toMatchObject({
      flagged: 4,
      dropped: 0,
      keptSourceChanged: 1,
      keptIncomplete: 1,
      keptAlreadyFlagged: 1,
      keptNoBaseline: 1,
      keptUnattributed: 0,
    });
  });

  it('does not misclassify an identity-less flag as a new record', () => {
    const report = dropSpuriousRetranslationFlags(
      [{ needsRetranslation: true, title: 'Unidentifiable posting' }],
      [],
      { isIncomplete },
    );

    expect(report).toMatchObject({
      flagged: 1,
      keptNoBaseline: 0,
      keptUnattributed: 1,
    });
  });

  it('matches by url when the stable id is absent', () => {
    const { before, after } = pair('source-unchanged');
    delete after.id;
    dropSpuriousRetranslationFlags([after], snapshotRetranslationBaseline([before]), { isIncomplete });
    expect(after.needsRetranslation).toBeUndefined();
  });

  it('requires the completeness verdict to be injected', () => {
    expect(() => dropSpuriousRetranslationFlags([], [], {} as any)).toThrow(TypeError);
  });
});

describe('SKIP_AI_TRANSLATION enqueue ownership', () => {
  const forceContext = {
    LOCALES: ['it', 'en', 'de', 'fr'],
    FORCE_LOCALIZE_COMPANY_KEYS: new Set(['acme']),
    normalizeCompanyKey: (value: string) => value.toLowerCase(),
    normalizeHost: (value: string) => value,
    hostOf: (value: string) => new URL(value).host,
  };

  beforeEach(() => {
    vi.stubEnv('SKIP_AI_TRANSLATION', '1');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const prepare = (name: string) => {
    const { before, after } = pair(name);
    before.companyKey = 'acme';
    after.companyKey = 'acme';
    delete after.needsRetranslation;
    recordRetranslationBaseline('acme', [before]);
    return { before, after };
  };

  it('does not reflag unchanged complete maps in enrichJobLocalesDCC', async () => {
    const { after } = prepare('source-unchanged');
    delete after.companyKey;

    expect(shouldMarkSkipAiRetranslation(after, { crawlerKey: 'acme' })).toBe(false);
    const enriched = await enrichJobLocalesDCC(
      after,
      { crawlerKey: 'acme', minDescriptionChars: 120 },
      forceContext,
    );

    expect(enriched.needsRetranslation).toBeUndefined();
  });

  it('still flags complete-looking maps when the source changed', async () => {
    const { after } = prepare('source-changed');

    const enriched = await enrichJobLocalesDCC(after, { minDescriptionChars: 120 }, forceContext);

    expect(enriched.needsRetranslation).toBe(true);
  });

  it('never suppresses a queue marker already present in the previous run', async () => {
    const { before, after } = pair('source-unchanged');
    before.companyKey = 'acme';
    before.needsRetranslation = true;
    after.companyKey = 'acme';
    after.needsRetranslation = true;
    recordRetranslationBaseline('acme', [before]);

    const enriched = await enrichJobLocalesDCC(after, { minDescriptionChars: 120 }, forceContext);

    expect(enriched.needsRetranslation).toBe(true);
  });

  it('still flags unchanged maps when one locale is incomplete', async () => {
    const { after } = prepare('source-unchanged');
    const target = Object.keys(after.descriptionByLocale).find((locale) => locale !== after.sourceLang)!;
    after.descriptionByLocale[target] = '';

    const enriched = await enrichJobLocalesDCC(after, { minDescriptionChars: 120 }, forceContext);

    expect(enriched.needsRetranslation).toBe(true);
  });
});

describe('baseline = the slice the previous run committed', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retrans-baseline-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const seedAndRead = (key: string, committed: Job[], merged: Job[]) => {
    const sliceDir = path.join(root, 'data', 'jobs', 'by-crawler');
    fs.mkdirSync(sliceDir, { recursive: true });
    fs.writeFileSync(path.join(sliceDir, `${key}.json`), JSON.stringify({ jobs: committed }));
    const dataJobsPath = path.join(root, 'scratch.json');
    fs.writeFileSync(dataJobsPath, JSON.stringify(merged.map((j) => ({ ...j, companyKey: key }))));
    seedCrawlerSlicesFromDataJobs(root, [key], dataJobsPath);
    return JSON.parse(fs.readFileSync(path.join(sliceDir, `${key}.json`), 'utf8')).jobs as Job[];
  };

  it('the seed records the committed slice before overwriting it, so a real change stays visible', () => {
    const { before, after } = pair('source-changed');
    const seeded = seedAndRead('acme', [before], [after]);
    // The seed really replaced the slice with this run's merged text…
    expect(seeded[0].title).toBe(after.title);
    // …and the baseline still describes the previous run.
    const baseline = getRetranslationBaseline('acme');
    expect(baseline?.get(`id:${before.id}`)?.hash).toBe(retranslationSourceHash(before));
    const flagged = structuredClone(after);
    const report = dropSpuriousRetranslationFlags([flagged], baseline, { isIncomplete });
    expect(flagged.needsRetranslation).toBe(true);
    expect(report.keptSourceChanged).toBe(1);
  });

  it('with the seed-recorded baseline an unchanged, complete record loses the crawler flag', () => {
    const { before, after } = pair('source-unchanged');
    seedAndRead('acme', [before], [after]);
    const report = dropSpuriousRetranslationFlags([after], getRetranslationBaseline('acme'), { isIncomplete });
    expect(after.needsRetranslation).toBeUndefined();
    expect(report.dropped).toBe(1);
  });

  it('first record per crawler wins: a later read of the seeded slice does not replace it', () => {
    const { before, after } = pair('source-changed');
    expect(recordRetranslationBaseline('acme', [before])).toBe(true);
    seedAndRead('acme', [before], [after]);
    expect(recordRetranslationBaseline('acme', [after])).toBe(false);
    const flagged = structuredClone(after);
    dropSpuriousRetranslationFlags([flagged], getRetranslationBaseline('acme'), { isIncomplete });
    expect(flagged.needsRetranslation).toBe(true);
  });

  it('does not turn a malformed seeded slice into an empty baseline', () => {
    const key = 'acme-malformed';
    const sliceDir = path.join(root, 'data', 'jobs', 'by-crawler');
    fs.mkdirSync(sliceDir, { recursive: true });
    fs.writeFileSync(path.join(sliceDir, `${key}.json`), '{"jobs": "not-an-array"}');
    const dataJobsPath = path.join(root, 'scratch-malformed.json');
    fs.writeFileSync(dataJobsPath, JSON.stringify([{ ...pair('source-unchanged').after, companyKey: key }]));

    seedCrawlerSlicesFromDataJobs(root, [key], dataJobsPath);

    expect(getRetranslationBaseline(key)).toBeNull();
  });
});

describe('wiring in the crawler slice writer', () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const fnBody = (src: string, signature: string) => {
    const start = src.indexOf(signature);
    expect(start, `${signature} not found`).toBeGreaterThanOrEqual(0);
    const next = src.indexOf('\nexport ', start + signature.length);
    return src.slice(start, next === -1 ? undefined : next);
  };

  it('readExistingCrawlerJobs records the committed slice as baseline', () => {
    const body = fnBody(read('scripts/assemble-jobs-dataset.mjs'), 'export function readExistingCrawlerJobs(');
    expect(body).toMatch(/recordRetranslationBaseline\(crawlerKey, jobs\)/);
  });

  it('writeJobsCrawlerSlice drops spurious flags AFTER its own word-list quality gate', () => {
    const body = fnBody(read('scripts/assemble-jobs-dataset.mjs'), 'export function writeJobsCrawlerSlice(');
    const gate = body.indexOf('if (needsFlag) { job.needsRetranslation = true;');
    const drop = body.indexOf('dropSpuriousRetranslationFlags(jobs, baseline, {');
    const persist = body.indexOf('writeJson(slicePath, payload');
    expect(gate).toBeGreaterThan(0);
    expect(drop).toBeGreaterThan(gate);
    expect(persist).toBeGreaterThan(drop);
    expect(body).toMatch(/options\.retranslationBaseline \?\? getRetranslationBaseline\(crawlerKey\)/);
  });

  it('writer captures the pre-run slice before classifying flags', () => {
    const body = fnBody(read('scripts/assemble-jobs-dataset.mjs'), 'export function writeJobsCrawlerSlice(');
    expect(body).toMatch(/const slicePath = path\.join\(JOBS_SLICES_DIR, `\$\{crawlerKey\}\.json`\);/);
    expect(body).toMatch(/recordPreviousRunSlice\(slicePath\);/);
    expect(body).toMatch(/const previousJobs = previousRunSliceJobs\(slicePath\);/);
    expect(body).toContain('classification: baseline-unavailable=');
  });

  it('writer scans stale claimant slices when the stable URL owner arrives later', () => {
    const body = fnBody(read('scripts/assemble-jobs-dataset.mjs'), 'export function writeJobsCrawlerSlice(');
    // The fleet is still scanned for stale claimants; since issue 12467 the
    // writer also declares that it owns one slice and writes the others only
    // through the single-owner writer (tests/scripts/slice-writer-sibling-slices).
    expect(body).toMatch(/sourceEntries: \[\.\.\.fleet\.entries, currentEntry\],\s+ownedEntries: \[currentEntry\],\s+apply: true,\s+writeSlice: fleet\.writeSlice,/);
  });

  it('judges completeness on the descriptions as the writer will store them', () => {
    const body = fnBody(read('scripts/assemble-jobs-dataset.mjs'), 'export function writeJobsCrawlerSlice(');
    expect(body).toContain('isIncomplete: (job) => isIncomplete(withWrittenDescriptions(job))');
    // The in-place normalization uses the same helper, so the view cannot drift.
    expect(body).toContain('const normalized = writtenDescriptionText(job.description);');
  });

  it('premise: a repeated paragraph in the raw crawl reads as an incomplete record', () => {
    // Senevita, 2026-10-15: the crawl repeats paragraphs the stored slice no
    // longer has; the description grows past 1/0.55 of the source-locale slot.
    const paragraph = 'Senevita ist die grösste integrierte Anbieterin von Dienstleistungen im Alter und beschäftigt rund 4000 Mitarbeitende in der ganzen Schweiz.';
    const stored = [paragraph, 'Wir suchen eine diplomierte Pflegefachperson HF mit Freude an der Arbeit mit älteren Menschen.'].join('\n\n');
    const raw = [paragraph, paragraph, paragraph, 'Wir suchen eine diplomierte Pflegefachperson HF mit Freude an der Arbeit mit älteren Menschen.'].join('\n\n');
    const job = (description: string) => ({
      title: 'Dipl. Pflegefachperson HF',
      sourceLang: 'de',
      description,
      titleByLocale: { it: 'Infermiere/a diplomato/a SSS', en: 'Registered nurse HF', de: 'Dipl. Pflegefachperson HF', fr: 'Infirmier/ère diplômé/e ES' },
      descriptionByLocale: {
        de: stored,
        it: 'Senevita è il più grande fornitore integrato di servizi per la terza età e impiega circa 4000 collaboratori in tutta la Svizzera. Cerchiamo un infermiere diplomato SSS.',
        en: 'Senevita is the largest integrated provider of services for older people and employs around 4000 people throughout Switzerland. We are looking for a registered nurse HF.',
        fr: 'Senevita est le plus grand prestataire intégré de services aux personnes âgées et emploie environ 4000 collaborateurs dans toute la Suisse. Nous cherchons un infirmier diplômé ES.',
      },
    });
    expect(normalizeDescriptionBullets(cleanCrawlerArtifacts(raw))).toBe(stored);
    expect(isIncomplete(job(raw))).toBe(true);
    expect(isIncomplete(job(stored))).toBe(false);
  });

  it('translate-pending and the slice writer share ONE completeness predicate', () => {
    expect(read('scripts/relocalize-pending-jobs.mjs'))
      .toContain("import { isIncomplete } from './lib/translation-incomplete.mjs';");
    expect(read('scripts/assemble-jobs-dataset.mjs'))
      .toContain("import { isIncomplete } from './lib/translation-incomplete.mjs';");
    expect(read('scripts/relocalize-pending-jobs.mjs')).not.toMatch(/export function isIncomplete\(/);
  });
});
