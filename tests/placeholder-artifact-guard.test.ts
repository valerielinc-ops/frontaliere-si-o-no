// @vitest-environment node
/**
 * No crawler persists a program value where a word should be.
 *
 * Seen live on 2026-12-24: «F[object Object]B and Events Intern» (a PDF reader,
 * fixed at the source by #23204) with slugs `f-object-object-b-…` left behind,
 * and `…-hilcona-undefined` slugs pinned in the registry. The guard sits at the
 * common points: the slice writer every crawler crosses, the published-slug
 * rule and the registry pin.
 *
 * The writer cases run the REAL writer in a child process on a temporary copy
 * of its import closure (scheme of slice-writer-observation-heartbeat.test.ts):
 * no crawler slice is read and no tracked file is touched. Nothing here imports
 * the detection module (tests/placeholder-artifact-detection.test.ts does), so
 * against older sources the cases fail on behaviour.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSEMBLE_AUX_DATA_INPUTS, listAssembleCodeClosure } from '../scripts/assemble-jobs-dataset.mjs';
import { registryPinnedLocaleSlug } from '../scripts/lib/dedicated-crawler-common.mjs';
import { mayReplacePublishedSlug } from '../scripts/lib/published-slug-stability.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'festival-osservato';
// Where the dependencies really are: a linked worktree has no packages of its own.
const [MODULES_PARENT] = createRequire(import.meta.url).resolve('html-entities').split(`${path.sep}node_modules${path.sep}`);

type Job = Record<string, any>;

let tmpRoot = '';

const description = (n: number) => [
  'Per', 'il', 'nostro', 'festival', 'cerchiamo', 'una', 'persona', 'motivata', 'con', 'esperienza', 'nella',
  'gestione', 'degli', 'eventi', 'e', 'nella', 'accoglienza', 'del', 'pubblico', 'Le', 'mansioni',
  'comprendono', 'la', 'preparazione', 'delle', 'sale', 'il', 'controllo', 'degli', 'accessi', 'e', 'il',
  'supporto', 'alla', 'direzione', 'Offriamo', 'un', 'team', 'collegiale', 'orari', 'regolari', 'e', 'una',
  'formazione', 'accurata', 'Riferimento', String(n),
].join(' ');

function posting(n: number, title: string, slug: string, overrides: Job = {}): Job {
  return {
    id: `${KEY}-${n}`,
    url: `https://jobs.festival-osservato.invalid/job/91${n}`,
    slug,
    slugByLocale: { it: slug },
    company: 'Festival Osservato',
    companyKey: KEY,
    title,
    sourceLang: 'it',
    titleByLocale: { it: title },
    description: description(n),
    descriptionByLocale: { it: description(n) },
    location: 'Locarno',
    addressLocality: 'Locarno',
    canton: 'TI',
    postedDate: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10),
    source: 'Dedicated Parser',
    ...overrides,
  };
}

function sliceFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === `${KEY}.json`) found.push(abs);
    }
  };
  walk(tmpRoot);
  return found;
}

/** One crawler run = one process: the writer takes the slice on disk as previous. */
function crawlerRun(fresh: Job[]): Job[] {
  fs.writeFileSync(path.join(tmpRoot, 'fresh.json'), JSON.stringify(fresh));
  fs.writeFileSync(path.join(tmpRoot, 'write-slice.mjs'), [
    "import fs from 'node:fs';",
    "import { writeJobsCrawlerSlice } from './scripts/assemble-jobs-dataset.mjs';",
    `writeJobsCrawlerSlice('${KEY}', JSON.parse(fs.readFileSync('fresh.json', 'utf8')));`,
  ].join('\n'));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === 'GOOGLE_APPLICATION_CREDENTIALS' || key === 'GITHUB_ACTIONS' || key === 'GITHUB_RUN_ID') continue;
    env[key] = value;
  }
  const result = spawnSync(process.execPath, ['write-slice.mjs'], {
    cwd: tmpRoot,
    env: { ...env, SKIP_OWNERSHIP_GUARD: '1', CRAWLER_SLICE_ONLY: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error(`write-slice.mjs exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  // The rows a later run no longer lists go to the archive, a file of the same name.
  const files = sliceFiles().filter((file) => !file.includes(`${path.sep}expired${path.sep}`));
  expect(files, `exactly one ${KEY}.json written`).toHaveLength(1);
  return JSON.parse(fs.readFileSync(files[0], 'utf8')).jobs as Job[];
}

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slice-writer-placeholder-'));
  for (const abs of listAssembleCodeClosure()) {
    if (!fs.existsSync(abs) || !abs.startsWith(REPO_ROOT + path.sep)) continue;
    const dest = path.join(tmpRoot, path.relative(REPO_ROOT, abs));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
  }
  for (const rel of ASSEMBLE_AUX_DATA_INPUTS) {
    const src = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(src)) continue;
    const stat = fs.statSync(src);
    if (stat.isFile() && stat.size > 1_000_000) continue;
    fs.mkdirSync(path.dirname(path.join(tmpRoot, rel)), { recursive: true });
    fs.cpSync(src, path.join(tmpRoot, rel), { recursive: true });
  }
  fs.symlinkSync(path.join(MODULES_PARENT, 'node_modules'), path.join(tmpRoot, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ type: 'module' }));
});

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('slice writer: no placeholder value is persisted, and no ad is dropped', () => {
  it('keeps the previous good title, repairs a new ad and moves the broken slug to previousSlugs', () => {
    const good = posting(1, 'F&B and Events Intern', 'f-b-and-events-intern-locarno-festival-osservato-ch');
    crawlerRun([good]);

    const brokenSlug = 'f-object-object-b-and-events-intern-locarno-festival-osservato-ch';
    const newSlug = 'addetto-sala-locarno-festival-osservato-undefined';
    const written = crawlerRun([
      posting(1, 'F[object Object]B and Events Intern', brokenSlug),
      posting(2, 'Addetto sala undefined', newSlug),
    ]);

    const byId = new Map(written.map((job) => [job.id, job]));
    expect(written).toHaveLength(2);

    const first = byId.get(`${KEY}-1`)!;
    expect(first.title).toBe('F&B and Events Intern');
    expect(first.titleByLocale.it).toBe('F&B and Events Intern');
    expect(first.slug).not.toContain('object');
    expect(first.slugByLocale.it).toBe(first.slug);
    expect(first.previousSlugsByLocale.it).toContain(brokenSlug);

    const second = byId.get(`${KEY}-2`)!;
    expect(second.title).toBe('Addetto sala');
    expect(second.slug).toBe('addetto-sala-festival-osservato-locarno');
    expect(second.previousSlugsByLocale.it).toContain(newSlug);
  });
});

describe('slice writer: a text made only of a program value', () => {
  const onlyArtifact = (n: number, title: string, overrides: Job = {}) => posting(
    n,
    title,
    `posizione-${n}-locarno-festival-osservato-ch`,
    overrides,
  );

  it('leaves the description empty when there is no earlier one', () => {
    const written = crawlerRun([
      onlyArtifact(11, 'Cassiera di biglietteria', {
        description: '[object Object]',
        descriptionByLocale: { it: '[object Object]', de: 'undefined' },
      }),
    ]);
    const job = written.find((row) => row.id === `${KEY}-11`)!;
    expect(job.title).toBe('Cassiera di biglietteria');
    expect(job.description).toBe('');
    expect(job.descriptionByLocale.it).toBe('');
    expect(job.descriptionByLocale.de).toBe('');
  });

  it('takes the title from another language, else from the source address', () => {
    const written = crawlerRun([
      onlyArtifact(12, 'undefined', {
        titleByLocale: { it: 'undefined', de: 'Kassierin Ticketschalter' },
      }),
      onlyArtifact(13, '[object Object]', {
        url: 'https://jobs.festival-osservato.invalid/stellen/tecnico-luci-e-suono/4471',
      }),
    ]);
    const byId = new Map(written.map((job) => [job.id, job]));
    expect(byId.get(`${KEY}-12`)!.title).toBe('Kassierin Ticketschalter');
    expect(byId.get(`${KEY}-12`)!.titleByLocale.it).toBe('Kassierin Ticketschalter');
    expect(byId.get(`${KEY}-13`)!.title).toBe('Tecnico luci e suono');
    expect(byId.get(`${KEY}-13`)!.titleByLocale.it).toBe('Tecnico luci e suono');
  });

  it('does not publish a new ad with no name at all and keeps the one already online', () => {
    const online = posting(14, 'Responsabile accoglienza', 'responsabile-accoglienza-locarno-festival-osservato-ch');
    crawlerRun([online]);

    const written = crawlerRun([
      posting(14, 'undefined', online.slug),
      onlyArtifact(15, '[object Object]'),
      posting(16, 'Macchinista di sala', 'macchinista-di-sala-locarno-festival-osservato-ch'),
    ]);
    const ids = written.map((job) => job.id);
    expect(ids).toContain(`${KEY}-16`);
    expect(ids).not.toContain(`${KEY}-15`);
    const kept = written.find((job) => job.id === `${KEY}-14`)!;
    expect(kept.title).toBe('Responsabile accoglienza');
    expect(kept.titleByLocale.it).toBe('Responsabile accoglienza');
    expect(JSON.stringify(written)).not.toMatch(/\[object Object\]|"undefined"/);
  });
});

describe('a broken slug is not a published name to defend', () => {
  const job = { title: 'Betriebsmechaniker', company: 'Bell Schweiz AG', location: 'Oensingen' };
  // Employer and town are in the slug, so only the artifact makes it replaceable.
  const broken = 'betriebsmechaniker-bell-schweiz-ag-oensingen-undefined';

  it('may be replaced even when it was served', () => {
    expect(mayReplacePublishedSlug(broken, { company: job.company, location: job.location }, { job, locale: 'de' }))
      .toBe(true);
  });

  it('is not restored by the registry pin', () => {
    const registered = { canonicalSlug: broken, slugByLocale: { de: broken } };
    expect(registryPinnedLocaleSlug(registered, 'de', 'de', {
      titleByLocale: { de: job.title }, company: job.company, location: job.location, sourceTitle: job.title,
    })).toBeNull();
  });
});
