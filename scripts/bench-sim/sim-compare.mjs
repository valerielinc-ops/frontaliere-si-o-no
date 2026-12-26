// THROWAWAY BENCH. Two publications of the same data, page by page.
//   node sim-compare.mjs <trees A> <trees B> [retained list of B]
import fs from 'node:fs';
import path from 'node:path';
const [a, b, list] = process.argv.slice(2);
const kept = new Set(list ? fs.readFileSync(list, 'utf8').split('\n').filter((row) => row.startsWith('R\t')).map((row) => row.slice(2)) : []);
const load = (dir, name) => new Map(fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map((row) => [row.slice(41), row.slice(0, 40)]) : []);
const names = [...new Set([a, b].flatMap((dir) => fs.readdirSync(dir)).filter((name) => name.endsWith('.tree')))].sort();
const sum = { files: 0, onlyA: 0, onlyB: 0, differentKept: 0, different: 0 };
const show = [];
for (const name of names) {
  const left = load(a, name); const right = load(b, name);
  sum.files += left.size;
  for (const [file, oid] of left) {
    if (!right.has(file)) { sum.onlyA++; show.push(`onlyA ${file}`); }
    else if (right.get(file) !== oid) { if (kept.has(file)) sum.differentKept++; else { sum.different++; show.push(`different ${file}`); } }
  }
  for (const file of right.keys()) if (!left.has(file)) { sum.onlyB++; show.push(`onlyB ${file}`); }
}
const ok = names.length > 0 && sum.onlyA + sum.onlyB + sum.different === 0;
console.log(`[sim-compare] ${ok ? 'EQUAL' : 'DIFFERENT'} shards=${names.length} ${Object.entries(sum).map(([key, value]) => `${key}=${value}`).join(' ')}`);
for (const row of show.slice(0, 40)) console.log(`  ${row}`);
if (!ok) process.exitCode = 1;
