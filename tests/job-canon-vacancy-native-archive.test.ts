import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createSectionManifest } from '../scripts/ci/shard-content-manifest.mjs';
import { composePublishedArtifactProof } from '../scripts/lib/job-canon-vacancy-artifact-proof.mjs';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

it('requires exact regular native TAR membership and one provider ZIP entry for the scoped alias', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'job-canon-native-archive-'));
  try {
    const prefix = 'cerca-lavoro-sciaffusa';
    const target = `/${prefix}/current-fixture-vacancy/`;
    const source = `/${prefix}/previous-fixture-vacancy/`;
    const member = target.slice(1) + 'index.html';
    const file = path.join(root, member);
    const body = Buffer.from('<html><body>Owned vacancy fixture.</body></html>');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Vacancy fixture');
    git('config', 'user.email', 'vacancy-fixture@example.invalid');
    git('add', '--', member);
    git('commit', '-qm', 'Fixture native shard');
    const commit = git('rev-parse', 'HEAD');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const blob = git('rev-parse', `${commit}:${member}`);
    const sourceCommit = 'a'.repeat(40);
    const sourceRunId = '12345';
    const sourceRunAttempt = '1';
    const artifactRunId = '54321';
    const artifactName = 'fixture-native-shard';
    const generation = String(Date.now());
    const ownerId = 'fixture-owner';
    const tar = path.join(root, 'section-shard.tar');
    const zip = path.join(root, 'provider.zip');
    execFileSync('tar', ['-C', root, '-cf', tar, prefix]);
    execFileSync('zip', ['-q', '-j', zip, tar]);
    const manifest = createSectionManifest({
      root: path.join(root, prefix), prefix, locale: 'it', section: 'sciaffusa',
      sourceRunId, sourceSha: sourceCommit, artifactRunId, tarPath: tar,
    });
    const scopeBytes = json({ version: 1, sourceCommit, generation, targets: [{ target, ownerId, sources: [source] }] });
    const scopeSha = sha(scopeBytes);
    const key = `${artifactRunId}:${artifactName}:it:sciaffusa`;
    const argsFor = (sectionTar: string, githubArchive: string) => {
      const artifactDigest = sha(readFileSync(githubArchive));
      const record = json({ ...manifest, artifactName, artifactDigest, tarSha256: sha(readFileSync(sectionTar)) });
      const trustedPublisherEvidence = json({
        version: 1, sourceRunId, sourceRunAttempt, sourceCommit, generation, scopeSha256: scopeSha,
        shards: [{
          locale: 'it', section: 'sciaffusa', artifactRunId, artifactName, artifactDigest, tree, commit,
          tarEntry: 'section-shard.tar', scopeManifestSha256: sha(record),
          physicalTargets: [{ target, ownerId, physical: target, blob, bodySha256: sha(body) }],
        }],
      });
      return {
        scopeBytes, scopeSha, sourceRunId, sourceRunAttempt, trustedPublisherEvidence,
        independentPublisherEvidenceSha: sha(trustedPublisherEvidence),
        manifestBytesByArtifact: new Map([[key, record]]),
        shardInputsByArtifact: new Map([[key, { githubArchive, sectionTar, repo: root }]]),
      };
    };

    await expect(composePublishedArtifactProof(argsFor(tar, zip))).resolves.toMatchObject({
      entries: [{ target, ownerId, sources: [source], physical: target, bodySha256: sha(body) }],
    });
    const duplicateTar = path.join(root, 'duplicate', 'section-shard.tar');
    mkdirSync(path.dirname(duplicateTar));
    writeFileSync(file, body.subarray(0, 12));
    execFileSync('tar', ['-C', root, '-cf', duplicateTar, member]);
    writeFileSync(file, body.subarray(12));
    execFileSync('tar', ['-C', root, '-rf', duplicateTar, member]);
    const duplicateTarZip = path.join(root, 'duplicate-tar.zip');
    execFileSync('zip', ['-q', '-j', duplicateTarZip, duplicateTar]);
    await expect(composePublishedArtifactProof(argsFor(duplicateTar, duplicateTarZip))).rejects.toThrow(
      'duplicate selected TAR member',
    );

    const duplicateZip = path.join(root, 'duplicate-provider.zip');
    execFileSync('python3', ['-c', [
      'from pathlib import Path', 'import sys, warnings, zipfile', 'warnings.simplefilter("ignore", UserWarning)',
      'body = Path(sys.argv[1]).read_bytes()', 'with zipfile.ZipFile(sys.argv[2], "w") as archive:',
      '    archive.writestr("section-shard.tar", body[:100])', '    archive.writestr("section-shard.tar", body[100:])',
    ].join('\n'), tar, duplicateZip]);
    await expect(composePublishedArtifactProof(argsFor(tar, duplicateZip))).rejects.toThrow(
      'duplicate selected provider ZIP member',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
