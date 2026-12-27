// @vitest-environment node
/**
 * What every job page downloads with JobBoard: the files its static value imports reach.
 * Each module below shipped with every list and ad while only one rare view used it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const ENTRY = 'components/community/JobBoard.tsx';

const FORBIDDEN: Record<string, string> = {
  'pdf-lib': '500 KB, needed only to build the postal packet on the review page',
  'services/assistedApplicationReviewService.ts': 'carries pdf-lib; the token reader has its own module',
  'services/employerBrands.ts': '190 KB of copy for seven company pages; useEmployerBrand loads it',
  'services/jobs/jobDetailRuntime.ts': 'only an open ad needs it; useJobDetailRuntime loads it',
  'build-plugins/shared/jobPostingSchema.ts': 'the JobPosting builder of an open ad, with its address tables',
  'build-plugins/shared/jobPostingFaq.ts': 'the FAQ of an open ad',
  'build-plugins/shared/postalCodes.ts': 'normalizes 4,000 localities as soon as it is imported',
  'data/borderCrossings.ts': 'the crossings listed beside an open ad',
};

function resolveFile(specifier: string, from: string): string | null {
  const base = specifier.startsWith('@/') ? resolve(ROOT, specifier.slice(2)) : resolve(dirname(from), specifier);
  return ['', '.ts', '.tsx', '.js', '.mjs', '.jsx', '/index.ts', '/index.tsx']
    .map((suffix) => base + suffix)
    .find((file) => existsSync(file) && statSync(file).isFile()) ?? null;
}

/** esbuild drops type-only imports; `import(...)` is a separate chunk and is not followed. */
function staticImports(file: string): string[] {
  const loader = file.endsWith('.tsx') || file.endsWith('.jsx') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js';
  const { code } = transformSync(readFileSync(file, 'utf8'), { loader, format: 'esm' });
  return [...code.matchAll(/^(?:import|export)\b(?:[^;"'()]*?\bfrom)?\s*["']([^"']+)["']/gm)].map((match) => match[1]);
}

function walk(entry: string): { reached: Map<string, string>; files: number; unresolved: string[] } {
  const reached = new Map<string, string>([[entry, '']]);
  const unresolved: string[] = [];
  const queue = [entry];
  let files = 0;
  while (queue.length) {
    const current = queue.shift()!;
    files += 1;
    // Some sources are symlinks into packages/: their relative imports start from the real file.
    const source = realpathSync(resolve(ROOT, current));
    for (const specifier of staticImports(source)) {
      // JSON may be missing from a sparse checkout, and styles carry no code.
      if (/\.(json|css)(\?.*)?$/.test(specifier)) continue;
      const local = specifier.startsWith('.') || specifier.startsWith('@/');
      const file = local ? resolveFile(specifier, source) : null;
      if (local && !file) { unresolved.push(`${current} -> ${specifier}`); continue; }
      const next = file ? relative(ROOT, file) : specifier;
      if (reached.has(next)) continue;
      reached.set(next, current);
      if (file) queue.push(next);
    }
  }
  return { reached, files, unresolved };
}

const graph = walk(ENTRY);

function chain(target: string): string {
  const steps = [target];
  for (let step = graph.reached.get(target); step; step = graph.reached.get(step)) steps.unshift(step);
  return steps.join(' -> ');
}

describe('static import graph of JobBoard', () => {
  it('is walked for real', () => {
    expect(graph.unresolved).toEqual([]);
    expect(graph.files).toBeGreaterThan(300);
    expect(graph.reached.has('services/assistedApplicationReviewToken.ts')).toBe(true);
    expect(graph.reached.has('hooks/useEmployerBrand.ts')).toBe(true);
    expect(graph.reached.has('hooks/useJobDetailRuntime.ts')).toBe(true);
  });

  it.each(Object.entries(FORBIDDEN))('does not reach %s', (target, why) => {
    expect(graph.reached.has(target) ? `${chain(target)} (${why})` : null).toBeNull();
  });
});
