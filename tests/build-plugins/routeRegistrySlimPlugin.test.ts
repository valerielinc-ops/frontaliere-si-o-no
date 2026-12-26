/** router.js carries slugs only for six registries: no page may turn 404 and no browser code may miss a field. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { ROUTE_ONLY_REGISTRIES, routeRegistrySlimPlugin, slimRouteRegistry } from '@/build-plugins/routeRegistrySlimPlugin';

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const REGISTRIES = Object.entries(ROUTE_ONLY_REGISTRIES);

describe.each(REGISTRIES)('%s in the bundle', (file, lists) => {
  const full = JSON.parse(read(file));
  const slim = JSON.parse(slimRouteRegistry(read(file), lists, file));

  it('keeps every slug in order and every other top-level key', () => {
    expect(Object.keys(slim)).toEqual(Object.keys(full));
    for (const key of Object.keys(full)) {
      if (lists.includes(key)) {
        expect(full[key].length).toBeGreaterThan(0);
        expect(slim[key]).toEqual(full[key].map((record: { slug: string }) => ({ slug: record.slug })));
      } else {
        expect(slim[key]).toEqual(full[key]);
      }
    }
  });
});

describe('route-registry-slim plugin', () => {
  const transform = (code: string, id: string) =>
    (routeRegistrySlimPlugin(ROOT).transform as (code: string, id: string) => { code: string } | null)(code, id);

  it('rewrites the registries and leaves every other module alone', () => {
    const [file, lists] = REGISTRIES[0];
    expect(transform(read(file), path.join(ROOT, file))?.code).toBe(slimRouteRegistry(read(file), lists, file));
    expect(transform('{"aboveFloor":[]}', path.join(ROOT, 'data/other.json'))).toBeNull();
    expect(transform('export default "raw text"', `${path.join(ROOT, file)}?raw`)).toBeNull();
  });

  it.each([
    ['a renamed list', '{"facility":[]}'],
    ['a record without slug', '{"facilities":[{"name":"x"}]}'],
  ])('stops the build on %s', (_case, json) => {
    expect(() => transform(json, path.join(ROOT, 'data/health-facilities-jobs.json'))).toThrow(/health-facilities-jobs\.json/);
  });
});

/** Value imports of one module, static and dynamic; type-only ones never reach the bundle. */
function valueImports(file: string): Array<{ specifier: string; names: string[] }> {
  const found: Array<{ specifier: string; names: string[] }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      // `*` stands for everything: a default or namespace import can read any field.
      const names = !clause ? [] : [
        ...(clause.name ? ['*'] : []),
        ...(!bindings ? [] : ts.isNamespaceImport(bindings) ? ['*']
          : bindings.elements.filter((element) => !element.isTypeOnly).map((element) => (element.propertyName ?? element.name).text)),
      ];
      if (!clause?.isTypeOnly && (!clause || names.length)) found.push({ specifier: node.moduleSpecifier.text, names });
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ specifier: node.moduleSpecifier.text, names: ['*'] });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      found.push({ specifier: node.arguments[0].text, names: ['*'] });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false));
  return found;
}

/** Modules the browser bundle reaches from index.tsx, each with what it imports. */
function browserGraph(): Map<string, Array<{ target: string; names: string[] }>> {
  const resolve = (from: string, specifier: string): string | null => {
    const base = specifier.startsWith('@/')
      ? path.join(ROOT, specifier.slice(2))
      : specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier) : null;
    if (!base) return null;
    return ['', '.ts', '.tsx', '.mjs', '.js', '.json', '/index.ts', '/index.tsx']
      .map((suffix) => base + suffix)
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
  };
  const graph = new Map<string, Array<{ target: string; names: string[] }>>();
  const relative = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
  const queue = [path.join(ROOT, 'index.tsx')];
  while (queue.length) {
    const file = queue.pop()!;
    if (graph.has(relative(file))) continue;
    const imports: Array<{ target: string; names: string[] }> = [];
    graph.set(relative(file), imports);
    if (!/\.(tsx?|mjs|js)$/.test(file)) continue;
    for (const { specifier, names } of valueImports(file)) {
      const target = resolve(file, specifier);
      if (!target) continue;
      imports.push({ target: relative(target), names });
      queue.push(target);
    }
  }
  return graph;
}

describe('browser code and the slimmed registries', () => {
  const graph = browserGraph();
  it('walks the whole app, not just the router', () => {
    for (const module of ['App.tsx', 'services/router.ts', 'components/community/JobBoard.tsx']) {
      expect(graph.has(module), module).toBe(true);
    }
  });
  const DATA_MODULES = [
    'fiscalMunicipality', 'frenchBorderMunicipality', 'germanBorderMunicipality',
    'austrianBorderMunicipality', 'liechtensteinBorderMunicipality',
  ].map((name) => `build-plugins/${name}Data.ts`).concat('build-plugins/healthFacilitiesData.ts');
  const importersOf = (targets: readonly string[]) => [...graph]
    .flatMap(([file, imports]) => imports.filter(({ target }) => targets.includes(target)).map((edge) => ({ file, ...edge })));

  it('reaches the registries only through the router', () => {
    for (const module of DATA_MODULES) expect(graph.has(module), module).toBe(true);
    for (const file of Object.keys(ROUTE_ONLY_REGISTRIES)) expect(graph.has(file), file).toBe(true);

    expect([...new Set(importersOf(DATA_MODULES).map((edge) => edge.file))]).toEqual(['services/router.ts']);
    // liechtensteinCorridorContent reads the top-level context only, which is kept whole.
    expect(importersOf(Object.keys(ROUTE_ONLY_REGISTRIES)).map((edge) => edge.file)
      .filter((file) => !DATA_MODULES.includes(file))).toEqual(['data/liechtensteinCorridorContent.ts']);
    expect(read('data/liechtensteinCorridorContent.ts')).not.toMatch(/\b(aboveFloor|belowFloor)\b/);
  });

  it('asks the router’s imports for paths only', () => {
    const names = importersOf(DATA_MODULES).flatMap((edge) => edge.names);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name).toMatch(/^(is|parse)\w*Path$/);
  });
});
