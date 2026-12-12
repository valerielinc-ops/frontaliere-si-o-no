import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { expect, test } from 'vitest';
import {
  createEditorialExclusionAttestation, verifyEditorialExclusionCohort,
} from '../scripts/ci/editorial-marker-exclusion-attestation';
import { retrieveEditorialExclusionArtifacts } from '../scripts/ci/editorial-marker-exclusion-artifacts';
import { createLocalePublishProvenance, PUBLISH_CONTRACT_VERSION } from '../scripts/ci/locale-publish-provenance.mjs';
import { canonicalJson } from '../scripts/lib/canonical-json-digest.mjs';

const repository = 'test-org/test-repo';
const source = { runId: '123', attempt: '2', sha: 'a'.repeat(40), buildId: String(Date.now()) };
const locales = ['it', 'en', 'de', 'fr'] as const;
const actions = `repos/${repository}/actions`;
const run = `${actions}/runs/${source.runId}`;
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const digest = (zip: Buffer) => `sha256:${createHash('sha256').update(zip).digest('hex')}`;

function zip(member: string, content: string, compressed = true): Buffer {
  const name = Buffer.from(member);
  const data = Buffer.from(content);
  const packed = compressed ? deflateRawSync(data) : data;
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(name.length, 26);
  const descriptor = Buffer.alloc(compressed ? 16 : 0);
  if (compressed) {
    local.writeUInt16LE(8, 6);
    local.writeUInt16LE(8, 8);
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(packed.length, 8);
    descriptor.writeUInt32LE(data.length, 12);
  } else {
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
  }
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 6);
  if (compressed) {
    central.writeUInt16LE(8, 8);
    central.writeUInt16LE(8, 10);
  }
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0x81a40000, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + packed.length + descriptor.length, 16);
  return Buffer.concat([local, name, packed, descriptor, central, name, end]);
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'editorial-marker-artifact-'));
  const zipFiles = new Map<number, Buffer>();
  const attempt = {
    id: 123, run_attempt: 2, head_sha: source.sha, head_branch: 'main', path: '.github/workflows/deploy.yml',
    status: 'completed', conclusion: 'success', repository: { id: 99, full_name: repository },
    head_repository: { id: 99 }, run_started_at: '2026-07-01T03:00:00Z', updated_at: '2026-07-01T04:00:00Z',
  };
  const metadata = (id: number, name: string, bytes: Buffer) => ({
    id, name, digest: digest(bytes), size_in_bytes: bytes.length, expired: false, created_at: '2026-07-01T03:05:00Z',
    workflow_run: { id: 123, repository_id: 99, head_repository_id: 99, head_branch: 'main', head_sha: source.sha },
  });
  const rows: Array<ReturnType<typeof metadata>> = [];
  const sidecarContents: string[] = [];
  try {
    writeFileSync(join(dir, 'build-id.txt'), source.buildId);
    for (const [index, locale] of locales.entries()) {
      const provenance = createLocalePublishProvenance({
        locale, sourceRunId: source.runId, sourceSha: source.sha, deployBuildId: source.buildId,
        artifactRunId: source.runId, distDir: dir, runnerTemp: dir, publishContractVersion: PUBLISH_CONTRACT_VERSION,
        outcomes: { build: 'success', validate: 'success', sourceArtifact: 'success' },
      });
      const root = metadata(100 + index, provenance.artifactName, Buffer.from('root fixture bytes'));
      const provenanceZip = zip(`${locale}.json`, `${JSON.stringify(provenance, null, 2)}\n`, index !== 0);
      const prov = metadata(200 + index, `locale-publish-provenance-${locale}-123`, provenanceZip);
      const artifact = { id: root.id, name: root.name, digest: root.digest };
      const provenanceArtifact = { id: prov.id, name: prov.name, digest: prov.digest };
      const attestation = createEditorialExclusionAttestation({ ...source, locale, excluded: locale !== 'de' },
        { artifact, provenance, provenanceArtifact });
      const content = canonicalJson(attestation);
      sidecarContents.push(content);
      const sidecarZip = zip('editorial-marker-exclusion.json', content);
      const sidecar = metadata(300 + index, `editorial-marker-exclusion-${locale}-123-2`, sidecarZip);
      rows.push(root, prov, sidecar);
      zipFiles.set(prov.id, provenanceZip);
      zipFiles.set(sidecar.id, sidecarZip);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const calls: string[] = [];
  const api = async (endpoint: string, maximum: number, paginate?: boolean): Promise<Buffer> => {
    calls.push(endpoint);
    if (endpoint === `${run}/attempts/2`) return json(attempt);
    if (endpoint === `${run}/artifacts?per_page=100`) {
      expect(paginate).toBe(true);
      return json([{ artifacts: rows.slice(0, 6), total_count: rows.length }, { artifacts: rows.slice(6), total_count: rows.length }]);
    }
    expect(maximum).toBe(128 * 1024);
    const bytes = zipFiles.get(Number(endpoint.split('/').at(-2)));
    if (!bytes) throw new Error('Unexpected archive download');
    return bytes;
  };
  const replaceSidecar = (bytes: Buffer) => {
    const row = rows.find(({ id }) => id === 300)!;
    row.size_in_bytes = bytes.length;
    row.digest = digest(bytes);
    zipFiles.set(300, bytes);
  };
  return { api, attempt, rows, zipFiles, calls, sidecarContents, replaceSidecar };
}

test('lists all pages and independently joins exact sidecars, source roots and provenance IDs', async () => {
  const evidence = fixture();
  // An unrelated prior-attempt archive may retain a legacy name.
  evidence.rows.push({ ...evidence.rows[0], id: 900, created_at: '2026-07-01T02:00:00Z' });
  const actual = await retrieveEditorialExclusionArtifacts({ repository, source }, evidence.api);
  expect(actual.map((item) => item.provenance.locale)).toEqual(locales);
  expect(verifyEditorialExclusionCohort({
    source, sourceRunAttempt: '2', locales: actual,
    sourcePlan: { allowed: true, sourceConclusion: 'success', sourceRunId: source.runId, sourceSha: source.sha,
      buildId: source.buildId, tailLocales: [...locales] },
  }).excludedLocales).toEqual(['it', 'en', 'fr']);
  expect(evidence.calls.filter((call) => call.endsWith('/zip'))).toHaveLength(8);
  expect(evidence.calls.some((call) => call.endsWith('/100/zip'))).toBe(false);
});

test('rejects mismatched attempts, missing sidecars and duplicate rows or current legacy names', async () => {
  for (const mutate of [
    (testCase: ReturnType<typeof fixture>) => { testCase.attempt.run_attempt = 1; },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows[2].name = 'editorial-marker-exclusion-it-123-1'; },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows.push({ ...testCase.rows[2] }); },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows.push({ ...testCase.rows[2], id: 901 }); },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows.push({ ...testCase.rows[0], id: 902 }); },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows[0].created_at = '2026-07-01T02:00:00Z'; },
    (testCase: ReturnType<typeof fixture>) => { testCase.rows[1].expired = true; },
  ]) {
    const evidence = fixture();
    mutate(evidence);
    await expect(retrieveEditorialExclusionArtifacts({ repository, source }, evidence.api)).rejects.toThrow();
  }
});

test('rejects corrupt digests, nested members, symlinks, oversized bodies and contradictory sidecars', async () => {
  for (const mutate of [
    (testCase: ReturnType<typeof fixture>) => { testCase.zipFiles.get(300)![35] ^= 1; },
    (testCase: ReturnType<typeof fixture>) => { testCase.replaceSidecar(zip('../editorial-marker-exclusion.json', '{}')); },
    (testCase: ReturnType<typeof fixture>) => {
      const bytes = zip('editorial-marker-exclusion.json', '{}');
      const central = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt32LE(0xa1ff0000, central + 38);
      testCase.replaceSidecar(bytes);
    },
    (testCase: ReturnType<typeof fixture>) => {
      testCase.replaceSidecar(zip('editorial-marker-exclusion.json', 'x'.repeat(65 * 1024)));
    },
    (testCase: ReturnType<typeof fixture>) => {
      const old = JSON.parse(testCase.sidecarContents[0]);
      old.build.attempt = '1';
      testCase.replaceSidecar(zip('editorial-marker-exclusion.json', canonicalJson(old)));
    },
    (testCase: ReturnType<typeof fixture>) => {
      testCase.replaceSidecar(zip('editorial-marker-exclusion.json', '{"schemaVersion":1,' + testCase.sidecarContents[0].slice(1)));
    },
  ]) {
    const evidence = fixture();
    mutate(evidence);
    await expect(retrieveEditorialExclusionArtifacts({ repository, source }, evidence.api)).rejects.toThrow();
  }
});
