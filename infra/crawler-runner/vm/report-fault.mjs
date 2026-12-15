// Costruisce il report di gruppo con buildGroupReport (stesso titolo, label e gate dei guasti rilevati
// dal launcher) e lo passa al creatore di issue del sito. Lanciato da report-fault.sh con cwd = clone
// del sito allo SHA dell'ondata. `--dry-run` stampa il report senza chiamare GitHub.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const site = (relative) => pathToFileURL(path.join(process.cwd(), relative)).href;
const { buildGroupReport } = await import(site('scripts/ci/crawler-wave-report.mjs'));
const { createGithubIssue } = await import(site('scripts/lib/github-issue-creator.mjs'));

const env = process.env;
const exitCode = Number(env.FAULT_EXIT ?? 0);
const report = buildGroupReport({
  group: env.GROUP,
  result: { ok: false, phase: 'vm-task', exitCode, mode: env.WAVE_MODE },
  faults: [{ code: env.FAULT_CODE || 'vm-task', immediate: false, summary: env.FAULT_SUMMARY || `task della VM uscito con ${exitCode}` }],
  env: { ...env, CLOUD_RUN_EXECUTION: `${env.WAVE_ID} (VM crawler-vm)` },
});
report.description = report.description.replace(
  /- Esecuzione: .*\n/u,
  `- Esecuzione: ${env.WAVE_ID} (task ${Number(env.GROUP) - 1}) sulla VM spot \`crawler-vm\`; log in gs://frontaliere-ticino-crawler/vm/waves/${env.WAVE_ID}/logs/${env.GROUP}.log\n`,
);
if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify({ title: report.title, labels: report.labels, priority: report.priority, gate: report.consecutiveGate }));
  console.log(report.description);
} else {
  const issue = await createGithubIssue(report);
  console.log(`issue: ${issue ? (issue.html_url ?? issue.url ?? 'ok') : 'nessuna'}`);
}
