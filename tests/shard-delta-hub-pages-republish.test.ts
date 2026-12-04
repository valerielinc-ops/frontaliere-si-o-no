import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANIFEST_VERSION, PAGE_KINDS } from '../build-plugins/shared/incrementalManifest.mjs';
import { JOBS_SEO_EMITTER_KINDS } from '../build-plugins/shared/incrementalHtmlReuse.mjs';

// Proof that a CODE-only change to the hub pages is republished by the shard
// delta. The delta keys manifest-covered pages on their INPUT hash (job pages
// and search clusters); the canton hubs, the recency hubs and the home are
// emitted straight by their plugins, are not in the manifest, and therefore
// land in unmanifested-files.txt, which shard_delta_apply_source_tree overlays
// on every push (it compares blob ids, so only changed bytes are written).
// The end-to-end counterpart on the push script is the "unmanifested-overlay"
// case in tests/shard-delta-push.test.ts.

const TOOL = join(process.cwd(), 'scripts/ci/shard-manifest-delta.mjs');
const SCOPE = 'cerca-lavoro-ticino';
const JOB_PAGES = ['job-a', 'job-b'];
const HUB_PAGES = ['', 'ultimi-3-giorni', 'da-ieri'];
// A real build always records the jobs emitter fingerprint (render identity of
// the job pages). Without it the planner cannot vouch for the published bytes
// and re-evaluates every manifest page: that is the render-fingerprint guard,
// not an input change, so the fixture must carry it like a real manifest.
const EMITTER = Object.fromEntries(JOBS_SEO_EMITTER_KINDS.map((kind: string) => [kind, `${kind}@render-v1`]));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function workspace(hubHtml: string): string {
  const root = mkdtempSync(join(tmpdir(), 'shard-hub-republish-'));
  roots.push(root);
  for (const page of [...JOB_PAGES, ...HUB_PAGES]) {
    const dir = join(root, 'dist', SCOPE, page);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), page === '' || HUB_PAGES.includes(page) ? hubHtml : `<html>${page}</html>`);
  }
  return root;
}

function writeManifest(file: string): void {
  const lines = [JSON.stringify({ type: 'header', manifestVersion: MANIFEST_VERSION, format: 'jsonl', locale: 'it' })];
  lines.push(JSON.stringify({ type: 'kind', kind: 'active-job', templateVersion: 'active-job@1', sourceVersion: 'input@1', state: 'live' }));
  for (const page of JOB_PAGES) lines.push(JSON.stringify({ path: `${SCOPE}/${page}/`, hash: sha(`input:${page}`) }));
  const byKind = Object.fromEntries((PAGE_KINDS as readonly string[]).map((kind) => [kind, kind === 'active-job' ? JOB_PAGES.length : 0]));
  lines.push(JSON.stringify({ type: 'footer', counts: { total: JOB_PAGES.length, byKind }, jobsSeoEmitterFingerprint: EMITTER }));
  writeFileSync(file, `${lines.join('\n')}\n`);
}

function run(root: string, args: string[], out: string) {
  const result = spawnSync(process.execPath, [TOOL, `--scope=${SCOPE}`, `--source-root=${join(root, 'dist')}`, `--out=${out}`, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${result.stdout}${result.stderr}`);
  const list = (name: string) => readFileSync(join(out, name), 'utf8').split('\0').filter(Boolean);
  return { changed: list('changed.txt'), unmanifested: list('unmanifested-files.txt'), snapshot: readFileSync(join(out, 'snapshot.jsonl'), 'utf8') };
}

describe('shard delta: a code change on a hub page is republished', () => {
  it('hub and recency pages are outside the manifest, so every push overlays them even with identical job inputs', () => {
    // Same manifest (same job input hashes) on both pushes; only the hub HTML
    // differs, as after a template change.
    const root = workspace('<html>hub v2 with recency link</html>');
    writeManifest(join(root, 'current.jsonl'));
    const published = run(root, [`--current=${join(root, 'current.jsonl')}`, '--snapshot-only'], join(root, 'publish'));
    writeFileSync(join(root, 'sidecar.jsonl'), published.snapshot);
    const plan = run(root, [`--current=${join(root, 'current.jsonl')}`, `--previous=${join(root, 'sidecar.jsonl')}`], join(root, 'plan'));

    // Manifest-covered job pages: unchanged input, nothing to rewrite.
    expect(plan.changed).toEqual([]);
    // The hub pages are not covered: they are all handed to the overlay.
    expect(plan.unmanifested).toEqual(expect.arrayContaining([
      'index.html',
      'ultimi-3-giorni/index.html',
      'da-ieri/index.html',
    ].map((p) => p)));
    expect(plan.unmanifested.some((p) => p.startsWith('job-'))).toBe(false);
  });
});
