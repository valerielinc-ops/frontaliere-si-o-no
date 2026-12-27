import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendLogExcerpt } from './github-issue-creator.mjs';

const MAX_FAILURE_LINES = 10;

function failedTests(reportPath, workspace) {
  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    if (!Array.isArray(report.testResults)) return null;
    const lines = new Set();
    for (const result of report.testResults) {
      if (typeof result?.name !== 'string') continue;
      const file = path.relative(workspace, path.resolve(workspace, result.name));
      if (!/^tests\/[\w./-]+\.test\.[cm]?[jt]sx?$/.test(file)) continue;
      const assertions = Array.isArray(result.assertionResults) ? result.assertionResults : [];
      const failed = assertions.filter((assertion) => assertion?.status === 'failed');
      for (const assertion of failed) {
        const name = String(assertion.fullName || assertion.title || '')
          .replace(/[\x00-\x1f\x7f`<>]/g, ' ').slice(0, 240);
        lines.add(name ? `${file} > ${name}` : file);
      }
      if (result.status === 'failed' && failed.length === 0) lines.add(file);
    }
    if (!lines.size) return null;
    const summary = [...lines].slice(0, MAX_FAILURE_LINES);
    if (lines.size > summary.length) summary.push(`… ${lines.size - summary.length} more failures`);
    return ['```text', ...summary, '```'].join('\n');
  } catch {
    return null;
  }
}

export function buildPublicationSafetyEvidence(prefix, suiteStatus, drainerStatus, workspace = process.cwd()) {
  const lanes = [['suite', suiteStatus], ['drainer', drainerStatus]];
  const displayStatus = (status) => /^\d+$/.test(status) ? status : 'unknown';
  const output = [`Publication safety exits: suite=${displayStatus(suiteStatus)} drainer=${displayStatus(drainerStatus)}`];
  for (const [lane, status] of lanes) {
    const log = `${prefix}-${lane}.log`;
    if (status === '0' || (displayStatus(status) === 'unknown' && !existsSync(log))) continue;
    const summary = failedTests(`${prefix}-${lane}.json`, workspace);
    const heading = `### Vitest ${lane} evidence`;
    output.push(summary ? `${heading}\n\n${summary}` : appendLogExcerpt(heading, log));
  }
  return output.join('\n\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(buildPublicationSafetyEvidence(...process.argv.slice(2)));
}
