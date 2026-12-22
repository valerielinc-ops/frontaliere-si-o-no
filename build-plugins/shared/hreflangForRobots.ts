/**
 * hreflang links of a generated page, given its robots meta tag.
 *
 * A `noindex` page carries none: before publication
 * `scripts/ci/hreflang-index-manifest.mjs` removes every alternate from such a
 * page (`page-noindex`), so writing them only makes that pass rewrite the file.
 * On the 21/12 deploy that was 1.46 M rewrites in the IT leg alone.
 */
export function hreflangForRobots(robotsTag: string, hreflangLinks: string): string {
  return robotsTag.includes('noindex') ? '' : hreflangLinks;
}
