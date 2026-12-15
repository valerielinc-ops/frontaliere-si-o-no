#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../lib/canonical-json-digest.mjs';
import {
  captureEditorialBuildScope, createEditorialExclusionAttestation, selectEditorialArtifactUpload,
} from './editorial-marker-exclusion-attestation.ts';

function readJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Invalid editorial marker evidence JSON');
  }
}

function requireValue(value, label) {
  if (!value) throw new Error(`Missing ${label}`);
  return value;
}

function main([mode]) {
  const env = process.env;
  const temp = requireValue(env.RUNNER_TEMP, 'runner temporary directory');
  const capturePath = join(temp, 'editorial-marker-build-scope.json');
  if (mode === 'capture') {
    writeFileSync(capturePath, canonicalJson(captureEditorialBuildScope(env)), { mode: 0o600, flag: 'wx' });
    return;
  }
  if (mode !== 'attest') throw new Error('Unknown editorial marker evidence mode');

  const build = readJson(readFileSync(capturePath, 'utf8'));
  if (build.runId !== env.GITHUB_RUN_ID || build.attempt !== env.GITHUB_RUN_ATTEMPT
    || build.sha !== env.GITHUB_SHA || build.locale !== env.BUILD_LOCALE || build.buildId !== env.DEPLOY_BUILD_ID) {
    throw new Error('Captured SSG evidence belongs to a different job scope');
  }
  // Validate the locale before using it as a file component.
  if (!['it', 'en', 'de', 'fr'].includes(build.locale)) throw new Error('Unknown editorial marker locale');
  const sourceName = build.locale === 'it'
    ? `it-publish-root-${build.runId}`
    : `locale-shard-source-${build.locale}-${build.runId}`;
  const provenanceName = `locale-publish-provenance-${build.locale}-${build.runId}`;
  const provenance = readJson(readFileSync(join(temp, 'locale-publish-provenance', `${build.locale}.json`), 'utf8'));
  const select = (name, primary, retry) => selectEditorialArtifactUpload(
    name, readJson(env[primary]), readJson(env[retry]),
  );
  const sourceUpload = build.locale === 'it' ? 'EDITORIAL_IT_SOURCE_UPLOAD' : 'EDITORIAL_NON_IT_SOURCE_UPLOAD';
  const artifact = select(sourceName, sourceUpload, `${sourceUpload}_RETRY`);
  const provenanceArtifact = select(provenanceName, 'EDITORIAL_PROVENANCE_UPLOAD', 'EDITORIAL_PROVENANCE_UPLOAD_RETRY');
  const attestation = createEditorialExclusionAttestation(build, { artifact, provenance, provenanceArtifact });
  writeFileSync(join(temp, 'editorial-marker-exclusion.json'), canonicalJson(attestation), { mode: 0o600, flag: 'wx' });
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
