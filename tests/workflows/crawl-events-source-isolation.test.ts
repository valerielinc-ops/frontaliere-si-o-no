import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

/**
 * One events source must never freeze the whole events dataset.
 *
 * From 2026-10-04 the www.myswitzerland.com CDN refuses detail pages with
 * HTTP 406; the fail-closed detail-failure policy rejects that batch and the
 * MySwitzerland crawler exits 1. Before this guard the step had no
 * `continue-on-error`, so its failure skipped geneve, persist, assemble, gate
 * and publish for every source.
 *
 * Isolation alone would make the failure silent (continue-on-error turns the
 * job green), so each isolated crawl step needs a "Surface …" twin that reads
 * its `outcome` and fails the job AFTER publication — the order that lets
 * "Report failure to GitHub Issues" (if: failure()) fire while the other
 * sources still publish. Removing either half turns this test red.
 */

type Step = {
  id?: string;
  name?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean | string;
};

const workflowPath = path.resolve(__dirname, '../../.github/workflows/crawl-events.yml');
const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
const steps: Step[] = workflow.jobs['crawl-events'].steps;

const indexOfId = (id: string) => steps.findIndex((step) => step.id === id);
const surfacingStepsFor = (id: string) => steps
  .map((step, index) => ({ step, index }))
  .filter(({ step }) => typeof step.run === 'string'
    && step.run.includes(`steps.${id}.outcome`)
    && /=\s*"failure"/.test(step.run)
    && /exit 1/.test(step.run)
    && !/failure\(\)/.test(String(step.if ?? '')));

describe('crawl-events.yml isolates failing sources without hiding them', () => {
  it('budgets the Guidle refresh and carries its lastmod checkpoint through the data-refresh archive', () => {
    const guidleIndex = indexOfId('crawl-guidle');
    expect(guidleIndex).toBeGreaterThanOrEqual(0);
    expect(steps[guidleIndex].env?.GUIDLE_CRAWL_BUDGET_MS).toBe(3000000);
    expect(workflow.jobs['crawl-events']['timeout-minutes']).toBe(180);

    const workflowSource = fs.readFileSync(workflowPath, 'utf8');
    const reconcileSource = fs.readFileSync(
      path.resolve(__dirname, '../../scripts/ci/reconcile-data-refresh-main.mjs'),
      'utf8',
    );
    const crawlerSource = fs.readFileSync(
      path.resolve(__dirname, '../../scripts/crawl-guidle-events.mjs'),
      'utf8',
    );
    expect(workflowSource).toContain("default: '180'");
    expect(workflowSource).toContain('data/events/checkpoints/');
    expect(reconcileSource).toContain("const EVENT_SOURCE_CHECKPOINT_ROOT = 'data/events/checkpoints'");
    expect(reconcileSource).toContain('path.posix.dirname(file)');
    expect(crawlerSource).toContain("loadCursor(SOURCE.key)");
    expect(crawlerSource).toContain("saveCursor(SOURCE.key, accepted.discoveryCursorNextIndex, crawledAt)");
    expect(crawlerSource).toContain("'guidle-visti.json'");
    expect(crawlerSource).toContain("data/events/checkpoints/guidle.json");
    expect(crawlerSource).toContain('isEventImageSourceAllowed(SOURCE.key)');
    expect(crawlerSource).toContain("{ includePerformer: 'explicit' }");
  });

  // Each isolated crawl step must be surfaced after publication.
  // The private rewrite backlog follows the same rule (2026-12-28: one refused
  // backlog write skipped assemble, gate and publish for every source).
  for (const id of ['crawl-myswitzerland', 'crawl-openagenda', 'crawl-fr', 'crawl-nw', 'crawl-ow', 'crawl-lu', 'crawl-chur', 'crawl-herisau', 'crawl-schwyz', 'crawl-classicascona', 'merge-descriptions']) {
    describe(id, () => {
      it('is isolated with continue-on-error', () => {
        const index = indexOfId(id);
        expect(index, `step ${id} exists`).toBeGreaterThanOrEqual(0);
        expect(steps[index]['continue-on-error']).toBe(true);
      });

      it('has a surfacing step that reads its outcome and runs after the publish step', () => {
        const publish = indexOfId('commit');
        expect(publish).toBeGreaterThanOrEqual(0);
        const surfacing = surfacingStepsFor(id);
        expect(surfacing.length, `a step must read steps.${id}.outcome and exit 1`).toBeGreaterThan(0);
        for (const { step, index } of surfacing) {
          expect(String(step.if)).toContain('always()');
          expect(index).toBeGreaterThan(publish);
          expect(step['continue-on-error']).not.toBe(true);
        }
      });
    });
  }

  it('reports failures after the surfacing steps, so a surfaced failure opens the issue', () => {
    const report = steps.findIndex((step) => step.name === 'Report failure to GitHub Issues');
    expect(report).toBeGreaterThanOrEqual(0);
    expect(String(steps[report].if)).toContain('failure()');
    for (const id of ['crawl-myswitzerland', 'crawl-openagenda', 'crawl-fr', 'crawl-nw', 'crawl-ow', 'crawl-lu', 'crawl-chur', 'crawl-herisau', 'crawl-schwyz', 'crawl-classicascona', 'merge-descriptions']) {
      for (const { index } of surfacingStepsFor(id)) expect(index).toBeLessThan(report);
    }
  });

  it('renews the one-hour App token between the last crawl and the publishers', () => {
    const renew = indexOfId('renew-app-token');
    expect(renew).toBeGreaterThanOrEqual(0);
    expect(steps[renew].run).toBe('node scripts/ci/mint-app-token.mjs');
    expect(String(steps[renew].if)).toContain('always()');
    expect(steps[renew]['continue-on-error']).toBe(true);
    expect(steps[renew].env).toMatchObject({
      APP_ID: '${{ secrets.APP_ID }}',
      APP_PRIVATE_KEY: '${{ secrets.APP_PRIVATE_KEY }}',
    });

    const crawls = steps.flatMap((step, index) => (/^crawl-/.test(step.id ?? '') ? [index] : []));
    expect(crawls.length).toBeGreaterThanOrEqual(10);
    expect(renew).toBeGreaterThan(Math.max(...crawls));
    const publishers = steps.flatMap((step, index) => (
      index > Math.max(...crawls) && /open-data-refresh-pr\.sh/.test(step.run ?? '') ? [index] : []
    ));
    expect(publishers).toEqual([indexOfId('persist-nationwide'), indexOfId('commit')]);
    for (const publisher of publishers) expect(publisher).toBeGreaterThan(renew);
  });

  it('restores and publishes the archive parts together with their index', () => {
    // An index committed without its parts makes every later read fail.
    const restore = steps.find((step) => /restore-stable-refresh-files\.sh/.test(step.run ?? ''));
    const commit = steps[indexOfId('commit')];
    for (const run of [restore?.run, commit.run]) {
      expect(run).toContain('data/events.json');
      expect(run).toContain('data/events-parti/');
    }
    const rewrite = fs.readFileSync(path.join(process.cwd(), '.github/workflows/event-description-rewrite.yml'), 'utf8');
    expect(rewrite).toContain('--path data/events.json --path data/events-parti/ --path public/data/events.json');
    expect(rewrite).toContain('--path data/events-description-rewrites.json --optional-path data/events-riscritture-archivio/');
    const license = fs.readFileSync(path.join(process.cwd(), '.github/workflows/license-audit.yml'), 'utf8');
    expect(license).toContain('--optional-path data/events-parti/');
    for (const root of ['/data/events-parti/', '/data/events-riscritture-archivio/']) expect(license).toContain(`            ${root}\n`);
  });

  it('persists private source deltas with only successful sources before artifact encryption', () => {
    const merge = steps.findIndex((step) => step.name === 'Merge private event-description source backlog');
    const encrypt = steps.findIndex((step) => step.name === 'Encrypt private event-description rewrite input');
    expect(merge).toBeGreaterThanOrEqual(0);
    expect(encrypt).toBeGreaterThan(merge);
    expect(String(steps[merge].if)).toContain('always()');
    expect(String(steps[merge].if)).toContain('inputs.dry_run');
    expect(steps[merge].id).toBe('merge-descriptions');
    for (const [id, sourceKey] of [
      ['crawl-tio', 'tio-agenda'],
      ['crawl-guidle', 'guidle'],
      ['crawl-myswitzerland', 'myswitzerland'],
      ['crawl-openagenda', 'openagenda'],
      ['crawl-fr', 'fr-agenda'],
      ['crawl-nw', 'nw-agenda'],
      ['crawl-ow', 'ow-agenda'],
      ['crawl-lu', 'lu-stadt-agenda'],
      ['crawl-chur', 'chur-agenda'],
      ['crawl-herisau', 'herisau-agenda'],
      ['crawl-schwyz', 'schwyz-agenda'],
      ['crawl-classicascona', 'classicascona'],
    ]) {
      const outcomeKey = `CRAWL_${id.slice('crawl-'.length).replaceAll('-', '_').toUpperCase()}_OUTCOME`;
      const outcomeExpression = '${{ steps.' + id + '.outcome }}';
      expect(steps[merge].env).toHaveProperty(outcomeKey, outcomeExpression);
      expect(steps[merge].run).toContain(`--expected-source ${sourceKey}`);
      expect(steps[merge].run).toContain('[ "${' + outcomeKey + ':-}" = success ] && args+=(--completed-source ' + sourceKey + ')');
    }
    // Retired source: no crawl step, and its final slice is always authoritative for its own rows.
    expect(indexOfId('crawl-ge')).toBe(-1);
    expect(steps.some((step) => /crawl-ge-agenda|steps\.crawl-ge\b|CRAWL_GE_OUTCOME/.test(JSON.stringify(step)))).toBe(false);
    expect(steps[merge].run).toMatch(/^\s*args\+=\(--completed-source ge-agenda\)$/m);
    expect(steps[merge].run).toContain('= success');
    expect(steps[merge].run).toContain('merge-private-event-description-backlog.mjs');
  });
});
