// THROWAWAY BENCH. Keeps the pages of a leg, and says how two legs differ.
//   pages.mjs list <build manifest> <hashes>              NUL-separated files to keep
//   pages.mjs diff <build manifest A> <hashes A> <hashes B> <pages A.tzst> <pages B.tzst> <out dir>
//                  [<retained list of B>]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const [mode, build, ...rest] = process.argv.slice(2);
const SAMPLED = new Set(['expired-soft-landing', 'related-search-cluster', 'cf-hot-404-bridge']);
const PER_CLASS = 60;
const kinds = new Map(); let kind = null;
for await (const line of readline.createInterface({ input: fs.createReadStream(build) })) {
  const row = JSON.parse(line);
  if (row.type === 'kind') kind = row.kind;
  else if (row.path) kinds.set(row.path.replace(/^\/|\/$/g, ''), kind);
}
const classOf = (file) => kinds.get(file.replace(/\/?index\.html$|\.html$/, ''))
  ?? `senza riga: ${file.replace(/\/page-\d+\//, '/page-N/').split('/').slice(0, 3).join('/')}`;
async function hashes(file) {
  const out = new Map();
  for await (const line of readline.createInterface({ input: fs.createReadStream(file) })) if (line) out.set(line.slice(66), line.slice(0, 64));
  return out;
}
if (mode === 'list') {
  const sampled = new Map([...SAMPLED].map((name) => [name, []]));
  const out = fs.createWriteStream('/dev/stdout');
  for (const file of (await hashes(rest[0])).keys()) {
    if (!/\.(html|xml|txt|json)$/.test(file) || file.startsWith('data/')) continue;
    const name = classOf(file);
    if (sampled.has(name)) sampled.get(name).push([createHash('sha1').update(file).digest('hex'), file]);
    else if (!out.write(`${file}\0`)) await new Promise((done) => out.once('drain', done));
  }
  for (const files of sampled.values()) for (const [, file] of files.sort().slice(0, 2000)) out.write(`${file}\0`);
  out.end();
} else {
  const [fileA, fileB, pagesA, pagesB, out, list] = rest;
  const a = await hashes(fileA); const b = await hashes(fileB);
  // It says whether the build is a short one: never the same.
  for (const side of [a, b]) for (const file of side.keys()) if (/^assets\/expired-archive-evidence-/.test(file)) side.delete(file);
  const kept = new Set(list ? fs.readFileSync(list, 'utf8').split('\n').filter((row) => row.startsWith('R\t')).map((row) => row.slice(2)) : []);
  const classes = new Map();
  const add = (file, what) => {
    const name = classOf(file);
    if (!classes.has(name)) classes.set(name, { different: [], onlyA: [], onlyB: [] });
    classes.get(name)[what].push(file);
  };
  for (const [file, hash] of a) { if (b.has(file)) { if (b.get(file) !== hash) add(file, 'different'); } else if (!kept.has(file)) add(file, 'onlyA'); }
  for (const file of b.keys()) if (!a.has(file)) add(file, 'onlyB');
  const total = { different: 0, onlyA: 0, onlyB: 0 };
  const wanted = [];
  for (const [name, files] of [...classes].sort()) {
    for (const what of Object.keys(total)) total[what] += files[what].length;
    console.log(`  ${name}: different=${files.different.length} onlyA=${files.onlyA.length} onlyB=${files.onlyB.length} e.g. ${Object.values(files).flat().slice(0, 3).join(' ')}`);
    wanted.push(...files.different.slice(0, PER_CLASS));
  }
  const count = Object.values(total).reduce((x, y) => x + y, 0);
  console.log(`[pages] ${count === 0 ? 'EQUAL' : 'DIFFERENT'} files=${a.size} kept=${kept.size} ${Object.entries(total).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'classes.json'), JSON.stringify(Object.fromEntries(classes)));
  if (wanted.length > 0) {
    fs.writeFileSync(path.join(out, 'wanted.txt'), wanted.join('\n'));
    for (const [side, archive] of [['a', pagesA], ['b', pagesB]]) {
      fs.mkdirSync(path.join(out, side), { recursive: true });
      // Sampled classes may lack a page: tar says so and extracts the others.
      spawnSync('bash', ['-c', `zstd -dc --long=27 "$1" | tar -x -C "$2" -T "$3"`, '-', archive, path.join(out, side), path.join(out, 'wanted.txt')], { stdio: ['ignore', 'inherit', 'ignore'] });
    }
    const shown = new Map(); let bodies = 0;
    for (const file of wanted) {
      const sides = ['a', 'b'].map((side) => path.join(out, side, file));
      if (!sides.every((side) => fs.existsSync(side))) continue;
      bodies++;
      const name = classOf(file); shown.set(name, (shown.get(name) ?? 0) + 1);
      if (shown.get(name) > 2) continue;
      const split = sides.map((side) => { fs.writeFileSync(`${side}.split`, fs.readFileSync(side, 'utf8').replace(/>/g, '>\n').replace(/","/g, '",\n"')); return `${side}.split`; });
      const text = spawnSync('diff', ['-U0', ...split], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').slice(2);
      console.log(`--- ${name} ${file} (${text.filter((row) => /^[-+]/.test(row)).length} rows)`);
      for (const row of text.slice(0, 12)) console.log(`    ${row.slice(0, 260)}`);
      split.forEach((side) => fs.rmSync(side));
    }
    console.log(`[pages] saved ${bodies} of ${wanted.length} pages on both sides`);
  }
  process.exitCode = count === 0 ? 0 : 1;
}
