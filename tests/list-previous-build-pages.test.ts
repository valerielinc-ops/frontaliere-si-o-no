// @vitest-environment node
/**
 * The pages of the previous build, listed for a build whose first-seen ledger
 * does not have them yet: which run is «the previous build», what the list
 * holds, and that nothing here can stop a build or touch the ledger.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  PREVIOUS_BUILD_LOCALES,
  manifestPagePaths,
  pageManifestArtifactName,
  pathsMissingFromLedger,
  selectPreviousBuild,
} from '../scripts/ci/list-previous-build-pages.mjs';
import {
  URL_FIRST_SEEN_DIR,
  URL_FIRST_SEEN_PREVIOUS_BUILD_FILE,
  writeFirstSeenShards,
} from '../scripts/lib/url-first-seen-store.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/ci/list-previous-build-pages.mjs');

let root = '';
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'previous-build-pages-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const run = (databaseId: number, createdAt: string, over: Record<string, string> = {}) =>
  ({ databaseId, createdAt, event: 'workflow_dispatch', conclusion: 'success', headSha: 'a'.repeat(40), ...over });

describe('selectPreviousBuild', () => {
  it('takes the newest green build, whatever the order of the answer', () => {
    const runs = [run(1, '2026-01-01T00:00:00Z'), run(3, '2026-01-03T00:00:00Z'), run(2, '2026-01-02T00:00:00Z')];
    expect(selectPreviousBuild(runs, 9)?.databaseId).toBe(3);
  });

  it('skips the queue checks, the red runs and the run that asks', () => {
    const runs = [
      run(5, '2026-01-05T00:00:00Z'),
      run(4, '2026-01-04T00:00:00Z', { event: 'schedule' }),
      run(3, '2026-01-03T00:00:00Z', { conclusion: 'failure' }),
      run(2, '2026-01-02T00:00:00Z'),
    ];
    expect(selectPreviousBuild(runs, '5')?.databaseId).toBe(2);
    expect(selectPreviousBuild([], '5')).toBeNull();
  });
});

describe('manifestPagePaths', () => {
  it('gives ledger keys, of this site only and once each', () => {
    const entries = [
      { url: 'https://frontaliereticino.ch/de/arbeit-wettingen-filialleiter/' },
      { url: 'https://frontaliereticino.ch/de/arbeit-wettingen-filialleiter/' },
      { url: 'https://example.org/de/arbeit/' },
      {},
    ];
    expect([...manifestPagePaths({ entries })]).toEqual(['/de/arbeit-wettingen-filialleiter']);
  });

  it('refuses a file that is not a page manifest', () => {
    expect(() => manifestPagePaths({})).toThrow(/no entries/);
  });
});

const ledgerDir = () => path.join(root, URL_FIRST_SEEN_DIR);
const listFile = () => path.join(root, URL_FIRST_SEEN_PREVIOUS_BUILD_FILE);
const ledgerBytes = () => fs.readdirSync(ledgerDir()).sort().map((name) => fs.readFileSync(path.join(ledgerDir(), name), 'utf8'));

describe('pathsMissingFromLedger', () => {
  it('keeps what no shard has', () => {
    writeFirstSeenShards(ledgerDir(), [['/de/alt', '2026-01-01'], ['/fr/ancien', '2026-01-01']]);
    expect(pathsMissingFromLedger(ledgerDir(), ['/fr/nouveau', '/de/alt', '/de/neu', '/fr/ancien'])).toEqual(['/de/neu', '/fr/nouveau']);
  });
});

/** Runs the script in `root` with a `gh` that answers from files. */
function runScript({ runs, manifests }: { runs: unknown[]; manifests: Record<string, string[]> }) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'runs.json'), JSON.stringify(runs));
  for (const [name, urls] of Object.entries(manifests)) {
    fs.writeFileSync(path.join(bin, `${name}.json`), JSON.stringify({ entries: urls.map((url) => ({ url: `https://frontaliereticino.ch${url}` })) }));
  }
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/bash
here="$(dirname "$0")"
if [ "$2" = list ]; then
  while [ $# -gt 0 ]; do case "$1" in --limit) limit="$2"; shift ;; esac; shift; done
  "$NODE" -e 'const [file, limit] = process.argv.slice(1); process.stdout.write(JSON.stringify(JSON.parse(require("fs").readFileSync(file, "utf8")).slice(0, Number(limit))))' "$here/runs.json" "$limit"
  exit 0
fi
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift ;; --dir) dir="$2"; shift ;; esac; shift; done
[ -f "$here/$name.json" ] || { echo "no artifact matches" >&2; exit 1; }
mkdir -p "$dir" && cp "$here/$name.json" "$dir/\${name%-*}.json"
`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  return spawnSync(process.execPath, [SCRIPT], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NODE: process.execPath, GITHUB_REPOSITORY: 'owner/repo', GITHUB_RUN_ID: '9', RUNNER_TEMP: root },
  });
}

describe('the script', () => {
  const runs = [run(7, new Date().toISOString())];

  it('writes the pages the ledger lacks and leaves the ledger alone', () => {
    writeFirstSeenShards(ledgerDir(), [['/de/alt', '2026-01-01']]);
    const before = ledgerBytes();
    const result = runScript({
      runs,
      manifests: {
        [pageManifestArtifactName('en', 7)]: ['/en/new/'],
        [pageManifestArtifactName('de', 7)]: ['/de/alt/', '/de/neu/'],
        [pageManifestArtifactName('fr', 7)]: ['/fr/nouveau/'],
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('4 pages, 3 not in the ledger yet');
    const listed = JSON.parse(fs.readFileSync(listFile(), 'utf8')) as Record<string, string>;
    expect(Object.keys(listed)).toEqual(['/de/neu', '/en/new', '/fr/nouveau']);
    for (const date of Object.values(listed)) expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ledgerBytes()).toEqual(before);
  });

  it('finds the last real build behind a week of green queue checks', () => {
    writeFirstSeenShards(ledgerDir(), []);
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const queueChecks = Array.from({ length: 170 }, (_, index) => run(1000 - index, minutesAgo(index), { event: 'schedule' }));
    const result = runScript({
      runs: [...queueChecks, run(7, minutesAgo(200))],
      manifests: Object.fromEntries(PREVIOUS_BUILD_LOCALES.map((locale) => [pageManifestArtifactName(locale, 7), [`/${locale}/new/`]])),
    });
    expect(result.stdout).toContain('[previous-build-pages] build 7 ');
    expect(Object.keys(JSON.parse(fs.readFileSync(listFile(), 'utf8')))).toHaveLength(3);
  });

  it('warns and lets the build go on when a list is missing or there is no build', () => {
    writeFirstSeenShards(ledgerDir(), []);
    for (const input of [{ runs, manifests: { [pageManifestArtifactName('en', 7)]: ['/en/new/'] } }, { runs: [], manifests: {} }]) {
      const result = runScript(input);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('::warning title=First-seen ledger::');
      expect(fs.existsSync(listFile())).toBe(false);
    }
  });
});

describe('deploy.yml', () => {
  type Step = { name?: string; run?: string; with?: { name?: string } };
  const { jobs } = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8')) as { jobs: Record<string, { steps: Step[] }> };
  const prep = jobs.prep.steps;
  const at = (needle: string) => prep.findIndex((step) => String(step.run ?? '').includes(needle));

  it('lists the pages before the first reader of the ledger and before data/ is packed', () => {
    const listing = at('scripts/ci/list-previous-build-pages.mjs');
    expect(listing).toBeGreaterThan(-1);
    expect(at('generate-related-search-clusters-summary.ts')).toBeGreaterThan(listing);
    expect(at('prepared-snapshot.tgz')).toBeGreaterThan(listing);
  });

  it('uploads the lists under the names the script asks for', () => {
    const uploaded = jobs['build-locale'].steps.map((step) => String(step.with?.name ?? ''));
    for (const locale of PREVIOUS_BUILD_LOCALES) {
      const name = pageManifestArtifactName(locale, '${{ github.run_id }}').replace(`-${locale}-`, '-${{ matrix.locale }}-');
      expect(uploaded).toContain(name);
    }
  });
});
