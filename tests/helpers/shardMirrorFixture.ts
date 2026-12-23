/**
 * The R2 mirror as a fake network sees it, for router tests that need an
 * editorial page: the two national editorial sections have no other source.
 */
const RELEASE = '20261129T1200-fixture';
const MANIFEST_SHA256 = 'a'.repeat(64);

/** The answer to a pointer or marker request (every unit is live), else null. */
export function mirrorControlResponse(url: URL): Response | null {
  const pointer = url.pathname.match(/^\/edge\/shard-mirror\/_pointers\/(.+)\.json$/);
  if (pointer) {
    return Response.json({
      version: 1,
      unit: pointer[1],
      status: 'live',
      release: RELEASE,
      base: `edge/shard-mirror/_releases/${pointer[1]}/${RELEASE}/`,
      objects: 1,
      bytes: 1,
      manifestSha256: MANIFEST_SHA256,
      activatedAt: '2026-11-29T12:00:00+00:00',
      previous: null,
    });
  }
  const marker = url.pathname.match(/^\/edge\/shard-mirror\/_releases\/([^/]+)\/[^/]+\/_COMPLETE\.json$/);
  if (marker) return Response.json({ unit: marker[1], release: RELEASE, manifestSha256: MANIFEST_SHA256 });
  return null;
}

/** The public path a mirror object stands for (`x/index.html` is `x/`), else null. */
export function mirroredPublicPath(url: URL): string | null {
  const object = url.pathname.match(/^\/edge\/shard-mirror\/_releases\/[^/]+\/[^/]+\/tree(\/.*)$/);
  return object ? object[1].replace(/index\.html$/, '') : null;
}
