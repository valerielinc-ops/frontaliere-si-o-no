import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEMBER_DURATIONS_PATH } from '../scripts/ci/crawler-group-launcher.mjs';
import {
  FIXED_CODE_ROOTS,
  SHARED_DATA_DIRS,
  shellSiblingRefs,
  npmScriptRefs,
  brandRelabelParserRefs,
  crossMemberSliceKeys,
  shellRefs,
  shellMissingRefs,
  SHELL_DELIVERY_RE,
  SHARED_DATA_PATHS,
  computeClosure,
  escapeSparsePath,
  groupClosure,
  groupMemberKeys,
  memberDataPaths,
  parseSpecifiers,
  resolveInTree,
  stripComments,
} from '../scripts/ci/crawler-runner-closure.mjs';

const REPO = path.resolve(__dirname, '..');
const trackedFiles = () => execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(Boolean);

describe('chiusura di import del runner: pezzi', () => {
  it('include il file delle durate dei membri nelle radici fisse', () => {
    const relativePath = path.relative(REPO, MEMBER_DURATIONS_PATH).split(path.sep).join('/');
    expect(FIXED_CODE_ROOTS).toContain(relativePath);
  });

  it('legge import statici, dinamici, export-from e require', () => {
    const source = `
      import a from './a.mjs';
      import { b } from "../lib/b.mjs";
      export * from './c.mjs';
      export { d } from './d.mjs';
      const e = await import('./e.mjs');
      const f = require('./f.cjs');
      import 'node:fs';
    `;
    expect(parseSpecifiers(source)).toEqual(['./a.mjs', '../lib/b.mjs', './c.mjs', './d.mjs', './e.mjs', './f.cjs', 'node:fs']);
  });

  it('non segue i path citati nei commenti ma tiene stringhe e URL', () => {
    const stripped = stripComments("// scripts/lib/solo-commento.mjs\n/* scripts/lib/blocco.mjs */\nconst u = 'https://example.org/x'; const p = 'scripts/lib/vero.mjs'; // coda scripts/lib/coda.mjs");
    expect(stripped).not.toContain('solo-commento');
    expect(stripped).not.toContain('blocco');
    expect(stripped).not.toContain('coda');
    expect(stripped).toContain('https://example.org/x');
    expect(stripped).toContain('scripts/lib/vero.mjs');
  });

  it('risolve con le estensioni e index, solo dentro l\'albero dello SHA', () => {
    const tree = new Set(['scripts/lib/a.mjs', 'scripts/lib/dir/index.mjs', 'build-plugins/shared/x.ts', 'data/y.json']);
    expect(resolveInTree('scripts/ci/main.mjs', '../lib/a', tree)).toBe('scripts/lib/a.mjs');
    expect(resolveInTree('scripts/ci/main.mjs', '../lib/dir', tree)).toBe('scripts/lib/dir/index.mjs');
    expect(resolveInTree('scripts/ci/main.mjs', '../../build-plugins/shared/x.ts', tree)).toBe('build-plugins/shared/x.ts');
    expect(resolveInTree('scripts/ci/main.mjs', '../lib/assente.mjs', tree)).toBeNull();
    expect(resolveInTree('scripts/ci/main.mjs', 'data/y.json', tree)).toBe('data/y.json');
  });

  it('a giri: i file non ancora sul disco sono pending, quelli letti espandono la chiusura', () => {
    const tree = new Set(['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs', 'scripts/non-importato.mjs']);
    const disk: Record<string, string> = { 'scripts/a.mjs': "import './b.mjs';", 'scripts/b.mjs': "import './c.mjs'; // scripts/non-importato.mjs" };
    const round1 = computeClosure({ roots: ['scripts/a.mjs'], treeSet: tree, readFile: (rel: string) => disk[rel] ?? null });
    expect(round1.files).toEqual(['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs']);
    expect(round1.pending).toEqual(['scripts/c.mjs']);
    disk['scripts/c.mjs'] = 'export const c = 1;';
    const round2 = computeClosure({ roots: ['scripts/a.mjs'], treeSet: tree, readFile: (rel: string) => disk[rel] ?? null });
    expect(round2.pending).toEqual([]);
    expect(round2.files).not.toContain('scripts/non-importato.mjs');
  });

  it('un symlink segue il bersaglio, tranne quelli esclusi dalla ricetta di produzione', () => {
    const tree = new Set(['services/link.ts', 'packages/articles/vero.ts', 'services/locales/meta.ts', 'packages/articles/content/meta.ts']);
    const disk: Record<string, string | { link: string }> = {
      'services/link.ts': { link: '../packages/articles/vero.ts' },
      'packages/articles/vero.ts': 'export const v = 1;',
      'services/locales/meta.ts': { link: '../../packages/articles/content/meta.ts' },
    };
    const result = computeClosure({ roots: ['services/link.ts', 'services/locales/meta.ts'], treeSet: tree, readFile: (rel: string) => disk[rel] ?? null });
    expect(result.files).toContain('packages/articles/vero.ts');
    expect(result.files).not.toContain('packages/articles/content/meta.ts');
    expect(result.pending).toEqual([]);
  });

  it('i path dello sparse sono esatti e protetti', () => {
    expect(escapeSparsePath('scripts/lib/a.mjs')).toBe('/scripts/lib/a.mjs');
    expect(escapeSparsePath('data/x[1]*.json')).toBe('/data/x\\[1\\]\\*.json');
  });

  it('i dati per chiave sono esatti: slice, scaduti (con shard), summary e spec; mai un jolly di cartella', () => {
    const list = [
      'data/jobs/by-crawler/aaa.json', 'data/jobs/by-crawler/bbb.json',
      'data/jobs/expired/by-crawler/aaa.json', 'data/jobs/expired/by-crawler/aaa.shard-001.json', 'data/jobs/expired/by-crawler/aaa.shard-002.json',
      'data/jobs/expired/by-crawler/aaab.json', 'data/jobs/expired/by-crawler/bbb.json',
      'data/jobs-crawler-summaries/by-crawler/aaa.json', 'data/prospector/crawlers/aaa.json',
    ];
    expect(memberDataPaths(['aaa'], new Set(list), list)).toEqual([
      'data/jobs-crawler-summaries/by-crawler/aaa.json',
      'data/jobs/by-crawler/aaa.json',
      'data/jobs/expired/by-crawler/aaa.json',
      'data/jobs/expired/by-crawler/aaa.shard-001.json',
      'data/jobs/expired/by-crawler/aaa.shard-002.json',
      'data/prospector/crawlers/aaa.json',
    ]);
  });

  it('le chiavi dei membri vengono dal workflow del gruppo', () => {
    const text = "        id: crawler-launch-uno\n          JOBS_SLICE_FILE: data/jobs/by-crawler/uno-ch.json\n        id: crawler-launch-due\n";
    expect(groupMemberKeys(text)).toEqual(['due', 'uno', 'uno-ch']);
  });
});

describe('script di shell: fratelli chiamati per nome', () => {
  const tree = new Set(['scripts/lib/a.sh', 'scripts/lib/b.sh', 'scripts/lib/c.mjs', 'scripts/ci/d.mjs', 'scripts/lib/solo-commento.sh', 'data/x.js']);
  it('trova i nomi rispetto alla cartella dello script, anche con ../ e senza il path', () => {
    const text = [
      '# chiama solo-commento.sh in un commento',
      'bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/b.sh"',
      'node "$(dirname "$0")/c.mjs" --x',
      'node "$(dirname "$0")/../ci/d.mjs"',
      'echo data/x.js',
    ].join('\n');
    expect(shellSiblingRefs('scripts/lib/a.sh', text, tree).sort()).toEqual(['scripts/ci/d.mjs', 'scripts/lib/b.sh', 'scripts/lib/c.mjs']);
  });
});

describe('membri con le slice di piu\' chiavi', () => {
  it('trova nelle stringhe dello script le chiavi che sono slice esistenti, escluse le proprie', () => {
    const tree = new Set(['data/jobs/by-crawler/swatchgroup.json', 'data/jobs/by-crawler/rado.json', 'data/jobs/by-crawler/nivarox-swatch-group.json']);
    const source = `const KEYS = ['swatchgroup', "rado", \`nivarox-swatch-group\`, 'non-una-slice'];`;
    expect(crossMemberSliceKeys([source], ['swatchgroup'], tree)).toEqual(['nivarox-swatch-group', 'rado']);
    expect(crossMemberSliceKeys([], ['x'], tree)).toEqual([]);
  });

  it('sul repository il gruppo 06 porta i dati delle sei societa\' Swatch Group (C4)', () => {
    const tracked = trackedFiles();
    const result = groupClosure({ group: '06', treeList: tracked, root: REPO });
    const paths = new Set(result.paths);
    for (const key of ['swiss-timing-swatch-group', 'comadur-swatch-group', 'eta-sa-swatch-group', 'nivarox-swatch-group', 'rado', 'swatch-group-assembly']) {
      expect(paths.has(`data/jobs/by-crawler/${key}.json`), key).toBe(true);
    }
    expect(result.crossMemberKeys).toContain('rado');
    // un gruppo senza membri multi-chiave non porta altre slice oltre le proprie
    const plain = groupClosure({ group: '24', treeList: tracked, root: REPO });
    expect(plain.paths.filter((p: string) => p.startsWith('data/jobs/by-crawler/')).length).toBeLessThan(60);
  });
});

it('carries the JYSK relocation manifest in the VM checkout for group 11', () => {
  const tracked = trackedFiles();
  const manifest = 'data/job-canton-relocations.json';
  const result = groupClosure({ group: '11', treeList: tracked, root: REPO });
  expect(result.paths).toContain('scripts/update-jysk-jobs.mjs');
  expect(result.paths).toContain(manifest);
  expect(result.sparse).toContain('/' + manifest);
  const unrelated = groupClosure({ group: '24', treeList: tracked, root: REPO });
  expect(unrelated.paths).not.toContain(manifest);
});

describe('letture nascoste dei parser (brand relabel)', () => {
  it('ricava i parser dalla lista chiusa del modulo, ignora commenti e file inesistenti', () => {
    const source = `export const BRAND_RELABELLED_CRAWLER_KEYS = Object.freeze([
      // #7474 — commento con 'finta-chiave'
      'ipersonal',
      "med-ipersonal",
      'senza-parser',
    ]);`;
    const tree = new Set(['scripts/lib/ipersonal-job-parser.mjs', 'scripts/lib/med-ipersonal-job-parser.mjs']);
    expect(brandRelabelParserRefs(source, tree)).toEqual(['scripts/lib/ipersonal-job-parser.mjs', 'scripts/lib/med-ipersonal-job-parser.mjs']);
    expect(brandRelabelParserRefs('niente', tree)).toEqual([]);
    expect(brandRelabelParserRefs(undefined as unknown as string, tree)).toEqual([]);
  });

  it('sul repository ogni gruppo porta i parser delle chiavi rietichettate (C4, gruppo 05)', () => {
    const tracked = trackedFiles();
    const source = fs.readFileSync(path.join(REPO, 'scripts/lib/crawler-brand-relabel.mjs'), 'utf8');
    const refs = brandRelabelParserRefs(source, new Set(tracked));
    expect(refs).toContain('scripts/lib/med-ipersonal-job-parser.mjs');
    for (const id of ['05', '24']) {
      const paths = new Set(groupClosure({ group: id, treeList: tracked, root: REPO }).paths);
      for (const ref of refs) expect(paths.has(ref), `gruppo ${id}: ${ref}`).toBe(true);
    }
  });
});

describe('script npm: i membri partono con `npm run`', () => {
  const tree = new Set(['scripts/update-coop-jobs.mjs', 'scripts/update-b-jobs.mjs', 'scripts/lib/helper.mjs', 'data/x.json']);
  const pkg = JSON.stringify({ scripts: {
    'jobs:update:coop': 'node scripts/update-coop-jobs.mjs',
    'jobs:update:b': 'npm run jobs:update:b:inner && echo ok',
    'jobs:update:b:inner': 'node --max-old-space-size=4096 scripts/update-b-jobs.mjs --x scripts/lib/helper.mjs',
    'loop': 'npm run loop',
    'dati': 'node scripts/missing.mjs data/x.json',
  } });

  it('risolve il comando in package.json, anche annidato, e ignora script inesistenti, cicli e dati', () => {
    const wf = [
      'run: npm run jobs:update:coop',
      '  npm run -s jobs:update:b',
      '  npm run nome-che-non-esiste',
      '  npm run loop',
      '  npm run dati',
    ].join('\n');
    expect(npmScriptRefs(wf, pkg, tree)).toEqual(['scripts/lib/helper.mjs', 'scripts/update-b-jobs.mjs', 'scripts/update-coop-jobs.mjs']);
    expect(npmScriptRefs('niente', pkg, tree)).toEqual([]);
    expect(npmScriptRefs('npm run jobs:update:coop', '{ non json', tree)).toEqual([]);
  });

  it('sul repository, per tutti e 25 i gruppi, ogni script chiamato con `npm run` e\' nella chiusura', () => {
    const tracked = trackedFiles();
    const trackedSet = new Set(tracked);
    const packageJson = fs.readFileSync(path.join(REPO, 'package.json'), 'utf8');
    let checked = 0;
    for (let n = 1; n <= 25; n += 1) {
      const id = String(n).padStart(2, '0');
      const workflow = fs.readFileSync(path.join(REPO, `.github/workflows/crawler-group-${id}.yml`), 'utf8');
      const refs = npmScriptRefs(workflow, packageJson, trackedSet);
      const paths = new Set(groupClosure({ group: id, treeList: tracked, root: REPO }).paths);
      for (const ref of refs) expect(paths.has(ref), `gruppo ${id}: ${ref}`).toBe(true);
      checked += refs.length;
    }
    expect(checked).toBeGreaterThan(100);
    // il caso di C3: coop (gruppo 01) parte con `npm run jobs:update:coop`
    expect(groupClosure({ group: '01', treeList: tracked, root: REPO }).paths).toContain('scripts/update-coop-jobs.mjs');
  });
});

describe('script di shell: prova sul disco del checkout', () => {
  it('un fratello mancante e un .sh di scripts/ mancante sono lacune; con tutto presente non ce ne sono', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-gaps-'));
    const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
    const tree = ['scripts/lib/deliver.sh', 'scripts/lib/clear.sh', 'scripts/lib/helper.mjs', 'scripts/lib/non-chiamato.sh'];
    write('scripts/lib/deliver.sh', 'bash "$(dirname "$0")/clear.sh"\nnode "$(dirname "$0")/helper.mjs"\nnode scripts/lib/helper.mjs\n');
    write('scripts/lib/non-chiamato.sh', 'echo ok\n');
    // clear.sh e helper.mjs non sono sul disco
    const missing = shellMissingRefs({ root: dir, treeList: tree, scanFiles: ['scripts/lib/deliver.sh'] });
    expect([...new Set(missing.map((m: { path: string }) => m.path))].sort()).toEqual(['scripts/lib/clear.sh', 'scripts/lib/helper.mjs']);
    write('scripts/lib/clear.sh', 'echo\n');
    write('scripts/lib/helper.mjs', '//\n');
    expect(shellMissingRefs({ root: dir, treeList: tree, scanFiles: ['scripts/lib/deliver.sh'] })).toEqual([]);
    fs.rmSync(path.join(dir, 'scripts/lib/non-chiamato.sh'));
    expect(shellMissingRefs({ root: dir, treeList: tree }).map((m: { path: string }) => m.path)).toEqual(['scripts/lib/non-chiamato.sh']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('chiusura di import del runner: sul repository', () => {
  const tracked = trackedFiles();
  const trackedSet = new Set(tracked);

  it('ogni dato condiviso e ogni radice fissa esistono nell\'albero', () => {
    for (const entry of [...FIXED_CODE_ROOTS, ...SHARED_DATA_PATHS]) expect(trackedSet.has(entry), entry).toBe(true);
    for (const dir of SHARED_DATA_DIRS) expect(tracked.some((file) => file.startsWith(dir)), dir).toBe(true);
    // il caricatore del crawler condiviso legge ogni adapter del registro, in silenzio se manca
    expect(SHARED_DATA_DIRS).toContain('data/jobs-crawler-adapters/');
  });

  it('materializza il gazetteer dei titoli nello sparse checkout del crawler', () => {
    const gazetteer = 'data/swiss-municipality-map.json';
    const result = groupClosure({ group: '01', treeList: [gazetteer], root: REPO });
    expect(result.paths).toContain(gazetteer);
    expect(result.sparse).toContain(`/${gazetteer}`);
  });

  it('il gruppo 24 prende il suo codice e i suoi dati, non l\'albero del progetto', () => {
    const result = groupClosure({ group: '24', treeList: tracked, root: REPO });
    const paths = new Set(result.paths);
    // codice del gruppo e del runner
    for (const required of ['scripts/ci/crawler-group-launcher.mjs', 'scripts/lib/git-commit-data.sh', '.github/workflows/crawler-group-24.yml', 'scripts/update-seco-jobroom-jobs.mjs', 'package.json']) {
      expect(paths.has(required), required).toBe(true);
    }
    expect(paths.has('infra/crawler-runner/vm/schedule.json')).toBe(true);
    expect(paths.has('scripts/lib/crawler-wave-schedule.mjs')).toBe(true);
    // i membri di un altro gruppo non ci sono
    const other = groupClosure({ group: '01', treeList: tracked, root: REPO });
    const foreign = other.memberKeys.find((key: string) => !result.memberKeys.includes(key) && trackedSet.has(`scripts/update-${key}-jobs.mjs`));
    expect(foreign).toBeTruthy();
    expect(paths.has(`scripts/update-${foreign}-jobs.mjs`)).toBe(false);
    expect(paths.has(`data/jobs/by-crawler/${foreign}.json`)).toBe(false);
    // il piano a fasce legge tutti e 25 i workflow dei gruppi
    for (let n = 1; n <= 25; n += 1) expect(paths.has(`.github/workflows/crawler-group-${String(n).padStart(2, '0')}.yml`), String(n)).toBe(true);
    // dati: i membri, mai le cartelle intere delle slice, mai il corpus di slug noti
    expect(paths.has('data/jobs/by-crawler/seco-jobroom.json')).toBe(true);
    expect(result.paths.some((p: string) => p.startsWith('data/all-known-job-slugs/'))).toBe(false);
    expect(result.paths.some((p: string) => p.startsWith('data/jobs/by-crawler/') && !result.memberKeys.some((k: string) => p === `data/jobs/by-crawler/${k}.json`))).toBe(false);
    expect(paths.has('data/slug-registry.json')).toBe(true);
    // slug-preservation-guard.mjs legge i due snapshot GSC con path.join: senza, disattiva la potatura in silenzio (C3)
    for (const gsc of ['data/gsc-job-urls.json', 'data/gsc-orphan-job-slugs.json']) expect(paths.has(gsc), gsc).toBe(true);
    // la shell non ha una traccia: tutti i .sh di scripts/ ci sono, e ogni file che uno script
    // raggiungibile chiama (`node "$dir/x.mjs"`, `node scripts/...`, `source`, `bash`) e' nella chiusura
    for (const shell of tracked.filter((file: string) => SHELL_DELIVERY_RE.test(file))) expect(paths.has(shell), shell).toBe(true);
    const calledFromShell: string[] = [];
    for (const shell of result.reachable.filter((file: string) => file.endsWith('.sh'))) {
      for (const ref of shellRefs(shell, fs.readFileSync(path.join(REPO, shell), 'utf8'), trackedSet)) {
        calledFromShell.push(ref);
        expect(paths.has(ref), `${shell} -> ${ref}`).toBe(true);
      }
    }
    expect(calledFromShell.some((ref) => ref.endsWith('.mjs'))).toBe(true);
    // la consegna (git-commit-data.sh) chiama script fratelli per nome: C1 del 2026-12-14 e' uscito 127 senza questo
    for (const sibling of ['scripts/lib/clear-checkout-git-credentials.sh', 'scripts/lib/configure-main-push-auth.sh', 'scripts/lib/git-push-rejection.sh']) expect(paths.has(sibling), sibling).toBe(true);
    // il crawler condiviso legge ogni adapter del registro (S2: 166 mancanti, saltati in silenzio)
    const adapters = tracked.filter((file: string) => file.startsWith('data/jobs-crawler-adapters/'));
    expect(adapters.length).toBeGreaterThan(100);
    for (const adapter of adapters) expect(paths.has(adapter), adapter).toBe(true);
    expect(result.sparse.every((line: string) => line.startsWith('/') && !/(^|[^\\])\*/u.test(line))).toBe(true);
    // ordine di grandezza: centinaia di file di codice, non migliaia
    expect(result.stats.codeFiles).toBeLessThan(1500);
    expect(result.stats.codeFiles).toBeGreaterThan(100);
  });

  it('un gruppo con un solo membro ha meno dati di uno con trentadue', () => {
    const small = groupClosure({ group: '25', treeList: tracked, root: REPO });
    const large = groupClosure({ group: '24', treeList: tracked, root: REPO });
    expect(small.stats.dataFiles).toBeLessThan(large.stats.dataFiles);
  });

  it('lo strumento gira con soli moduli builtin (parte prima del resto del codice)', () => {
    const source = fs.readFileSync(path.join(REPO, 'scripts/ci/crawler-runner-closure.mjs'), 'utf8');
    const imports = parseSpecifiers(stripComments(source));
    for (const specifier of imports) expect(specifier.startsWith('node:'), specifier).toBe(true);
  });
});

describe('traccia degli accessi falliti e lacune', () => {
  const trace = path.join(REPO, 'infra/crawler-runner/fs-trace.mjs');
  const gapsModule = path.join(REPO, 'infra/crawler-runner/runner-gaps.mjs');

  it('fs-trace registra existsSync falso, ENOENT sincrono, promise e callback sotto le cartelle osservate', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-trace-'));
    const root = fs.realpathSync(base);
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.writeFileSync(path.join(root, 'data/presente.json'), '{}');
    fs.writeFileSync(path.join(root, 'probe.mjs'), [
      "import fs from 'node:fs'; import { existsSync } from 'node:fs'; import { readFile } from 'node:fs/promises';",
      "existsSync('data/manca-1.json'); fs.existsSync('data/presente.json');",
      "try { fs.readFileSync('data/manca-2.json'); } catch {}",
      "fs.statSync('data/manca-3.json', { throwIfNoEntry: false });",
      "await readFile('data/manca-4.json').catch(() => {});",
      "fs.readdirSync('data'); existsSync('elsewhere/ignorato.json');",
      "await new Promise((resolve) => fs.readFile('data/manca-5.json', () => resolve(null)));",
    ].join('\n'));
    const traceDir = path.join(root, '..', `${path.basename(root)}-trace`);
    execFileSync('node', [`--import=${trace}`, 'probe.mjs'], { cwd: root, env: { ...process.env, FS_TRACE_ROOT: root, FS_TRACE_DIR: traceDir } });
    const lines = fs.readdirSync(traceDir).flatMap((name) => fs.readFileSync(path.join(traceDir, name), 'utf8').split('\n').filter(Boolean));
    for (const n of [1, 2, 3, 4, 5]) expect(lines).toContain(`data/manca-${n}.json\tmiss`);
    expect(lines).toContain('data\treaddir');
    expect(lines.join('\n')).not.toContain('presente');
    expect(lines.join('\n')).not.toContain('ignorato');
  });

  it('senza variabili la traccia non scrive niente e non cambia i risultati', () => {
    const out = execFileSync('node', [`--import=${trace}`, '-e', "console.log(require('node:fs').existsSync('/non/esiste'))"], { encoding: 'utf8', env: { ...process.env, FS_TRACE_ROOT: '', FS_TRACE_DIR: '' } });
    expect(out.trim()).toBe('false');
  });

  it('una lacuna e\' un path che esiste nello SHA ma non nel checkout; l\'assenza legittima e il creato dopo no', async () => {
    const { analyze } = await import(gapsModule);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gaps-'));
    fs.mkdirSync(path.join(root, 'data/dir'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/dir/uno.json'), '{}');
    fs.writeFileSync(path.join(root, 'data/creato-dopo.json'), '{}');
    const result = analyze({
      root,
      treeLines: ['data/lacuna.json', 'data/dir/uno.json', 'data/dir/due.json', 'data/creato-dopo.json', 'data/cartella-assente/x.json'],
      traceLines: [
        'data/lacuna.json\tmiss', 'data/mai-esistito.json\tmiss', 'data/creato-dopo.json\tmiss',
        'data/cartella-assente\tmiss', 'data/dir\treaddir',
      ],
      logText: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/site/scripts/x.mjs'",
    });
    expect(result.gaps).toEqual([{ path: 'data/cartella-assente', kind: 'dir' }, { path: 'data/lacuna.json', kind: 'file' }]);
    expect(result.partialListings).toEqual([{ dir: 'data/dir', inRepo: 2, missing: 1, sample: ['due.json'] }]);
    expect(result.moduleErrors.length).toBe(1);
  });
});
