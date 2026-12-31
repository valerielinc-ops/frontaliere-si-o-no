import { createHash } from 'node:crypto';
import { parseJsonNoDuplicates } from './json-no-duplicates.mjs';
import { admitFrozenScope } from './job-canon-vacancy-publisher-index.mjs';

const sha = /^[a-f0-9]{64}$/;
const oid = /^[a-f0-9]{40}$/;
const decimal = /^[1-9][0-9]*$/;
const locales = new Set(['it', 'en', 'de', 'fr']);
const bytesFor = value => Buffer.from(JSON.stringify(value) + '\n');
const parse = (bytes, label) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), label);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function requireThat(allowed, message) {
  if (!allowed) throw new Error(message);
}

function wantsSection(target, prefix) {
  return target.replace(/[^/]+\/$/, '') === '/' + prefix + '/';
}

export function isNativeBatchArtifactName(name, batch, locale, runId) {
  const canonical = `shard-batch-${batch}-dist-${locale}-${runId}`;
  if (name === canonical) return true;
  const retryPrefix = `${canonical}-retry-`;
  return typeof name === 'string' && name.startsWith(retryPrefix)
    && /^[1-9][0-9]*$/.test(name.slice(retryPrefix.length));
}

/** Called after the stock finalizer from its exact JSON bytes and native successful step outputs. */
export function projectFinalNativeVacancyManifest({
  finalBytes, finalManifest, publisher, planSha256, planBytes, scopeBytes, rawOriginalBySection, nativeBatches,
}) {
  requireThat(typeof planSha256 === 'string' && sha.test(planSha256) && digest(planBytes) === planSha256
    && Buffer.isBuffer(finalBytes) && finalBytes.equals(bytesFor(finalManifest)), 'Wrong native plan or final manifest bytes');
  const plan = parse(planBytes, 'native vacancy final admission');
  const identities = [
    'sourceRunId', 'sourceRunAttempt', 'sourceCommit', 'generation', 'publisherRunId', 'publisherRunAttempt', 'publisherSha',
  ];
  requireThat(plan?.kind === 'job-canon-vacancy-post-push-admission-v1'
    && identities.every(field => plan[field] === publisher[field])
    && ['sourceRunId', 'sourceRunAttempt', 'publisherRunId', 'publisherRunAttempt']
      .every(field => typeof plan[field] === 'string' && decimal.test(plan[field]))
    && plan.sourceRunId !== plan.publisherRunId
    && [plan.sourceCommit, plan.publisherSha].every(value => typeof value === 'string' && oid.test(value))
    && typeof plan.generation === 'string' && /^[0-9]{13}$/.test(plan.generation)
    && Array.isArray(plan.sections) && plan.sections.length > 0, 'Wrong native vacancy publisher identity');
  parse(scopeBytes, 'native vacancy final scope');
  const scope = admitFrozenScope(scopeBytes, plan.scopeSha256);
  requireThat(scope.sourceCommit === plan.sourceCommit && scope.generation === plan.generation, 'Wrong exact vacancy source generation');

  const { locale } = finalManifest;
  requireThat(locales.has(locale) && finalManifest.kind === 'publisher-section-manifest'
    && finalManifest.schemaVersion === 2 && finalManifest.validatorVersion === 'publisher-shard-content-v2'
    && finalManifest.sourceRunId === plan.sourceRunId && finalManifest.sourceSha === plan.sourceCommit
    && finalManifest.artifactRunId === plan.publisherRunId
    && finalManifest.manifestArtifactName === 'section-page-manifest-' + locale + '-' + plan.publisherRunId
    && Array.isArray(finalManifest.shards) && Array.isArray(finalManifest.artifactRefs), 'Wrong stock final locale manifest');

  const selected = plan.sections.filter(entry => entry.locale === locale);
  const localeTargets = [...scope.targets.keys()].filter(target =>
    (/^\/(en|de|fr)\//.exec(target)?.[1] ?? 'it') === locale);
  if (!selected.length && !localeTargets.length) return null;
  const sections = new Set();
  const seenTargets = new Set();
  const entries = [];
  for (const entry of selected) {
    requireThat(typeof entry.section === 'string' && /^[a-z-]+$/.test(entry.section)
      && typeof entry.prefix === 'string' && /^[a-z-]+$/.test(entry.prefix.slice(locale === 'it' ? 0 : 3))
      && (locale === 'it' || entry.prefix.startsWith(locale + '/'))
      && !sections.has(entry.section), 'Duplicate or malformed admitted stock section');
    sections.add(entry.section);
    const matches = finalManifest.shards.filter(shard => shard.section === entry.section);
    requireThat(matches.length === 1, 'Selected section absent or duplicated in final stock manifest');
    const [shard] = matches;
    const { artifactName, artifactDigest, artifactBatch, ...original } = shard;
    requireThat(Number.isInteger(artifactBatch) && artifactBatch >= 1 && artifactBatch <= 6
      && isNativeBatchArtifactName(artifactName, artifactBatch, locale, plan.publisherRunId)
      && typeof artifactDigest === 'string' && sha.test(artifactDigest),
    'Selected section has no exact native validation batch');
    const name = artifactName;
    const artifactRefs = finalManifest.artifactRefs.filter(ref => ref.name === name);
    const native = nativeBatches.get(artifactBatch);
    requireThat(artifactRefs.length === 1 && artifactRefs[0].digest === artifactDigest
      && artifactRefs[0].runId === plan.publisherRunId && artifactRefs[0].purpose === 'section-shard-tar-batch'
      && typeof native?.id === 'string' && decimal.test(native.id) && native.digest === artifactDigest,
    'Selected section disagrees with successful native batch upload output');

    const raw = rawOriginalBySection.get(entry.section);
    requireThat(Buffer.isBuffer(raw)
      && original.kind === 'publisher-shard-content' && original.schemaVersion === 2
      && original.validatorVersion === 'publisher-shard-content-v2' && original.prefix === entry.prefix
      && original.locale === locale && original.sourceRunId === plan.sourceRunId && original.sourceSha === plan.sourceCommit
      && original.artifactRunId === plan.publisherRunId && typeof original.tarSha256 === 'string' && sha.test(original.tarSha256)
      && Array.isArray(original.pages) && original.population === original.pages.length,
    'Unverified native section preimage');
    const preimage = parse(raw, 'native vacancy original section');
    requireThat(JSON.stringify(shard) === JSON.stringify({ ...preimage, artifactName, artifactDigest, artifactBatch }),
      'Final native section differs from its local original');

    const matchesByPath = new Map(localeTargets.filter(target => wantsSection(target, entry.prefix))
      .map(target => [target.slice(1) + 'index.html', target]));
    requireThat(matchesByPath.size > 0, 'Selected stock section has no exact vacancy claims');
    const pages = [];
    for (const page of original.pages) {
      const target = matchesByPath.get(page.path);
      if (!target) continue;
      requireThat(!seenTargets.has(target) && page.url === 'https://frontaliereticino.ch' + target
        && page.locale === locale && page.section === entry.section && typeof page.sha256 === 'string' && sha.test(page.sha256),
      'Selected exact stock page is duplicate or inconsistent');
      seenTargets.add(target);
      pages.push({ target, member: page.path, bodySha256: page.sha256 });
    }
    requireThat(pages.length === matchesByPath.size, 'Selected exact vacancy absent from final stock manifest');
    entries.push({ section: entry.section, prefix: entry.prefix, sourcePathLayout: original.sourcePathLayout,
      originalManifestSha256: digest(raw), finalSectionSha256: digest(bytesFor(shard)), tarSha256: original.tarSha256,
      artifactBatch, batchArtifactId: native.id, batchArtifactName: name, batchArtifactSha256: artifactDigest, pages });
  }
  requireThat(seenTargets.size === localeTargets.length, 'Incomplete exact final vacancy locale scope');
  const acceptedIdentity = Object.fromEntries(identities.map(field => [field, plan[field]]));
  return { kind: 'job-canon-vacancy-final-native-projection-v1', ...acceptedIdentity, locale, scopeSha256: plan.scopeSha256,
    planSha256, finalManifestName: finalManifest.manifestArtifactName, finalManifestSha256: digest(finalBytes), entries };
}
