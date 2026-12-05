import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { declaredTwinPaths, identicalTwinEntries } from '@/scripts/ci/corpus-ahead-check.mjs';
import {
  FALLBACK_PROTECTED_PATHS,
  SNAPSHOT_EXPIRES_AT,
  SNAPSHOT_PATH,
  SNAPSHOT_SHA256,
  isExpiryOnlyChange,
  snapshotBlockedPaths,
  splitIntroducedHazards,
  transportPathsAtBase,
  verifySnapshot,
} from '@/scripts/ci/identical-twin-import-gate.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');

// La forma della #9887: il gemello `identical` acquista l'import di un modulo
// nuovo che il manifest del corpus non elenca.
const IMPORTER = 'scripts/ci/claude-codex-fallback.mjs';
const MODULE = 'scripts/lib/codex-fallback-contract.mjs';
const HAZARD = { from: IMPORTER, mode: 'identical', spec: '../lib/codex-fallback-contract.mjs', target: MODULE };

describe('splitIntroducedHazards', () => {
  it('replay #9887: importatore e modulo nuovi nella PR → introdotto', () => {
    const base: Record<string, string> = { [IMPORTER]: "import { x } from './claude-rate-limit.mjs';\n" };
    const { introduced, preexisting } = splitIntroducedHazards({
      hazards: [HAZARD],
      changed: new Set([IMPORTER, MODULE]),
      readBase: (rel: string) => base[rel] ?? null,
    });
    expect(introduced).toEqual([HAZARD]);
    expect(preexisting).toEqual([]);
  });

  it('un gemello ritoccato che importava gia\' lo stesso file scoperto → gia\' presente', () => {
    const base: Record<string, string> = {
      [IMPORTER]: "import { CODEX_FALLBACK_MODEL } from '../lib/codex-fallback-contract.mjs';\n",
      [MODULE]: 'export const CODEX_FALLBACK_MODEL = 1;\n',
    };
    const { introduced, preexisting } = splitIntroducedHazards({
      hazards: [HAZARD],
      changed: new Set([IMPORTER]),
      readBase: (rel: string) => base[rel] ?? null,
    });
    expect(introduced).toEqual([]);
    expect(preexisting).toEqual([HAZARD]);
  });

  it('import gia\' presente ma modulo aggiunto dalla PR → introdotto (alla base non risolveva)', () => {
    const base: Record<string, string> = {
      [IMPORTER]: "import { CODEX_FALLBACK_MODEL } from '../lib/codex-fallback-contract.mjs';\n",
    };
    const { introduced } = splitIntroducedHazards({
      hazards: [HAZARD],
      changed: new Set([MODULE]),
      readBase: (rel: string) => base[rel] ?? null,
    });
    expect(introduced).toEqual([HAZARD]);
  });

  it('ne\' importatore ne\' modulo nella PR → gia\' presente, senza leggere la base', () => {
    const readBase = vi.fn(() => null);
    const { introduced, preexisting } = splitIntroducedHazards({
      hazards: [HAZARD],
      changed: new Set(['services/unrelated.ts']),
      readBase,
    });
    expect(introduced).toEqual([]);
    expect(preexisting).toEqual([HAZARD]);
    expect(readBase).not.toHaveBeenCalled();
  });

  it('importatore e modulo invariati ma dichiarazione tolta dalla PR → introdotto', () => {
    const base: Record<string, string> = {
      [IMPORTER]: "import { CODEX_FALLBACK_MODEL } from '../lib/codex-fallback-contract.mjs';\n",
      [MODULE]: 'export const CODEX_FALLBACK_MODEL = 1;\n',
    };
    const { introduced, preexisting } = splitIntroducedHazards({
      hazards: [HAZARD],
      changed: new Set(['.github/transport/nanako-generator-manifest.txt']),
      readBase: (rel: string) => base[rel] ?? null,
      isDeclaredAtBase: (rel: string) => rel === MODULE,
    });
    expect(introduced).toEqual([HAZARD]);
    expect(preexisting).toEqual([]);
  });
});

describe('transportPathsAtBase', () => {
  const noRead = () => {
    throw new Error('la base non va letta');
  };

  it('PR che non tocca il transport: la consegna della base e\' quella di HEAD, senza leggere niente', () => {
    const headPaths = ['scripts/lib/ai-models.mjs'];
    expect(
      transportPathsAtBase({ changed: new Set(['services/x.ts']), headPaths, readBase: noRead, listBase: noRead }),
    ).toBe(headPaths);
  });

  it('PR che cambia il transport manifest: righe e glob letti dalla base', () => {
    const base: Record<string, string> = {
      '.github/transport/nanako-generator-manifest.txt':
        '# commento\nscripts/lib/ai-models.mjs\nscripts/lib/codex-fallback-contract.mjs\nscripts/lib/discovery/**\n',
    };
    const paths = transportPathsAtBase({
      changed: new Set(['.github/transport/nanako-generator-manifest.txt']),
      headPaths: ['scripts/lib/ai-models.mjs'],
      readBase: (rel: string) => base[rel] ?? null,
      listBase: (dir: string) => (dir === 'scripts/lib/discovery' ? ['scripts/lib/discovery/a.mjs'] : []),
    });
    expect(paths.sort()).toEqual([
      'scripts/lib/ai-models.mjs',
      'scripts/lib/codex-fallback-contract.mjs',
      'scripts/lib/discovery/a.mjs',
    ]);
  });
});

describe('ambito condiviso con corpus-ahead-check', () => {
  const manifest = {
    files: [
      { path: 'scripts/ci/a.mjs', mode: 'identical' },
      { path: 'generator/scripts/lib/b.mjs', sitePath: 'scripts/lib/b.mjs', mode: 'identical' },
      { path: 'scripts/ci/c.mjs', mode: 'adapted' },
      { path: 'scripts/ci/only-here.mjs', mode: 'corpus-only' },
      { path: 'scripts/ci/pending.mjs', mode: 'corpus-only-pending' },
    ],
  };

  it('i gemelli sono i soli identical, con il path del sito', () => {
    expect(identicalTwinEntries(manifest)).toEqual([
      { path: 'scripts/ci/a.mjs', mode: 'identical' },
      { path: 'scripts/lib/b.mjs', mode: 'identical' },
    ]);
  });

  it('dichiarato = manifest senza corpus-only* piu\' la consegna del transport', () => {
    expect([...declaredTwinPaths(manifest, ['data/borderCrossings.ts'])].sort()).toEqual([
      'data/borderCrossings.ts',
      'scripts/ci/a.mjs',
      'scripts/ci/c.mjs',
      'scripts/lib/b.mjs',
    ]);
  });
});

// Il cancello vero, su un repo git temporaneo con la forma del checkout di
// `tests.yml`: HEAD e' il merge commit della PR su main, HEAD^1 la punta di main.
describe('identical-twin-import-gate.mjs end-to-end', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function git(cwd: string, ...args: string[]) {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
  }

  function write(root: string, rel: string, text: string) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }

  /**
   * `main` con i file di base, poi i commit della PR. Con `merge` (default) HEAD
   * e' il merge commit `--no-ff`, la forma di `refs/pull/N/merge`; senza, i
   * commit della PR stanno direttamente su main e HEAD ha un solo genitore.
   */
  function repo(baseFiles: Record<string, string | null>, prCommits: Array<Record<string, string | null>>, { merge = true } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-import-gate-'));
    dirs.push(root);
    for (const script of ['corpus-ahead-check.mjs', 'identical-twin-import-gate.mjs']) {
      write(root, `scripts/ci/${script}`, fs.readFileSync(path.join(REPO_ROOT, 'scripts/ci', script), 'utf8'));
    }
    // corpus-ahead-check.mjs takes its default corpus repository from the corpus identity.
    for (const file of ['corpus-identity.mjs', 'corpus-identity.json']) {
      write(root, `scripts/lib/${file}`, fs.readFileSync(path.join(REPO_ROOT, 'scripts/lib', file), 'utf8'));
    }
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    const apply = (files: Record<string, string | null>, message: string) => {
      for (const [rel, text] of Object.entries(files)) {
        if (text === null) fs.rmSync(path.join(root, rel), { force: true });
        else write(root, rel, text);
      }
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', message);
    };
    apply(baseFiles, 'base');
    if (merge) git(root, 'checkout', '-q', '-b', 'pr');
    prCommits.forEach((files, i) => apply(files, `pr ${i + 1}`));
    if (merge) {
      git(root, 'checkout', '-q', 'main');
      git(root, 'merge', '-q', '--no-ff', '-m', 'merge pr', 'pr');
    }
    return root;
  }

  function run(root: string, manifest: object | null, extraArgs: string[] = []) {
    const manifestFile = path.join(root, 'manifest.json');
    if (manifest) fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const res = spawnSync(
      process.execPath,
      ['scripts/ci/identical-twin-import-gate.mjs', '--manifest', manifestFile, ...extraArgs],
      { cwd: root, encoding: 'utf8' },
    );
    return { status: res.status, out: `${res.stdout}${res.stderr}` };
  }

  function sha(root: string, rev: string) {
    return execFileSync('git', ['rev-parse', rev], { cwd: root, encoding: 'utf8' }).trim();
  }

  const manifest = {
    files: [
      { path: IMPORTER, mode: 'identical' },
      { path: 'scripts/ci/claude-rate-limit.mjs', mode: 'adapted' },
    ],
  };
  const before = "import { detectClaudeRateLimit } from './claude-rate-limit.mjs';\n";
  const after = `${before}import { CODEX_FALLBACK_MODEL } from '../lib/codex-fallback-contract.mjs';\n`;
  const moduleText = "export const CODEX_FALLBACK_MODEL = 'm';\n";
  const baseFiles = { [IMPORTER]: before, 'scripts/ci/claude-rate-limit.mjs': 'export const detectClaudeRateLimit = 1;\n' };
  const prFiles = { [IMPORTER]: after, [MODULE]: moduleText };

  it('rosso sulla forma della #9887, con il rimedio', () => {
    const root = repo(baseFiles, [prFiles]);
    const { status, out } = run(root, manifest);
    expect(status).toBe(1);
    expect(out).toContain(`::error file=${IMPORTER}::`);
    expect(out).toContain(MODULE);
    expect(out).toContain('1 introdotti da questa PR');
    expect(out).toContain('loop-sync-manifest.json');
  });

  it('rosso anche se l\'import sta nel PRIMO di due commit della PR: il merge commit copre tutta la PR', () => {
    const root = repo(baseFiles, [prFiles, { 'docs/note.md': 'commit non correlato\n' }]);
    const { status, out } = run(root, manifest);
    expect(status).toBe(1);
    expect(out).toContain('1 introdotti da questa PR');
    // La forma dell'invocazione di tests.yml: base passata esplicitamente.
    const explicit = run(root, manifest, ['--base', sha(root, 'HEAD^1')]);
    expect(explicit.status).toBe(1);
    expect(explicit.out).toContain('1 introdotti da questa PR');
  });

  it('senza --base un HEAD con un solo genitore e\' un rosso esplicito; con --base il confronto e\' esatto', () => {
    const root = repo(baseFiles, [prFiles, { 'docs/note.md': 'commit non correlato\n' }], { merge: false });
    const implicit = run(root, manifest);
    expect(implicit.status).toBe(1);
    expect(implicit.out).toContain("HEAD non e' un merge commit");
    const explicit = run(root, manifest, ['--base', sha(root, 'HEAD~2')]);
    expect(explicit.status).toBe(1);
    expect(explicit.out).toContain('1 introdotti da questa PR');
  });

  it('verde quando il modulo e\' gia\' dichiarato nel manifest del corpus', () => {
    const root = repo(baseFiles, [prFiles]);
    const { status, out } = run(root, { files: [...manifest.files, { path: MODULE, mode: 'identical' }] });
    expect(status).toBe(0);
    expect(out).toContain('0 import non dichiarati');
  });

  it('un pericolo gia\' su main resta un avviso anche se la PR ritocca il gemello', () => {
    const root = repo({ ...baseFiles, [IMPORTER]: after, [MODULE]: moduleText }, [{ [IMPORTER]: `${after}// ritocco\n` }]);
    const { status, out } = run(root, manifest);
    expect(status).toBe(0);
    expect(out).toContain(`::warning file=${IMPORTER}::`);
    expect(out).toContain("1 gia' presenti");
  });

  it('rosso se la PR toglie la riga del transport manifest che copriva l\'import', () => {
    const transport = '.github/transport/nanako-generator-manifest.txt';
    const root = repo(
      { ...baseFiles, [IMPORTER]: after, [MODULE]: moduleText, [transport]: `${MODULE}\n` },
      [{ [transport]: '# niente\n' }],
    );
    const { status, out } = run(root, manifest);
    expect(status).toBe(1);
    expect(out).toContain('1 introdotti da questa PR');
  });

  it('manifest illeggibile: rosso, un cancello che non ha guardato non e\' verde', () => {
    const root = repo(baseFiles, [prFiles]);
    const { status, out } = run(root, null);
    expect(status).toBe(1);
    expect(out).toContain('::error::identical-twin-import-gate: manifest del corpus illeggibile');
  });

  // Il ripiego vero, con `main()` della copia nel repo temporaneo e un `fetch`
  // simulato. L'orologio e' relativo alla scadenza: un rinnovo non rompe i test.
  describe('ripiego sull\'istantanea con corpus simulato', () => {
    const GATE = 'scripts/ci/identical-twin-import-gate.mjs';
    const DAY = 86_400_000;
    const deadline = Date.parse(SNAPSHOT_EXPIRES_AT);
    const snapshotText = fs.readFileSync(path.join(REPO_ROOT, SNAPSHOT_PATH), 'utf8');
    const gateText = fs.readFileSync(path.join(REPO_ROOT, GATE), 'utf8');
    const withSnapshot = { ...baseFiles, [SNAPSHOT_PATH]: snapshotText };
    const unrelated = { 'services/x.ts': 'export const x = 1;\n' };

    type Reply = number | 'network';
    interface Plan {
      manifest?: Reply;
      readme?: Reply;
      /** Risposta alle richieste senza `Authorization`, se diversa. */
      anonymousManifest?: Reply;
      liveBody?: string;
      token?: string;
      now?: number;
    }

    const RUNNER = `
      const plan = JSON.parse(process.env.TWIN_TEST_PLAN);
      const { main } = await import(process.cwd() + '/scripts/ci/identical-twin-import-gate.mjs');
      const fetchImpl = async (url, init) => {
        const authorized = Boolean(init.headers.Authorization);
        const isReadme = url.endsWith('/README.md');
        let reply = isReadme ? plan.readme : plan.manifest;
        if (!isReadme && !authorized && plan.anonymousManifest !== undefined) reply = plan.anonymousManifest;
        console.log('FETCH ' + (isReadme ? 'readme' : 'manifest') + (authorized ? ' auth' : ' anon'));
        if (reply === 'network') throw new TypeError('fetch failed');
        return new Response(reply === 200 ? plan.liveBody ?? 'ok' : 'x', { status: reply });
      };
      process.exit(await main([], { fetchImpl, now: plan.now, retryDelayMs: 0 }));
    `;

    function runFallback(root: string, plan: Plan = {}) {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TWIN_TEST_PLAN: JSON.stringify({ manifest: 404, readme: 404, now: deadline - DAY, ...plan }),
      };
      // The snapshot fallback only applies to the repository it was taken from (the former
      // corpus); the default of corpus-ahead-check is now the corpus identity, so name it here.
      env.CORPUS_REPO = 'nanakokyobashi-rgb/frontaliere-articles';
      delete env.CORPUS_REF;
      delete env.GH_TOKEN;
      if (plan.token) env.GH_TOKEN = plan.token;
      const res = spawnSync(process.execPath, ['--input-type=module', '-e', RUNNER], { cwd: root, encoding: 'utf8', env });
      return { status: res.status, out: `${res.stdout}${res.stderr}` };
    }

    const USED = 'uso l\'istantanea';

    it('l\'istantanea committata ha il digest fissato e dichiara identical il gemello di prova', () => {
      expect(createHash('sha256').update(snapshotText, 'utf8').digest('hex')).toBe(SNAPSHOT_SHA256);
      expect(identicalTwinEntries(JSON.parse(snapshotText)).map((e) => e.path)).toContain(IMPORTER);
    });

    it('404 su manifest e README: verde con avviso, sia ordinaria sia introduttiva', () => {
      for (const root of [repo(withSnapshot, [unrelated]), repo(baseFiles, [{ [SNAPSHOT_PATH]: snapshotText }])]) {
        const { status, out } = runFallback(root);
        expect(out).toContain(`::warning::identical-twin-import-gate: corpus in 404, ${USED}`);
        expect(out).toContain(`manifest ISTANTANEA ${SNAPSHOT_PATH}`);
        expect(status).toBe(0);
      }
    });

    it.each<Reply>([401, 403, 429, 500, 503, 'network'])('manifest %s: rosso, nessun ripiego', (reply) => {
      const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { manifest: reply });
      expect(status).toBe(1);
      expect(out).not.toContain(USED);
    });

    it.each<Reply>([200, 401, 403, 429, 500, 'network'])('manifest 404 ma README %s: rosso, nessun ripiego', (reply) => {
      const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { readme: reply });
      expect(status).toBe(1);
      expect(out).not.toContain(USED);
    });

    it.each<Reply>([200, 401, 429])('404 col token ma conferma anonima %s: rosso, e la conferma non porta credenziali', (reply) => {
      const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { token: 'non-valido', anonymousManifest: reply });
      expect(out).toContain('FETCH manifest anon');
      expect(out).not.toContain(USED);
      expect(status).toBe(1);
    });

    it('con GH_TOKEN anche la conferma sul README e\' anonima', () => {
      const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { token: 'qualunque' });
      expect(out).toContain('FETCH readme anon');
      expect(out).not.toContain('FETCH readme auth');
      expect(status).toBe(0);
    });

    it('il manifest vivo ha la precedenza, anche a istantanea alterata e scaduta', () => {
      const root = repo({ ...baseFiles, [SNAPSHOT_PATH]: '{}' }, [prFiles]);
      const { status, out } = runFallback(root, { manifest: 200, liveBody: JSON.stringify(manifest), now: deadline + DAY });
      expect(out).not.toContain(USED);
      expect(out).toContain('1 introdotti da questa PR');
      expect(status).toBe(1);
    });

    it('un manifest vivo malformato e\' rosso, non apre il ripiego', () => {
      for (const liveBody of ['{', '{}']) {
        const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { manifest: 200, liveBody });
        expect(out).not.toContain(USED);
        expect(status).toBe(1);
      }
    });

    it.each<[string, string | null]>([
      ['modificato', `${before}// ritocco\n`],
      ['cancellato', null],
    ])('gemello identical %s: rosso, anche nella PR introduttiva', (_label, content) => {
      for (const root of [
        repo(withSnapshot, [{ [IMPORTER]: content }]),
        repo(baseFiles, [{ [SNAPSHOT_PATH]: snapshotText, [IMPORTER]: content }]),
      ]) {
        const { status, out } = runFallback(root);
        expect(out).toContain(`la PR tocca file non verificabili senza il manifest vivo: ${IMPORTER}`);
        expect(status).toBe(1);
      }
    });

    it('istantanea alterata: rosso, sia introdotta sia cambiata dalla PR', () => {
      const tampered = `${snapshotText} `;
      const introduced = runFallback(repo(baseFiles, [{ [SNAPSHOT_PATH]: tampered }]));
      expect(introduced.out).toContain('digest');
      expect(introduced.status).toBe(1);
      const changed = runFallback(repo(withSnapshot, [{ [SNAPSHOT_PATH]: tampered }]));
      expect(changed.out).toContain(`non verificabili senza il manifest vivo: ${SNAPSHOT_PATH}`);
      expect(changed.status).toBe(1);
    });

    it('alla scadenza: rosso', () => {
      const { status, out } = runFallback(repo(withSnapshot, [unrelated]), { now: deadline });
      expect(out).toContain('istantanea scaduta');
      expect(status).toBe(1);
    });

    it('rinnovo: passa a scadenza superata solo se cambia la sola data', () => {
      const next = new Date(deadline + 7 * DAY).toISOString().replace('.000Z', 'Z');
      const renewed = gateText.replace(
        `export const SNAPSHOT_EXPIRES_AT = '${SNAPSHOT_EXPIRES_AT}';`,
        `export const SNAPSHOT_EXPIRES_AT = '${next}';`,
      );
      const now = deadline + DAY;
      const pure = runFallback(repo(withSnapshot, [{ [GATE]: renewed }]), { now });
      expect(pure.out).toContain(USED);
      expect(pure.status).toBe(0);
      for (const extra of [{ [GATE]: renewed, ...unrelated }, { [GATE]: `${renewed}// altro\n` }]) {
        const { status, out } = runFallback(repo(withSnapshot, [extra]), { now });
        expect(out).toContain(`non verificabili senza il manifest vivo: ${GATE}`);
        expect(status).toBe(1);
      }
    });

    it('l\'analisi degli import resta attiva sull\'istantanea', () => {
      // Il gemello non cambia: la PR aggiunge il file che importa, non dichiarato.
      const target = 'scripts/lib/twin-test-new-module.mjs';
      const importing = `${before}import { y } from '../lib/twin-test-new-module.mjs';\n`;
      const root = repo({ ...withSnapshot, [IMPORTER]: importing }, [{ [target]: 'export const y = 1;\n' }]);
      const { status, out } = runFallback(root);
      expect(out).toContain(USED);
      expect(out).toContain('1 introdotti da questa PR');
      expect(status).toBe(1);
    });
  });

  it('base non risolvibile: rosso', () => {
    const root = repo(baseFiles, [prFiles]);
    const { status, out } = run(root, manifest, ['--base', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef']);
    expect(status).toBe(1);
    expect(out).toContain('::error::identical-twin-import-gate: base del confronto non risolvibile');
  });
});

describe('tests.yml', () => {
  const workflow = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/tests.yml'), 'utf8');

  it('il cancello e\' nel roster dei gate indipendenti, solo su PR e merge queue', () => {
    expect(workflow).toContain('expected_labels+=(twin-imports)');
    expect(workflow).toContain(
      `start_gate twin-imports 'CORPUS_REPO=consolatoliechtenstein-art/frontaliere-articles node scripts/ci/identical-twin-import-gate.mjs \${TWIN_GATE_BASE:+--base "$TWIN_GATE_BASE"}'`,
    );
    expect(workflow).toContain(
      'TWIN_GATE_BASE: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}',
    );
    expect(workflow).toMatch(
      /RUN_TWIN_IMPORTS: \$\{\{ steps\.body_contract\.outcome != 'failure' && \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) \}\}/,
    );
  });
});

describe('ripiego temporaneo sull\'istantanea', () => {
  const manifest = { files: [{ path: 'scripts/ci/a.mjs', mode: 'identical' }, { path: 'scripts/ci/b.mjs', mode: 'adapted' }] };
  const text = JSON.stringify(manifest);
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  const expiresAt = '2026-12-06T00:00:00Z';

  it('accetta solo digest esatto e prima della scadenza', () => {
    const now = Date.parse('2026-12-05T23:59:59Z');
    expect(verifySnapshot({ text, now, sha256, expiresAt })).toEqual(manifest);
    expect(() => verifySnapshot({ text: `${text} `, now, sha256, expiresAt })).toThrow(/digest/);
    expect(() => verifySnapshot({ text, now: Date.parse(expiresAt), sha256, expiresAt })).toThrow(/scaduta/);
  });

  it('blocca i gemelli identical sempre; la PR introduttiva cambia solo gate e istantanea', () => {
    const changed = new Set(['scripts/ci/a.mjs', 'scripts/ci/b.mjs', ...FALLBACK_PROTECTED_PATHS]);
    expect(snapshotBlockedPaths({ manifest, changed, bootstrap: true })).toEqual(
      [
        'scripts/ci/a.mjs',
        ...FALLBACK_PROTECTED_PATHS.filter(
          (p) => p !== 'scripts/ci/identical-twin-import-gate.mjs' && p !== 'scripts/ci/data/identical-twin-manifest-snapshot.json',
        ),
      ].sort(),
    );
    expect(snapshotBlockedPaths({ manifest, changed, bootstrap: false })).toEqual(
      ['scripts/ci/a.mjs', ...FALLBACK_PROTECTED_PATHS].sort(),
    );
  });

  it('rinnovo: passa solo la PR che cambia la sola riga di scadenza', () => {
    const line = (d: string) => `a\nexport const SNAPSHOT_EXPIRES_AT = '${d}';\nb\n`;
    expect(isExpiryOnlyChange(line('2026-12-06T00:00:00Z'), line('2026-12-13T00:00:00Z'))).toBe(true);
    expect(isExpiryOnlyChange(line('2026-12-06T00:00:00Z'), `${line('2026-12-13T00:00:00Z')}c\n`)).toBe(false);
    const gate = 'scripts/ci/identical-twin-import-gate.mjs';
    expect(snapshotBlockedPaths({ manifest, changed: new Set([gate]), bootstrap: false, renewal: true })).toEqual([]);
    expect(snapshotBlockedPaths({ manifest, changed: new Set([gate, 'x']), bootstrap: false, renewal: true })).toEqual([gate]);
  });

  it('rifiuta una scadenza oltre la finestra massima', () => {
    const now = Date.parse('2026-11-01T00:00:00Z');
    expect(() => verifySnapshot({ text, now, sha256, expiresAt })).toThrow(/finestra massima/);
  });
});
