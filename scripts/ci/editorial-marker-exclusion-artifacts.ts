import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { crc32, inflateRawSync } from 'node:zlib';
import { canonicalJson } from '../lib/canonical-json-digest.mjs';
import { createEditorialExclusionAttestation, verifyEditorialExclusionCohort } from './editorial-marker-exclusion-attestation.ts';
import { LOCALES } from './locale-publish-provenance.mjs';

type Cohort = Parameters<typeof verifyEditorialExclusionCohort>[0];
type Source = Cohort['source'];
type LocaleInput = Cohort['locales'][number];
type Artifact = LocaleInput['artifact'];
type Locale = NonNullable<LocaleInput['attestation']>['build']['locale'];
const locales = LOCALES as readonly Locale[];
type JsonRecord = Record<string, unknown>;
type Api = (endpoint: string, maximumBytes: number, paginate?: boolean) => Promise<Buffer>;

const ZIP_LIMIT = 128 * 1024;
const JSON_LIMIT = 64 * 1024;
const LIST_LIMIT = 8 * 1024 * 1024;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const execute = promisify(execFile);

function requireProof(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown): JsonRecord {
  requireProof(value !== null && typeof value === 'object' && !Array.isArray(value),
    'Expected a GitHub editorial artifact JSON object');
  return value as JsonRecord;
}

function parseJson(bytes: Buffer): unknown {
  return JSON.parse(decode.decode(bytes));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function exactIdentity(value: unknown): Artifact {
  const { id, name, digest } = record(value);
  requireProof(positiveInteger(id) && typeof name === 'string' && typeof digest === 'string'
    && /^sha256:[a-f0-9]{64}$/u.test(digest) && digest.length === 71, 'Invalid GitHub artifact identity');
  return { id, name, digest };
}

async function authenticatedGithubApi(endpoint: string, maximumBytes: number, paginate = false): Promise<Buffer> {
  try {
    const { stdout } = await execute('gh', [
      'api', '--hostname', 'github.com', '--method', 'GET', '--header', 'X-GitHub-Api-Version: 2022-11-28',
      ...(paginate ? ['--paginate', '--slurp'] : []), endpoint,
    ], { encoding: 'buffer', maxBuffer: maximumBytes, timeout: 60_000 });
    return stdout;
  } catch {
    throw new Error('Authenticated GitHub editorial artifact request failed');
  }
}

function timestamp(value: unknown): number {
  requireProof(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(value),
    'Missing GitHub attempt or artifact timestamp');
  const millis = Date.parse(value);
  requireProof(Number.isFinite(millis) && new Date(millis).toISOString() === value.replace('Z', '.000Z'),
    'Invalid GitHub attempt or artifact timestamp');
  return millis;
}

function admitArchive(zip: Buffer, member: string): Buffer {
  // The producer uploads one regular file. This format admits standard stored
  // and deflated members, including the data descriptor used by upload-artifact.
  requireProof(zip.length >= 22 && zip.length <= ZIP_LIMIT, 'Editorial ZIP size outside bound');
  const end = zip.length - 22;
  const u16 = (offset: number) => zip.readUInt16LE(offset);
  const u32 = (offset: number) => zip.readUInt32LE(offset);
  requireProof(u32(end) === 0x06054b50 && u16(end + 4) === 0 && u16(end + 6) === 0
    && u16(end + 8) === 1 && u16(end + 10) === 1 && u16(end + 20) === 0, 'Expected one-member editorial ZIP');
  const central = u32(end + 16);
  requireProof(central >= 30 && central + 46 <= end && central + u32(end + 12) === end
    && u32(central) === 0x02014b50 && u32(central + 42) === 0 && u16(central + 34) === 0,
  'Invalid editorial ZIP central directory');
  const name = Buffer.from(member);
  const nameLength = u16(central + 28);
  const flags = u16(central + 8);
  const method = u16(central + 10);
  const packed = u32(central + 20);
  const unpacked = u32(central + 24);
  const checksum = u32(central + 16);
  const attributes = u32(central + 38);
  const unixType = attributes >>> 28;
  requireProof(central + 46 + nameLength + u16(central + 30) + u16(central + 32) === end
    && nameLength === name.length && zip.subarray(central + 46, central + 46 + nameLength).equals(name)
    && (unixType === 0 || unixType === 8) && (attributes & 0x10) === 0,
  'Unexpected editorial ZIP member or file type');
  requireProof((flags & ~0x080e) === 0 && (method === 0 || method === 8)
    && unpacked > 0 && unpacked <= JSON_LIMIT && packed > 0 && packed <= ZIP_LIMIT,
  'Editorial ZIP compression or body size outside contract');
  requireProof(u32(0) === 0x04034b50 && u16(6) === flags && u16(8) === method && u16(26) === nameLength
    && zip.subarray(30, 30 + nameLength).equals(name), 'Editorial ZIP local member differs');
  const start = 30 + nameLength + u16(28);
  const finish = start + packed;
  requireProof(finish <= central, 'Editorial ZIP member extends beyond its local entry');
  if ((flags & 8) !== 0) {
    const descriptor = central - finish === 16 && u32(finish) === 0x08074b50 ? finish + 4 : finish;
    requireProof(descriptor + 12 === central
      && u32(descriptor) === checksum && u32(descriptor + 4) === packed && u32(descriptor + 8) === unpacked
      && u32(14) === 0 && u32(18) === 0 && u32(22) === 0, 'Invalid editorial ZIP data descriptor');
  } else {
    requireProof(finish === central && u32(14) === checksum && u32(18) === packed && u32(22) === unpacked,
      'Editorial ZIP local sizes differ');
  }
  const payload = zip.subarray(start, finish);
  let output = payload;
  if (method === 8) {
    const inflated = record(inflateRawSync(payload, { maxOutputLength: JSON_LIMIT, info: true }));
    requireProof(Buffer.isBuffer(inflated.buffer) && record(inflated.engine).bytesWritten === packed,
      'Unexpected bytes after editorial ZIP deflate stream');
    output = inflated.buffer;
  }
  requireProof(output.length === unpacked && crc32(output) === checksum, 'Invalid editorial ZIP member bytes');
  return output;
}

export async function retrieveEditorialExclusionArtifacts(
  { repository, source }: { repository: string; source: Source }, api: Api = authenticatedGithubApi,
): Promise<Cohort['locales']> {
  requireProof(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)
    && repository === repository.trim() && repository.split('/').every((name) => name !== '.' && name !== '..')
    && positiveInteger(Number(source.runId)) && String(Number(source.runId)) === source.runId
    && positiveInteger(Number(source.attempt)) && String(Number(source.attempt)) === source.attempt
    && source.sha.length === 40 && /^[a-f0-9]{40}$/u.test(source.sha)
    && source.buildId.length === 13 && /^[0-9]{13}$/u.test(source.buildId), 'Invalid editorial attempt identity');
  const actions = `repos/${repository}/actions`;
  const runPath = `${actions}/runs/${source.runId}`;
  const attempt = record(parseJson(await api(`${runPath}/attempts/${source.attempt}`, LIST_LIMIT)));
  const repo = record(attempt.repository);
  requireProof(repo.full_name === repository && positiveInteger(repo.id) && record(attempt.head_repository).id === repo.id
    && attempt.id === Number(source.runId) && attempt.run_attempt === Number(source.attempt)
    && attempt.head_sha === source.sha && attempt.head_branch === 'main'
    && (attempt.path === '.github/workflows/deploy.yml' || attempt.path === '.github/workflows/deploy.yml@main')
    && attempt.status === 'completed' && attempt.conclusion === 'success', 'GitHub source attempt did not match');
  const started = timestamp(attempt.run_started_at);
  const ended = timestamp(attempt.updated_at);
  requireProof(started <= ended, 'GitHub attempt timestamp interval is reversed');
  const pages = parseJson(await api(`${runPath}/artifacts?per_page=100`, LIST_LIMIT, true));
  requireProof(Array.isArray(pages) && pages.length > 0, 'Missing GitHub run artifact pages');
  const rows: JsonRecord[] = [];
  for (const page of pages) {
    const { artifacts, total_count } = record(page);
    requireProof(total_count === record(pages[0]).total_count && Array.isArray(artifacts), 'GitHub artifact listing changed');
    rows.push(...artifacts.map(record));
  }
  requireProof(rows.length === record(pages[0]).total_count, 'GitHub artifact listing is incomplete');
  const indexed = new Map<number, JsonRecord>();
  for (const row of rows) {
    requireProof(positiveInteger(row.id) && !indexed.has(row.id), 'Duplicate or invalid GitHub artifact ID');
    indexed.set(row.id, row);
  }
  const seen = new Set<number>();

  function inAttempt(row: JsonRecord): boolean {
    const created = timestamp(row.created_at);
    return created >= started && created <= ended;
  }

  function admitMetadata(row: JsonRecord, expectedName: string): Artifact {
    const identity = exactIdentity(row);
    const run = record(row.workflow_run);
    requireProof(identity.name === expectedName && row.expired === false && positiveInteger(row.size_in_bytes)
      && inAttempt(row) && run.id === attempt.id && run.repository_id === repo.id
      && run.head_repository_id === repo.id && run.head_branch === 'main' && run.head_sha === source.sha
      && !seen.has(identity.id), 'Artifact is duplicated or belongs to a different GitHub attempt');
    seen.add(identity.id);
    return identity;
  }

  async function readArchive(identity: Artifact, row: JsonRecord, member: string): Promise<string> {
    requireProof(positiveInteger(row.size_in_bytes) && row.size_in_bytes <= ZIP_LIMIT, 'Editorial ZIP metadata exceeds bound');
    const zip = await api(`${actions}/artifacts/${identity.id}/zip`, ZIP_LIMIT);
    requireProof(zip.length === row.size_in_bytes
      && `sha256:${createHash('sha256').update(zip).digest('hex')}` === identity.digest, 'Editorial ZIP size or digest differs');
    return decode.decode(admitArchive(zip, member));
  }

  return Promise.all(locales.map(async (locale): Promise<LocaleInput> => {
    const sidecarName = `editorial-marker-exclusion-${locale}-${source.runId}-${source.attempt}`;
    const sidecars = rows.filter(({ name }) => name === sidecarName);
    requireProof(sidecars.length === 1, `Missing or duplicate exact editorial sidecar for ${locale}`);
    const [sidecarRow] = sidecars;
    const sidecar = admitMetadata(sidecarRow, sidecarName);
    const sidecarBody = await readArchive(sidecar, sidecarRow, 'editorial-marker-exclusion.json');
    const rawAttestation = record(JSON.parse(sidecarBody));
    const build = record(rawAttestation.build);
    requireProof(sidecarBody === canonicalJson(rawAttestation)
      && build.runId === source.runId && build.attempt === source.attempt && build.sha === source.sha
      && build.buildId === source.buildId && build.locale === locale && typeof build.excluded === 'boolean', 'Editorial sidecar has a different build or noncanonical JSON');

    const sourceName = locale === 'it' ? `it-publish-root-${source.runId}` : `locale-shard-source-${locale}-${source.runId}`;
    const provenanceName = `locale-publish-provenance-${locale}-${source.runId}`;
    requireProof([sourceName, provenanceName].every((name) => rows.filter((row) => row.name === name && inAttempt(row)).length === 1),
      'Missing or duplicate editorial source artifacts in the exact attempt');
    const sourceRef = exactIdentity(rawAttestation.sourceArtifact);
    const provenanceRef = exactIdentity(rawAttestation.provenanceArtifact);
    const sourceRow = indexed.get(sourceRef.id);
    const provenanceRow = indexed.get(provenanceRef.id);
    requireProof(sourceRow && provenanceRow, 'Missing editorial source root or provenance artifact ID');
    const artifact = admitMetadata(sourceRow, sourceName);
    const provenanceArtifact = admitMetadata(provenanceRow, provenanceName);
    requireProof(sourceRef.name === artifact.name && sourceRef.digest === artifact.digest
      && provenanceRef.name === provenanceArtifact.name && provenanceRef.digest === provenanceArtifact.digest,
    'Editorial sidecar artifact identity differs from GitHub');
    const provenanceBody = await readArchive(provenanceArtifact, provenanceRow, `${locale}.json`);
    const provenance = record(JSON.parse(provenanceBody));
    requireProof(provenanceBody === `${JSON.stringify(provenance, null, 2)}\n`
      && provenance.locale === locale && provenance.artifactName === sourceName, 'Invalid editorial provenance encoding or artifact name');
    const verified = { provenance: { ...provenance, locale, artifactName: sourceName }, artifact, provenanceArtifact };
    const attestation = createEditorialExclusionAttestation({
      ...source, locale, excluded: build.excluded,
    }, verified);
    requireProof(canonicalJson(rawAttestation) === canonicalJson(attestation), 'Editorial sidecar schema or source digest differs');
    return { ...verified, attestation };
  }));
}
