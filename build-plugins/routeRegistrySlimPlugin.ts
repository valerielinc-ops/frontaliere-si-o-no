/**
 * Slims six registries inside the browser bundle. services/router.ts only asks
 * whether a slug belongs to them, but their full records travelled in router.js
 * on every page. The SSG plugins import the same JSON in Node, outside Rollup's
 * graph, and keep seeing every field; dev and tests do too.
 *
 * tests/build-plugins/routeRegistrySlimPlugin.test.ts fails if browser code
 * starts reading anything else from these registries.
 */
import path from 'path';
import type { Plugin } from 'vite';

/** Registry → its record lists, of which the router needs the slugs only. */
export const ROUTE_ONLY_REGISTRIES: Record<string, readonly string[]> = {
  'data/fiscal-municipalities.json': ['aboveFloor', 'belowFloor'],
  'data/french-border-municipalities.json': ['aboveFloor', 'belowFloor'],
  'data/german-border-municipalities.json': ['aboveFloor', 'belowFloor'],
  'data/austrian-border-municipalities.json': ['aboveFloor', 'belowFloor'],
  'data/liechtenstein-municipalities.json': ['aboveFloor', 'belowFloor'],
  'data/health-facilities-jobs.json': ['facilities'],
};

export function slimRouteRegistry(json: string, lists: readonly string[], file: string): string {
  const data = JSON.parse(json);
  for (const key of lists) {
    const records = data[key];
    // A renamed list or a record without slug would turn served pages into 404s: stop the build.
    if (!Array.isArray(records) || records.some((record) => typeof record?.slug !== 'string' || !record.slug)) {
      throw new Error(`route-registry-slim: ${file} needs the list "${key}" with a slug on every record`);
    }
    data[key] = records.map(({ slug }) => ({ slug }));
  }
  return JSON.stringify(data);
}

export function routeRegistrySlimPlugin(rootDir: string): Plugin {
  return {
    name: 'route-registry-slim',
    apply: 'build',
    // Before vite:json, which turns the text into a module.
    enforce: 'pre',
    transform(code, id) {
      // An id with a query (`?raw`, `?url`) is not JSON text any more: it does not match.
      const file = path.relative(rootDir, id).split(path.sep).join('/');
      const lists = Object.hasOwn(ROUTE_ONLY_REGISTRIES, file) ? ROUTE_ONLY_REGISTRIES[file] : undefined;
      return lists ? { code: slimRouteRegistry(code, lists, file), map: null } : null;
    },
  };
}
