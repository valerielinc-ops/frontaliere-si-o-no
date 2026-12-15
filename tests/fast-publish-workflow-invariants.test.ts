// Invariants of the fast-publish path (#4837) that are NOT observable from a
// green CI run.
//
// Every defect pinned here was live at some point and shipped green: the
// pipeline is deliberately fault-tolerant (per-locale `|| fail=1`,
// `continue-on-error`, best-effort scripts that exit 0), so a broken fast path
// degrades to "the article just goes live via the slow deploy instead" and
// nothing turns red. These assertions are the only thing standing between a
// well-meaning edit and a silently inert feature.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(p), 'utf8');

describe('fast-publish workflow invariants', () => {
  const workflow = read('.github/workflows/fast-publish-article.yml');
  const fastDriver = read('scripts/publish-article-fast.mjs');

  it('validates the adapted-twin receipt before any publication side effect', () => {
    const renderIdx = workflow.indexOf('- name: Render article (fast path)');
    const receiptIdx = workflow.indexOf('- name: Validate fast-publish twin parity receipt');
    const uploadIdx = workflow.indexOf('- name: Upload CDN assets (images)');
    const lockIdx = workflow.indexOf('- name: Acquire article chunk section lock');

    expect(renderIdx).toBeGreaterThan(-1);
    expect(receiptIdx).toBeGreaterThan(renderIdx);
    expect(receiptIdx).toBeLessThan(uploadIdx);
    expect(receiptIdx).toBeLessThan(lockIdx);
    expect(workflow.slice(receiptIdx, uploadIdx)).toContain('fast-publish-twin-parity/v1');
    expect(workflow.slice(receiptIdx, uploadIdx)).toContain('.twinParity.sitePolicy.imagePostcondition == "withhold"');
    expect(workflow.slice(uploadIdx, lockIdx)).toContain("steps.verify_twin_parity.outcome == 'success'");
    expect(fastDriver).toContain('const twinParity = createTwinParityReceipt({');
    expect(fastDriver).toContain('twinParity,');
    expect(fastDriver).toContain("receipt.sitePolicy.imagePostcondition !== 'withhold'");
  });

  it('serializes per article, not per section', () => {
    // A per-section group cannot keep batched dispatches: GitHub holds exactly
    // ONE pending run per group, so a third queued run cancels the pending one.
    // publish-journalist-articles.yml (one dispatch per published id) and
    // reconcile-fast-publish-articles.mjs (one per backlogged article) would
    // both silently lose their middle articles.
    const group = /concurrency:\s*\n\s*group:\s*(.+)/.exec(workflow)?.[1] ?? '';
    expect(group).toContain('inputs.article_id');
  });

  it('caches the full runtime only for the mandatory shard-writer lease', () => {
    // The fast path still skips the full site build. The Firestore writer lease
    // is mandatory now that history compaction and fast pushes share a writer;
    // an uncached clean runner must install it rather than publish unlocked.
    const installIdx = workflow.indexOf('- name: Install shard-writer dependencies');
    const rendererIdx = workflow.indexOf('- name: Install article renderer runtime dependencies');
    expect(installIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeLessThan(rendererIdx);
    expect(workflow).toContain('uses: actions/cache@v6');
    expect(workflow).toContain("key: node-modules-${{ runner.os }}-node22-${{ hashFiles('package-lock.json') }}");
    expect(workflow).toContain('run: npm ci --ignore-scripts --no-audit --no-fund');
    expect(workflow.slice(installIdx, rendererIdx)).toContain('cache-hit');
    const cacheIdx = workflow.indexOf('- name: Cache shard-writer dependencies');
    const cacheEnd = workflow.indexOf('\n      - name:', cacheIdx + 1);
    expect(workflow.slice(cacheIdx, cacheEnd)).toContain(
      "if: inputs.dry_run != true && inputs.dry_run != 'true'",
    );
  });

  it('holds the legacy article destination before secrets or publication effects', () => {
    const pauseIdx = workflow.indexOf('- name: Hold legacy article shard publisher before side effects');
    const setupIdx = workflow.indexOf('- name: Setup Node.js');
    const firebaseIdx = workflow.indexOf('- name: Prepare Firebase credentials');
    const rcIdx = workflow.indexOf('- name: Load secrets from Remote Config (R2 + indexing)');
    const assetIdx = workflow.indexOf('- name: Upload CDN assets (images)');
    expect(setupIdx).toBeGreaterThan(-1);
    expect(pauseIdx).toBeGreaterThan(setupIdx);
    expect(pauseIdx).toBeLessThan(firebaseIdx);
    expect(pauseIdx).toBeLessThan(rcIdx);
    expect(pauseIdx).toBeLessThan(assetIdx);
    expect(workflow.slice(pauseIdx, firebaseIdx)).toContain('--legacy-article-shard-writes');
    expect(workflow).not.toMatch(/SHARD_ARTICOLI(?:FRONTALIERE|SVIZZERA)_(?:IT|EN|DE|FR)_DEPLOY_KEY/);
    expect(workflow).not.toContain('environment: shard-secrets-overflow');
  });

  it('pings search engines only after live verification, never before', () => {
    const stageIdx = workflow.indexOf('Stage verified URLs for shared Indexing API ledger');
    const notifyIdx = workflow.indexOf('Notify search engines through the shared ledger');
    const verifyIdx = workflow.indexOf('Verify shard URLs are live');
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(stageIdx).toBeGreaterThan(verifyIdx);
    expect(notifyIdx).toBeGreaterThan(stageIdx);
    expect(workflow.slice(stageIdx, notifyIdx)).toContain('VERIFY_OUTCOME');
    expect(workflow.slice(stageIdx, notifyIdx)).toContain('VERIFY_DELAYED');
    expect(workflow.slice(notifyIdx, notifyIdx + 400)).toContain('indexing-api-jobs-ledger');
  });

  it('publishes client article chunks before any locale shard', () => {
    const clientIdx = workflow.indexOf('Publish client article chunks');
    const lockAfterPublishIdx = workflow.indexOf('Verify article chunk lock after publication');
    const pushIdx = workflow.indexOf('Push locale shards');
    expect(clientIdx).toBeGreaterThan(-1);
    expect(lockAfterPublishIdx).toBeGreaterThan(clientIdx);
    expect(lockAfterPublishIdx).toBeLessThan(pushIdx);
    expect(clientIdx).toBeLessThan(pushIdx);
    const clientBlock = workflow.slice(clientIdx, pushIdx);
    expect(clientBlock).toContain('--strict');
    expect(clientBlock).toContain('--no-ticker');
    expect(workflow.slice(pushIdx, workflow.indexOf('Verify shard URLs are live'))).toContain(
      "steps.publish_chunks.outcome == 'success'",
    );
    expect(workflow.slice(pushIdx, workflow.indexOf('Verify shard URLs are live'))).toContain(
      "steps.verify_chunk_lock_after_publish.outcome == 'success'",
    );
  });

  it('holds an atomic section lock from registry publication through shard push', () => {
    const acquireIdx = workflow.indexOf('Acquire article chunk section lock');
    const renewIdx = workflow.indexOf('Renew article chunk section lock');
    const freshnessIdx = workflow.indexOf('Check article chunk source is current');
    const recheckIdx = workflow.indexOf('Recheck article chunk source before publication');
    const publishIdx = workflow.indexOf('Publish client article chunks');
    const pushIdx = workflow.indexOf('Push locale shards');
    const releaseIdx = workflow.indexOf('Release article chunk section lock');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs acquire');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs renew');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs release');
    expect(acquireIdx).toBeGreaterThan(-1);
    expect(renewIdx).toBeGreaterThan(acquireIdx);
    expect(renewIdx).toBeLessThan(publishIdx);
    expect(acquireIdx).toBeLessThan(publishIdx);
    expect(freshnessIdx).toBeGreaterThan(acquireIdx);
    expect(freshnessIdx).toBeLessThan(publishIdx);
    expect(recheckIdx).toBeGreaterThan(freshnessIdx);
    expect(recheckIdx).toBeLessThan(publishIdx);
    expect(publishIdx).toBeLessThan(pushIdx);
    expect(pushIdx).toBeLessThan(releaseIdx);
    expect(workflow.slice(releaseIdx, releaseIdx + 260)).toContain('always()');
  });

  it('refreshes a stale checkout before publishing the registry or shard snapshot', () => {
    expect(workflow).toContain('git fetch --no-tags --depth=1 origin main');
    expect(workflow).toContain('article-chunk-publish-freshness.mjs');
    const freshnessIdx = workflow.indexOf('Check article chunk source is current');
    const recheckIdx = workflow.indexOf('Recheck article chunk source before publication');
    const publishIdx = workflow.indexOf('Publish client article chunks');
    const pushIdx = workflow.indexOf('Push locale shards');
    const freshnessBlock = workflow.slice(freshnessIdx, publishIdx);
    expect(freshnessBlock).toContain('git checkout --detach --force origin/main');
    expect(freshnessBlock).toContain('scripts/publish-article-fast.mjs');
    expect(recheckIdx).toBeGreaterThan(freshnessIdx);
    expect(recheckIdx).toBeLessThan(publishIdx);
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('git fetch --no-tags --depth=1 origin main');
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('article-chunk-publish-freshness.mjs');
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('git checkout --detach --force origin/main');
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('scripts/publish-article-fast.mjs');
    const publishAndPush = workflow.slice(publishIdx, workflow.indexOf('Verify shard URLs are live'));
    expect(publishAndPush).toContain("steps.check_chunk_source.outputs.current == 'true'");
    expect(publishAndPush).toContain("steps.recheck_chunk_source_before_publish.outputs.current == 'true'");
    expect(workflow.slice(pushIdx, workflow.indexOf('Verify shard URLs are live'))).toContain(
      "steps.check_chunk_source.outputs.current == 'true'",
    );
  });

  it('revalidates the twin receipt after every stale-source rerender', () => {
    const freshnessIdx = workflow.indexOf('Check article chunk source is current');
    const recheckIdx = workflow.indexOf('Recheck article chunk source before publication');
    const publishIdx = workflow.indexOf('Publish client article chunks');
    const firstRefresh = workflow.indexOf('scripts/publish-article-fast.mjs', freshnessIdx);
    const secondRefresh = workflow.indexOf('scripts/publish-article-fast.mjs', recheckIdx);
    const firstReceiptCheck = workflow.indexOf('.twinParity.sitePolicy.imagePostcondition == "withhold"', firstRefresh);
    const secondReceiptCheck = workflow.indexOf('.twinParity.sitePolicy.imagePostcondition == "withhold"', secondRefresh);

    expect(firstReceiptCheck).toBeGreaterThan(firstRefresh);
    expect(firstReceiptCheck).toBeLessThan(recheckIdx);
    expect(secondReceiptCheck).toBeGreaterThan(secondRefresh);
    expect(secondReceiptCheck).toBeLessThan(publishIdx);
    expect(workflow.slice(firstRefresh, recheckIdx)).toContain('fast-publish-twin-parity/v1');
    expect(workflow.slice(secondRefresh, publishIdx)).toContain('fast-publish-twin-parity/v1');
  });

  it('publishes the topic sitemap through a checked stable PR, never direct main', () => {
    const publishIdx = workflow.indexOf('Publish + commit the topic-hub sitemap');
    const publishBlock = workflow.slice(publishIdx, workflow.indexOf('Stage verified URLs', publishIdx));
    expect(publishIdx).toBeGreaterThan(-1);
    expect(workflow).toContain('pull-requests: write');
    expect(workflow).toContain('scripts/lib/open-data-refresh-pr.sh');
    expect(publishBlock).toContain('--branch "chore/fast-publish-article-sitemap-${{ inputs.section }}"');
    expect(publishBlock).toContain('--path "public/$dist_path"');
    expect(publishBlock).not.toContain('scripts/lib/git-push-with-retry.sh');
    expect(publishBlock).not.toMatch(/git\s+push\b/);
    expect(publishBlock).not.toContain('continue-on-error: true');
  });
});

describe('resync CDN article chunks workflow invariants', () => {
  const workflow = read('.github/workflows/resync-cdn-article-chunks.yml');

  it('shares both section locks with fast-publish and releases them after the strict publish', () => {
    const acquireIdx = workflow.indexOf('Acquire article chunk section locks');
    const renewIdx = workflow.indexOf('Renew article chunk section locks');
    const freshnessIdx = workflow.indexOf('Check resync source is current');
    const recheckIdx = workflow.indexOf('Recheck article chunk source before publication');
    const publishIdx = workflow.indexOf('Publish article chunks');
    const releaseIdx = workflow.indexOf('Release article chunk section locks');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs acquire --section frontaliere,svizzera');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs renew');
    expect(workflow).toContain('scripts/lib/r2-section-lock.mjs release --section frontaliere,svizzera');
    expect(acquireIdx).toBeLessThan(publishIdx);
    expect(renewIdx).toBeGreaterThan(acquireIdx);
    expect(renewIdx).toBeLessThan(publishIdx);
    expect(freshnessIdx).toBeGreaterThan(acquireIdx);
    expect(freshnessIdx).toBeLessThan(publishIdx);
    expect(recheckIdx).toBeGreaterThan(freshnessIdx);
    expect(recheckIdx).toBeLessThan(publishIdx);
    expect(publishIdx).toBeLessThan(releaseIdx);
    const beforePublishIdx = workflow.indexOf('Verify article chunk lock before publication');
    const afterPublishIdx = workflow.indexOf('Verify article chunk lock after resync');
    expect(beforePublishIdx).toBeGreaterThan(freshnessIdx);
    expect(beforePublishIdx).toBeLessThan(publishIdx);
    expect(afterPublishIdx).toBeGreaterThan(publishIdx);
    expect(afterPublishIdx).toBeLessThan(releaseIdx);
    expect(workflow.slice(publishIdx, releaseIdx)).toContain(
      "steps.verify_chunk_lock_before_publish.outcome == 'success'",
    );
    expect(workflow.slice(releaseIdx, releaseIdx + 280)).toContain('always()');
  });

  it('refreshes an older queued resync before publishing a newer registry', () => {
    expect(workflow).toContain('git fetch --no-tags --depth=1 origin main');
    expect(workflow).toContain('article-chunk-publish-freshness.mjs');
    const freshnessIdx = workflow.indexOf('Check resync source is current');
    const recheckIdx = workflow.indexOf('Recheck article chunk source before publication');
    const publishIdx = workflow.indexOf('Publish article chunks');
    const releaseIdx = workflow.indexOf('Release article chunk section locks');
    expect(workflow.slice(freshnessIdx, publishIdx)).toContain('git checkout --detach --force origin/main');
    expect(recheckIdx).toBeGreaterThan(freshnessIdx);
    expect(recheckIdx).toBeLessThan(publishIdx);
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('git fetch --no-tags --depth=1 origin main');
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('article-chunk-publish-freshness.mjs');
    expect(workflow.slice(recheckIdx, publishIdx)).toContain('git checkout --detach --force origin/main');
    expect(workflow.slice(publishIdx, releaseIdx)).toContain(
      "steps.check_chunk_source.outputs.current == 'true'",
    );
    expect(workflow.slice(publishIdx, releaseIdx)).toContain(
      "steps.recheck_chunk_source_before_publish.outputs.current == 'true'",
    );
  });
});

describe('push-article-shard-incremental.sh invariants', () => {
  const raw = read('scripts/lib/push-article-shard-incremental.sh');
  // Strip comment lines: this file documents at length WHY it never
  // force-pushes and what commit-tree needs, so matching the raw text finds the
  // prose instead of the code.
  const script = raw
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');

  it('configures a git identity before commit-tree', () => {
    // An Actions runner has no default identity, so `git commit-tree` dies with
    // "Author identity unknown" — on every retry, for every locale, every run.
    // Local runs hide this because developer machines have a global identity.
    const identityIdx = Math.max(
      script.indexOf('config user.email'),
      script.indexOf('config user.name'),
    );
    const commitTreeIdx = script.indexOf('commit-tree');
    expect(identityIdx).toBeGreaterThan(-1);
    expect(commitTreeIdx).toBeGreaterThan(identityIdx);
  });

  it('uses write-tree --missing-ok so a partial clone stays partial', () => {
    // Plain `write-tree` eagerly fetches a blob for EVERY index entry, which on
    // an 86 MB shard means re-downloading the whole repo per article and
    // defeats the --filter=blob:none clone.
    expect(script).toMatch(/write-tree\s+--missing-ok/);
  });

  it('never force-pushes', () => {
    // Merge-only by construction: the commit is built on the remote tip, so a
    // loser must re-clone and rebuild rather than clobber a concurrent writer.
    expect(script).not.toMatch(/push\s+(-f|--force)\b/);
  });

  it('keeps a bounded retry window for repeated remote-tip races', () => {
    expect(script).toContain(
      'retry_max_attempts="${SHARD_INCREMENTAL_PUSH_MAX_ATTEMPTS:-6}"',
    );
    expect(script).toContain('for ((try = 1; try <= retry_max_attempts; try++)); do');
    expect(script).toContain('attempt $try/$retry_max_attempts failed');
    expect(script).toContain('re-clone to pick up any concurrent push');
  });

  it('checks replacement HTML against the CDN before cloning or publishing the shard', () => {
    const gateAt = script.indexOf('verify-cdn-asset-publish.mjs');
    const cloneAt = script.indexOf('git clone');
    expect(gateAt, 'the shared CDN coherence gate is missing').toBeGreaterThan(-1);
    expect(cloneAt, 'the shard clone call is missing').toBeGreaterThan(gateAt);
    expect(script.slice(gateAt, cloneAt)).toContain('cdn_gate_args');
  });

  it('anchors owner resolution to the script and fails closed on missing provisioning', () => {
    expect(script).toContain('script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"');
    expect(script).toContain('repo_root="$(cd -- "$script_dir/../.." && pwd)"');
    expect(script).toContain(`jq -er --arg s "$section" '.[$s] | select(type == "string" and length > 0)'`);
    expect(script).not.toContain('|| echo valerielinc-ops');
    expect(script).toContain('cannot publish $loc $section article fast-path shard');
    expect(script).toContain('exit 1');
  });
});

describe('wait-for-live-article-shards.mjs invariants', () => {
  const script = read('scripts/wait-for-live-article-shards.mjs');

  it('sends a User-Agent on the content fetch', () => {
    // undici's fetch sends none, and the zone firewall answers an empty UA with
    // 403 plus a challenge page — measured: plain fetch -> 403/5730B, same URL
    // with a UA -> 200/23505B. Without this the content check can never match
    // and every publish burns its full timeout reporting failure.
    expect(script).toContain('DEFAULT_LIVE_CHECK_USER_AGENT');
  });

  it('verifies served content, not just HTTP status', () => {
    // A re-published article answers 200 from the old bytes for ~40s while the
    // push propagates; status-only would green-light the search-engine ping on
    // stale content. Observed live: 42s to converge, 200 throughout.
    expect(script).toMatch(/createHash\(['"]sha256['"]\)/);
  });
});

describe('producer wiring stays connected', () => {
  // Removing a dispatch step breaks nothing loudly: the article simply falls
  // back to the 30min-2h deploy and the fast path quietly stops applying to
  // that producer. Same silent-inert class as everything else in this file.
  const producers = [
    '.github/workflows/generate-article.yml',
    '.github/workflows/publish-journalist-articles.yml',
  ];

  for (const producer of producers) {
    it(`${producer} dispatches fast-publish-article.yml`, () => {
      const yml = read(producer);
      expect(yml).toContain('fast-publish-article.yml');
      // Must go through the shared dispatch engine, which is what waits for the
      // pushed SHA to be visible on main before firing.
      expect(yml).toMatch(/trigger-workflow\.sh"?\s+"fast-publish-article\.yml"/);
    });
  }

  it('the reconciler re-dispatches articles the deploy raced past', () => {
    const yml = read('.github/workflows/fast-publish-reconcile.yml');
    // Must key off the deploy build SHA, otherwise it cannot tell which
    // articles the completed build predates.
    expect(yml).toContain('workflow_run.head_sha');
    expect(yml).toContain('reconcile-fast-publish-articles.mjs');
    // It runs without npm ci, so Remote Config must be reachable without
    // firebase-admin or it silently loads no GITHUB_PAT and dispatches nothing.
    expect(yml).not.toMatch(/^\s*run:\s*npm ci\b/m);
    expect(read('scripts/load-rc-env.mjs')).toContain('fetchTemplateViaRest');
  });
});

// A shard push that landed but is not being served yet is NOT an incident, and
// telling the two apart is the whole point of exit code 2. On 2026-08-06 (run
// 31093424415) four URLs timed out during a GitHub Pages `major_outage`, the
// run failed, a priority:high issue was opened — and all four were serving
// correctly when checked afterwards. A false alarm there is not free: it feeds
// the issue-fix loop and burns the shared Claude quota this repo guards.
//
// The trap in "just don't fail on it" is that a step exiting 0 reports
// `outcome == 'success'`, which would let the search-engine ping fire at bytes
// that are not being served — precisely what the verification exists to stop.
// So `delayed` must gate every side-effect too, and these pin both halves.
describe('fast-publish: a delayed publish is not a failure, and not a success either', () => {
  const workflow = read('.github/workflows/fast-publish-article.yml');
  const probe = read('scripts/wait-for-live-article-shards.mjs');

  it('the probe separates "not reachable" from "reachable but stale"', () => {
    expect(probe).toMatch(/process\.exit\(2\)/);
    // Exit 1 must stay reserved for the case where the push did not land.
    const oneIdx = probe.lastIndexOf('process.exit(1)');
    expect(probe.slice(Math.max(0, oneIdx - 600), oneIdx)).toMatch(/NOT REACHABLE|absent/);
  });

  // The two halves of the fix for #5250. They live in different files and
  // nothing links them at runtime: rename either side and the probe silently
  // falls back to "every 404 is a lost push", which is the pre-fix behaviour
  // that failed a run and opened a priority:high issue for an article that was
  // serving correctly minutes later. Exactly the silent-inert class this file
  // exists for — the exit codes themselves are covered behaviourally in
  // tests/wait-for-live-article-shards.test.ts.
  const CONFIRMED_PUSH_ENV = 'FAST_PUBLISH_PUSHED_LOCALES';

  it('the shard-push step publishes which locales actually landed', () => {
    // Only this step can observe the git push result; the probe only ever sees
    // the public URL. Must reach the probe's process, i.e. GITHUB_ENV.
    const pushIdx = workflow.indexOf('Push locale shards');
    const verifyIdx = workflow.indexOf('Verify shard URLs are live');
    const pushBlock = workflow.slice(pushIdx, verifyIdx);
    expect(pushBlock).toContain(`${CONFIRMED_PUSH_ENV}=`);
    expect(pushBlock).toContain('GITHUB_ENV');
  });

  it('the probe classifies from that confirmation, not from reachability alone', () => {
    expect(probe).toContain(CONFIRMED_PUSH_ENV);
    // A first publish 404s for the whole propagation window BECAUSE the push
    // landed, so an unreachable URL may only be condemned once its push is
    // known not to be confirmed.
    expect(probe).toMatch(/absent\s*=\s*unreachable\.filter\(\(url\) => !pushConfirmed\(url\)\)/);
  });

  it('documents exit 2, so a caller cannot mistake it for success', () => {
    expect(probe).toMatch(/\*\s+2 =/);
  });

  it('treats exit 2 as non-fatal in the workflow', () => {
    expect(workflow).toMatch(/delayed=true/);
  });

  it('still refuses to ping search engines while the bytes are stale', () => {
    // The gate is what stops "not fatal" from silently becoming "as good as
    // live". Every side-effecting step must carry it, not just the ping.
    const gated = workflow.match(/steps\.verify\.outputs\.delayed != 'true'/g) ?? [];
    expect(gated.length).toBeGreaterThanOrEqual(3);
    const stage = workflow.slice(workflow.indexOf('Stage verified URLs') - 100,
                                 workflow.indexOf('Hand verified URLs to the shared ledger owner'));
    expect(stage).toContain('VERIFY_DELAYED');
    expect(stage).toContain('[ "$VERIFY_DELAYED" != "true" ]');
    expect(workflow).toContain("needs.fast-publish.outputs.notify_search_engines == 'true'");
  });
});
