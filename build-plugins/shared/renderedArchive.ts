/**
 * What a build that rendered every page of the closed jobs tells the shard
 * publisher: `archive` in the footer of its manifest. Only then a page kept by
 * an earlier publication and missing now was dropped on purpose
 * (scripts/ci/shard-retained.mjs). The pages are counted as the sweep writes
 * them, per shard: the publisher compares them with the manifest entries, so a
 * manifest that lost some cannot pass for a decision.
 */
export class RenderedArchive {
  private readonly pages = new Map<string, Record<string, number>>();

  add(locale: string, relPath: string): void {
    const scope = relPath.split('/').filter(Boolean).slice(0, locale === 'it' ? 1 : 2).join('/');
    let scopes = this.pages.get(locale);
    if (!scopes) this.pages.set(locale, scopes = {});
    scopes[scope] = (scopes[scope] ?? 0) + 1;
  }

  note(locale: string): { rendered: true; pages: Record<string, number> } {
    return { rendered: true, pages: this.pages.get(locale) ?? {} };
  }
}
