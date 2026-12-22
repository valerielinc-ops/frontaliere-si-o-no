/**
 * Paths of expired jobs this build left out of dist because the Worker serves
 * them from the edge dataset. The Worker asks the dataset only after the origin
 * answered 404, so any later page written on one of these paths, even a thin
 * bridge, would hide the archived job behind it.
 */
const servedPaths = new Set<string>();

const canonical = (urlPath: string): string => `/${urlPath.replace(/^\/+|\/+$/g, '')}/`;

export function resetEdgeServedPaths(paths: Iterable<string> = []): void {
  servedPaths.clear();
  for (const urlPath of paths) servedPaths.add(canonical(urlPath));
}

export function isEdgeServedPath(urlPath: string): boolean {
  return servedPaths.size > 0 && servedPaths.has(canonical(urlPath));
}
