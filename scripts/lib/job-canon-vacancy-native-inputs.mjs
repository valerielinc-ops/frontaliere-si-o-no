import { createHash } from 'node:crypto';
import { admitFrozenScope } from './job-canon-vacancy-publisher-index.mjs';
import { parseJsonNoDuplicates } from './json-no-duplicates.mjs';

const sha = /^[a-f0-9]{64}$/;
const decimal = /^[1-9][0-9]*$/;
const identityKeys = [
  'sourceRunId', 'sourceRunAttempt', 'sourceCommit', 'generation',
  'publisherRunId', 'publisherRunAttempt', 'publisherSha', 'scopeSha256',
];

const digest = value => createHash('sha256').update(value).digest('hex');
const parse = (bytes, name) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), name);
function requireThat(value, reason) {
  if (!value) throw new Error(reason);
}

export function admitNativeVacancyInputs({ planSha256, planBytes, scopeBytes, publisher, evidence }) {
  requireThat(typeof planSha256 === 'string' && sha.test(planSha256) && digest(planBytes) === planSha256,
    'Native vacancy input plan digest differs');
  const plan = parse(planBytes, 'exact vacancy native input plan');
  requireThat(plan?.kind === 'job-canon-vacancy-post-push-admission-v1'
    && identityKeys.filter(key => key !== 'scopeSha256').every(key => publisher[key] === plan[key])
    && Array.isArray(plan.sections) && plan.sections.length > 0, 'Native vacancy input belongs to another publisher');
  const scope = admitFrozenScope(scopeBytes, plan.scopeSha256);
  requireThat(scope.sourceCommit === plan.sourceCommit && scope.generation === plan.generation,
    'Native vacancy input scope belongs to another source');
  const sections = new Map(plan.sections.map(row => [row.section + '-' + row.locale, row]));
  const accepted = new Set();
  const owners = new Set();
  requireThat(sections.size === plan.sections.length && sections.size === evidence.length,
    'Native vacancy evidence did not cover every selected section');
  const output = [];
  for (const item of evidence) {
    const scoped = sections.get(item.sectionLocale);
    requireThat(scoped && !accepted.has(item.sectionLocale), 'Unselected or duplicate exact vacancy evidence');
    const custody = parse(item.custodyRaw, 'native vacancy Git custody');
    const witness = parse(item.witnessRaw, 'native vacancy pack witness');
    requireThat(custody?.receipt?.kind === 'job-canon-vacancy-section-post-push-v1'
      && witness?.kind === 'job-canon-vacancy-native-pack-witness-v1'
      && identityKeys.every(key => custody.receipt[key] === plan[key] && witness[key] === plan[key])
      && [custody.receipt, witness].every(row => row.section === scoped.section && row.locale === scoped.locale)
      && custody.receipt.repository === scoped.repository && custody.receipt.prefix === scoped.prefix
      && typeof custody.sha256 === 'string' && sha.test(custody.sha256)
      && custody.sha256 === digest(Buffer.from(JSON.stringify(custody.receipt))) && witness.custodySha256 === custody.sha256
      && typeof item.transportArtifactId === 'string' && decimal.test(item.transportArtifactId)
      && typeof item.transportSha256 === 'string' && sha.test(item.transportSha256)
      && Array.isArray(custody.receipt.targets) && Array.isArray(witness.evidence), 'Unadmitted section Git or pack evidence');
    const targets = new Map(custody.receipt.targets.map(entry => [entry.target, entry]));
    requireThat(targets.size > 0 && targets.size === custody.receipt.targets.length
      && targets.size === witness.evidence.length, 'Incomplete packed exact vacancy scope');
    for (const row of witness.evidence) {
      const native = targets.get(row.target);
      const wanted = scope.targets.get(row.target);
      requireThat(native && wanted && !owners.has(row.target) && row.target.replace(/[^/]+\/$/, '') === '/' + scoped.prefix + '/'
        && row.ownerId === native.ownerId && row.ownerId === wanted.ownerId
        && JSON.stringify(row.sources) === JSON.stringify(native.sources) && JSON.stringify(row.sources) === JSON.stringify(wanted.sources)
        && row.member === row.target.slice(1) + 'index.html' && typeof row.bodySha256 === 'string'
        && sha.test(row.bodySha256) && row.bodySha256 === native.bodySha256,
      'Packed native vacancy evidence differs from the admitted exact source');
      owners.add(row.target);
    }
    accepted.add(item.sectionLocale);
    output.push({
      sectionLocale: item.sectionLocale, transportArtifactId: item.transportArtifactId, transportSha256: item.transportSha256,
      custodyRawSha256: digest(item.custodyRaw), packWitnessSha256: digest(item.witnessRaw),
      custodyBase64: item.custodyRaw.toString('base64'), packWitnessBase64: item.witnessRaw.toString('base64'),
    });
  }
  requireThat(owners.size === scope.targets.size, 'Native vacancy evidence is partial');
  return { kind: 'job-canon-vacancy-native-inputs-v1', planSha256, ...publisher, sections: output };
}
