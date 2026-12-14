import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Vite bundles vite.config.ts with esbuild and its `inject-file-scope-variables`
// plugin prepends `const __vite_injected_original_dirname = ...;` to EVERY
// local module it loads. A module whose first line is a `#!` shebang therefore
// ends up with the shebang in the middle of line 1, which is a syntax error:
// deploy builds 49329158405..49367433429 (14-12-2026) all failed on
// scripts/lib/global-data-pipeline-lease.mjs once firestore-admin.mjs, which is
// reachable through eventsSeoPagesPlugin -> private-event-snapshots, imported it.
// The PR CI never runs the full Vite build, so the config import closure is
// checked statically here.

const ROOT = path.resolve(__dirname, '..');
const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:[^'"`;]*?\sfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.js', '/index.mjs'];

function resolveLocal(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function viteConfigClosure(entry: string): Map<string, string | null> {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT_RE)) {
      const resolved = resolveLocal(file, match[1] ?? match[2]);
      if (!resolved || resolved.includes(`${path.sep}node_modules${path.sep}`) || parent.has(resolved)) continue;
      parent.set(resolved, file);
      queue.push(resolved);
    }
  }
  return parent;
}

function chain(parent: Map<string, string | null>, file: string): string {
  const hops: string[] = [];
  for (let current: string | null | undefined = file; current; current = parent.get(current)) {
    hops.unshift(path.relative(ROOT, current));
  }
  return hops.join(' -> ');
}

describe('vite.config.ts import closure', () => {
  it('contains no module with a shebang, which the config bundler would turn into a syntax error', () => {
    const parent = viteConfigClosure(path.join(ROOT, 'vite.config.ts'));
    expect(parent.size).toBeGreaterThan(100);
    const offenders = [...parent.keys()]
      .filter((file) => fs.readFileSync(file, 'utf8').startsWith('#!'))
      .map((file) => chain(parent, file));
    expect(offenders).toEqual([]);
  });

  it('keeps the Cloud Run credential helper reachable without the executable lease script', () => {
    const parent = viteConfigClosure(path.join(ROOT, 'vite.config.ts'));
    const rel = new Set([...parent.keys()].map((file) => path.relative(ROOT, file)));
    expect(rel.has(path.join('scripts', 'lib', 'firestore-admin.mjs'))).toBe(true);
    expect(rel.has(path.join('scripts', 'lib', 'cloud-run-credentials.mjs'))).toBe(true);
    expect(rel.has(path.join('scripts', 'lib', 'global-data-pipeline-lease.mjs'))).toBe(false);
  });
});
