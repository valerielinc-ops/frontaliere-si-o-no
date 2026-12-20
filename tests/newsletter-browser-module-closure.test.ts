import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSIONS = ['.mjs', '.js', '.ts', '.tsx', '.json'];

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, ...EXTENSIONS.map((extension) => `${base}${extension}`)];
  for (const extension of EXTENSIONS) candidates.push(path.join(base, `index${extension}`));
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

function importSpecifiers(source: string): string[] {
  const specifiers = new Set<string>();
  for (const match of source.matchAll(/\b(?:from|import)\s*(['"])([^'"]+)\1/g)) {
    specifiers.add(match[2]);
  }
  for (const match of source.matchAll(/\bimport\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    specifiers.add(match[2]);
  }
  return [...specifiers];
}

function browserImportClosure(entry: string) {
  const visited = new Set<string>();
  const queue = [entry];
  const nodeBuiltins: string[] = [];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, 'utf8');
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith('node:')) {
        nodeBuiltins.push(`${path.relative(REPO_ROOT, file)} -> ${specifier}`);
      } else if (specifier.startsWith('.')) {
        const resolved = resolveLocalModule(file, specifier);
        if (resolved) queue.push(resolved);
      }
    }
  }

  return { visited, nodeBuiltins };
}

describe('newsletter browser import closure', () => {
  it('keeps all transitive newsletter matcher imports free of Node builtins', () => {
    const entry = path.join(REPO_ROOT, 'services/newsletter-content-core.mjs');
    const closure = browserImportClosure(entry);

    expect(closure.visited.has(path.join(REPO_ROOT, 'scripts/lib/active-job-liveness.mjs'))).toBe(true);
    expect(closure.visited.has(path.join(REPO_ROOT, 'scripts/lib/crawler-job-activity-core.mjs'))).toBe(true);
    expect(closure.nodeBuiltins).toEqual([]);
  });
});
