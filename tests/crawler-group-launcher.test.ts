import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  GROUP_IDS,
  STEP,
  CLOUD_RUN_CALLER_REPOSITORY,
  HARD_RUNNER_MAX_PARALLEL,
  capGroupParallelism,
  runGroup,
  cloudContext,
  inputsWithRunnerEnv,
  evaluateExpression,
  filterAggregateBody,
  interpolate,
  launchMemberLines,
  loadGroupPlan,
  planFromWorkflowText,
  renderGeneratedGroupWorkflows,
  restrictExpectedCrawlers,
  sharedLauncherScript,
  stripRelayEnv,
  stripRelayLines,
  supportsDueFilter,
} from '../scripts/ci/crawler-group-launcher.mjs';

const REPO = path.resolve(__dirname, '..');
const context = cloudContext({ waveId: '1789000000', token: '1789000000-1', group: '07', mode: 'shadow', tempDir: '/tmp/x', steps: { 'crawler-launch-a': { outcome: 'success' } } });

describe('valutazione delle espressioni GitHub nel contesto cloud-run', () => {
  it('risolve le forme usate dai workflow di gruppo', () => {
    expect(evaluateExpression("inputs.timeout_ms || ''", context)).toBe('');
    expect(evaluateExpression("inputs.strict_localization || '1'", context)).toBe('1');
    expect(evaluateExpression("inputs.generation_token || format('{0}-{1}', github.run_id, github.run_attempt)", context)).toBe('1789000000-1');
    expect(evaluateExpression("steps['crawler-launch-a'].outcome", context)).toBe('success');
    expect(evaluateExpression("steps.setup_claude_haiku_fallback.outputs.codex_auth_broker_socket", context)).toBe('');
    expect(evaluateExpression("steps.crawler_aggregate.outputs.wait_outcome || 'failure'", context)).toBe('failure');
    expect(evaluateExpression("inputs.strict_localization == 'false' && '0' || '1'", context)).toBe('1');
    expect(evaluateExpression('github.repository', context)).toBe(CLOUD_RUN_CALLER_REPOSITORY);
  });

  it('non inventa contesti sconosciuti', () => {
    expect(() => evaluateExpression('matrix.os', context)).toThrow(/unsupported context/);
    expect(() => evaluateExpression('toJSON(github)', context)).toThrow();
  });

  it('mantiene il backslash che precede un\'espressione, come GitHub', () => {
    expect(interpolate("\\${{ inputs.skip_ai_translation || '0' }}", context)).toBe('\\0');
  });
});

describe('piano di gruppo derivato dal workflow generato', () => {
  const generated = renderGeneratedGroupWorkflows();

  it('i 25 gruppi committati sono identici a quelli che il generatore produce ora', async () => {
    const results = await generated;
    expect(results).toHaveLength(25);
    for (const result of results) {
      const committed = fs.readFileSync(path.join(REPO, '.github/workflows', result.fileName), 'utf8');
      const marker = '# AUTO-GENERATED';
      expect(committed.slice(committed.indexOf(marker)), result.fileName).toBe(result.content.slice(result.content.indexOf(marker)));
    }
  }, 120_000);

  it('per ogni gruppo membri e comandi coincidono con il roster del generatore', async () => {
    const results = await generated;
    let total = 0;
    for (const result of results) {
      const group = String(result.groupIndex).padStart(2, '0');
      const plan = loadGroupPlan(group);
      expect(plan.members.map((m) => m.slug), group).toEqual(result.members);
      const yamlPlan = planFromWorkflowText(result.content);
      expect(yamlPlan.members.map((m) => m.slug)).toEqual(result.members);
      for (const [index, member] of plan.members.entries()) {
        expect(member.command.length, `${group}/${member.slug}`).toBeGreaterThan(0);
        expect(member.minutes).toBeGreaterThan(0);
        expect(member.crawlerId).toBe(yamlPlan.members[index].crawlerId);
        expect(member.command).toBe(yamlPlan.members[index].command);
        expect(member.slice).toMatch(/^data\/jobs\/by-crawler\/.+\.json$/);
      }
      total += plan.members.length;
      const lines = launchMemberLines(plan);
      expect(lines).toHaveLength(plan.members.length);
      expect(lines[0]).toMatch(/^launch_member \S+ \S+ \d+ \S/);
    }
    // il roster cresce quando si aggiunge un crawler (721 -> 722 il 2026-12-15): il conto deve coincidere con quello del
    // generatore, non con un numero scritto a mano, e non puo' scendere sotto i 721 gia' coperti.
    expect(total).toBe(results.reduce((count, result) => count + result.members.length, 0));
    expect(total).toBeGreaterThanOrEqual(721);
  }, 120_000);

  it('il launcher condiviso e\' quello del workflow, senza copie', () => {
    for (const group of GROUP_IDS) {
      const plan = loadGroupPlan(group);
      const doc = YAML.parse(fs.readFileSync(path.join(REPO, `.github/workflows/crawler-group-${group}.yml`), 'utf8'));
      const job = Object.values(doc.jobs)[0] as { steps: Array<{ name?: string; run?: string }> };
      expect(sharedLauncherScript(plan)).toBe(job.steps.find((step) => step.name === STEP.sharedLauncher)!.run);
      expect(sharedLauncherScript(plan)).toContain('flock');
    }
  });

  it('il relay e\' spento per costruzione in ogni gruppo', () => {
    let relayMembers = 0;
    for (const group of GROUP_IDS) {
      const plan = loadGroupPlan(group);
      for (const member of plan.members) {
        if (member.relayInYaml) relayMembers += 1;
        expect(stripRelayLines(member.launch.run), `${group}/${member.slug}`).not.toMatch(/RELAY/);
        expect(Object.keys(stripRelayEnv(member.launch.env ?? {})).filter((key) => key.startsWith('JOBS_SOURCE_RELAY'))).toEqual([]);
      }
    }
    expect(relayMembers).toBe(42);
  });

  it('filtra l\'aggregazione sui membri dovuti e resta identica quando lo sono tutti', () => {
    for (const group of GROUP_IDS) {
      const plan = loadGroupPlan(group);
      const slugs = plan.members.map((m) => m.slug);
      if (!supportsDueFilter(plan)) {
        expect(group).toBe('25');
        continue;
      }
      expect(filterAggregateBody(plan.aggregate.run, slugs, slugs)).toBe(plan.aggregate.run);
      if (slugs.length > 1) {
        const subset = slugs.slice(0, 2);
        const body = filterAggregateBody(plan.aggregate.run, subset, slugs);
        const kept = body.split('\n').filter((l) => /^\s*aggregate_crawler_member '/.test(l));
        expect(kept).toHaveLength(2);
      }
    }
  });

  it('restringe il roster del finalizzatore ai membri dovuti', () => {
    const env = JSON.stringify([{ crawlerId: 'a', primarySlice: 'data/jobs/by-crawler/a.json' }, { crawlerId: 'b', primarySlice: 'data/jobs/by-crawler/b.json' }]);
    expect(JSON.parse(restrictExpectedCrawlers(env, ['b']))).toEqual([{ crawlerId: 'b', primarySlice: 'data/jobs/by-crawler/b.json' }]);
    expect(restrictExpectedCrawlers(env, null)).toBe(env);
  });

  it('il parallelismo del gruppo segue il valore operativo del runner, entro il tetto nel codice', () => {
    // default: 4. Il gruppo 24 (8) scende a 4, i gruppi con 4 restano a 4, quelli con 3 (15, 16) non si toccano.
    const base = { CRAWLER_GROUP_MAX_PARALLEL: '8' };
    expect(capGroupParallelism(base)).toEqual({ capped: true, from: 8, to: 4 });
    expect(base.CRAWLER_GROUP_MAX_PARALLEL).toBe('4');
    const four = { CRAWLER_GROUP_MAX_PARALLEL: '4' };
    expect(capGroupParallelism(four).capped).toBe(false);
    const low = { CRAWLER_GROUP_MAX_PARALLEL: '3' };
    expect(capGroupParallelism(low).capped).toBe(false);
    expect(low.CRAWLER_GROUP_MAX_PARALLEL).toBe('3');
    // un valore operativo piu' basso abbassa i gruppi da 4 in su, mai quelli bassi di proposito
    const custom = { CRAWLER_GROUP_MAX_PARALLEL: '8', CRAWLER_RUNNER_MAX_PARALLEL_CAP: '2' };
    capGroupParallelism(custom);
    expect(custom.CRAWLER_GROUP_MAX_PARALLEL).toBe('2');
    const lowKept = { CRAWLER_GROUP_MAX_PARALLEL: '3', CRAWLER_RUNNER_MAX_PARALLEL_CAP: '8' };
    expect(capGroupParallelism(lowKept).capped).toBe(false);
    expect(lowKept.CRAWLER_GROUP_MAX_PARALLEL).toBe('3');
    // con valore operativo 8 i gruppi da 4 salgono a 8 (misura del gruppo 07)
    const eight = { CRAWLER_GROUP_MAX_PARALLEL: '4', CRAWLER_RUNNER_MAX_PARALLEL_CAP: '8' };
    expect(capGroupParallelism(eight)).toEqual({ capped: true, from: 4, to: 8 });
    expect(eight.CRAWLER_GROUP_MAX_PARALLEL).toBe('8');
    // il tetto nel codice non si supera con la variabile
    const raised = { CRAWLER_GROUP_MAX_PARALLEL: '4', CRAWLER_RUNNER_MAX_PARALLEL_CAP: '16' };
    expect(capGroupParallelism(raised)).toEqual({ capped: true, from: 4, to: HARD_RUNNER_MAX_PARALLEL });
    expect(raised.CRAWLER_GROUP_MAX_PARALLEL).toBe('8');
    expect(HARD_RUNNER_MAX_PARALLEL).toBe(8);
    const nonsense = { CRAWLER_GROUP_MAX_PARALLEL: '4', CRAWLER_RUNNER_MAX_PARALLEL_CAP: 'abc' };
    capGroupParallelism(nonsense);
    expect(nonsense.CRAWLER_GROUP_MAX_PARALLEL).toBe('4');
    const bogus = { CRAWLER_GROUP_MAX_PARALLEL: 'x' };
    expect(capGroupParallelism(bogus).capped).toBe(false);
    expect(bogus.CRAWLER_GROUP_MAX_PARALLEL).toBe('x');
    // Il gruppo 24 chiede 8 e i gruppi 15/16 chiedono 3 nei workflow committati.
    expect(loadGroupPlan('24').jobEnv.CRAWLER_GROUP_MAX_PARALLEL).toBe('8');
    expect(loadGroupPlan('15').jobEnv.CRAWLER_GROUP_MAX_PARALLEL).toBe('3');
  });

  describe('controllo delle lacune prima della consegna', () => {
    function syntheticPlan(markers: string) {
      const step = (run: string, extra: Record<string, unknown> = {}) => ({ run, ...extra });
      return {
        group: '07',
        jobEnv: {},
        members: [{
          slug: 'uno', crawlerId: 'uno', slice: 'data/jobs/by-crawler/uno.json', minutes: 5, relayInYaml: false, command: 'true',
          launch: step(`echo launched >> ${markers}/calls.txt`), result: step(`echo result >> ${markers}/calls.txt`),
        }],
        sharedLauncher: step(`echo shared >> ${markers}/calls.txt`),
        aggregate: step(`aggregate_crawler_member() { :; }\necho wait_outcome=success >> "$GITHUB_OUTPUT"\naggregate_crawler_member 'uno'\necho aggregate >> ${markers}/calls.txt`),
        commit: step(`echo COMMIT >> ${markers}/calls.txt`),
        finalizer: step(`echo FINALIZER >> ${markers}/calls.txt`, { env: { CRAWLER_GENERATION_EXPECTED_CRAWLERS: '[{"crawlerId":"uno"}]' } }),
        ledger: step(`echo LEDGER >> ${markers}/calls.txt`),
        failGate: step(`echo failgate >> ${markers}/calls.txt`),
      };
    }
    const run = async (gapCode: number, mode: 'commit' | 'shadow') => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gap-check-'));
      const calls = path.join(dir, 'calls.txt');
      fs.writeFileSync(calls, '');
      const hookCalls: string[] = [];
      const result = await runGroup({
        group: '07', mode, waveId: '1', token: '1-1', stateDir: path.join(dir, 'state'), workDir: dir, plan: syntheticPlan(dir) as never,
        log: () => {},
        hooks: {
          gapCheck: async () => { hookCalls.push('gap'); return gapCode; },
          beforeCommit: async () => { hookCalls.push('before-commit'); return 0; },
        },
      });
      return { result, calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean), hookCalls };
    };

    it('con una lacuna in modo commit non parte nessuna consegna: ne commit, ne finalizzatore, ne ledger', async () => {
      const { result, calls, hookCalls } = await run(6, 'commit');
      expect(result.ok).toBe(false);
      expect(result.phase).toBe('gap-check');
      expect(result.exitCode).toBe(6);
      expect(hookCalls).toEqual(['gap']);          // neppure il filtro dei timestamp
      expect(calls).toContain('aggregate');         // i crawler hanno girato
      for (const forbidden of ['COMMIT', 'FINALIZER', 'LEDGER']) expect(calls).not.toContain(forbidden);
    });

    it('senza lacune la consegna parte, dopo il controllo e dopo il filtro dei timestamp', async () => {
      const { result, calls, hookCalls } = await run(0, 'commit');
      expect(result.ok).toBe(true);
      expect(hookCalls).toEqual(['gap', 'before-commit']);
      expect(calls).toEqual(expect.arrayContaining(['COMMIT', 'FINALIZER', 'LEDGER']));
      expect(calls.indexOf('aggregate')).toBeLessThan(calls.indexOf('COMMIT'));
    });

    it('in shadow non si consegna mai e il controllo prima della consegna non gira', async () => {
      const { calls, hookCalls } = await run(6, 'shadow');
      expect(hookCalls).toEqual([]);
      for (const forbidden of ['COMMIT', 'FINALIZER', 'LEDGER']) expect(calls).not.toContain(forbidden);
    });
  });

  it('nessun passo dei workflow di gruppo scrive SKIP_AI_TRANSLATION con un backslash davanti all\'espressione', () => {
    // `\${{ ... }}` produce il valore `\0`/`\1`, che non e' mai "1": alten e grace non saltavano mai la traduzione.
    const root = REPO;
    const manifest = fs.readFileSync(path.join(root, 'data', 'crawler-manifest.json'), 'utf8');
    expect(manifest).not.toMatch(/\\\\\$\{\{/);
    for (const name of fs.readdirSync(path.join(root, '.github', 'workflows')).filter((f) => /^crawler-group-\d+(-logic)?\.yml$/.test(f))) {
      const text = fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');
      expect(text, name).not.toMatch(/SKIP_AI_TRANSLATION: \\\$\{\{/);
    }
  });

  describe('SKIP_AI_TRANSLATION dell\'ambiente del job arriva ai membri', () => {
    it('inputsWithRunnerEnv: solo "1" attiva l\'input, un input esplicito vince, nessuna env = invariato', () => {
      expect(inputsWithRunnerEnv({ SKIP_AI_TRANSLATION: '1' }, {})).toEqual({ skip_ai_translation: '1' });
      expect(inputsWithRunnerEnv({ SKIP_AI_TRANSLATION: '0' }, {})).toEqual({});
      expect(inputsWithRunnerEnv({ SKIP_AI_TRANSLATION: 'true' }, {})).toEqual({});
      expect(inputsWithRunnerEnv({}, {})).toEqual({});
      expect(inputsWithRunnerEnv({ SKIP_AI_TRANSLATION: '1' }, { skip_ai_translation: '0' })).toEqual({ skip_ai_translation: '0' });
      expect(inputsWithRunnerEnv(undefined, { timeout_ms: '5' })).toEqual({ timeout_ms: '5' });
    });

    const memberSeen = async (envValue: string | undefined) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skip-ai-'));
      const out = path.join(dir, 'seen.txt');
      const step = (run: string, extra: Record<string, unknown> = {}) => ({ run, ...extra });
      const plan = {
        group: '07', jobEnv: {},
        members: [{
          slug: 'uno', crawlerId: 'uno', slice: 'data/jobs/by-crawler/uno.json', minutes: 5, relayInYaml: false, command: 'true',
          // come i passi veri dei workflow di gruppo: il valore dell'input, o '0', scritto nell'env del membro
          launch: step(`echo "skip=$SKIP_AI_TRANSLATION" >> ${out}`, { env: { SKIP_AI_TRANSLATION: "${{ inputs.skip_ai_translation || '0' }}" } }),
          result: step('true'),
        }],
        sharedLauncher: step('true'),
        aggregate: step('echo wait_outcome=success >> "$GITHUB_OUTPUT"'),
        commit: step('true'), finalizer: step('true'), ledger: step('true'), failGate: step('true'),
      };
      const env: Record<string, string> = { ...process.env } as Record<string, string>;
      delete env.SKIP_AI_TRANSLATION;
      if (envValue !== undefined) env.SKIP_AI_TRANSLATION = envValue;
      await runGroup({ group: '07', mode: 'shadow', waveId: '1', token: '1-1', stateDir: path.join(dir, 'state'), workDir: dir, plan: plan as never, env, log: () => {} });
      return fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '';
    };

    it('con SKIP_AI_TRANSLATION=1 sul job il membro lo vede a 1, non a 0', async () => {
      expect(await memberSeen('1')).toBe('skip=1');
    });

    it('senza la variabile il comportamento di prima non cambia: il membro vede 0', async () => {
      expect(await memberSeen(undefined)).toBe('skip=0');
    });
  });
});
