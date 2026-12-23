/**
 * Fills the link block of every canton job hub (25 sections × 4 locales) with
 * the pages people actually search for, plus one link to the search index.
 *
 * staticPagesPlugin (Ticino) and jobsSeoPagesPlugin (other cantons, Switzerland)
 * leave {@link HUB_DEMAND_LINKS_SLOT} after the job list. closeBundle hooks run
 * in parallel, so this waits for the producers that finish last, then checks
 * each target on the HTML in `dist/` (shared/hubDemandLinks.ts): a page not
 * written yet is a missing link, never a broken one.
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { getSearchSlugPrefix } from '../services/relatedSearchClusters';
import {
  jobsSeoPagesFlushed,
  relatedSearchClustersFlushed,
  sectorPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  staticPagesFlushed,
} from './shared/buildSignals';
import type { CantonLocale } from './shared/cantonSection';
import {
  HUB_CANTONS,
  HUB_DEMAND_LINKS_LIMIT,
  HUB_DEMAND_LINKS_SLOT,
  hubDemandKey,
  hubLinkLabel,
  hubPath,
  readHubDemand,
  renderHubDemandLinks,
  type HubDemandPage,
} from './shared/hubDemandLinks';
import { shouldEmitLocale } from './shared/localeEmitFilter';

/** Single ads rank among the candidates; past this many the hub has no more pages worth reading. */
const MAX_TARGETS_READ = 400;

const pageFile = (distDir: string, path: string): string => np.join(distDir, path.slice(1), 'index.html');

function readPage(distDir: string, path: string): string | null {
  try {
    return fs.readFileSync(pageFile(distDir, path), 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** `hubLinkLabel` of the page on disk, read once: a saved search is a candidate of two hubs. */
export function pageLabels(distDir: string): (path: string) => string | null {
  const labels = new Map<string, string | null>();
  return (path) => {
    let label = labels.get(path);
    if (label === undefined) {
      const html = readPage(distDir, path);
      label = html === null ? null : hubLinkLabel(html, path);
      labels.set(path, label);
    }
    return label;
  };
}

/** Best-ranked pages of one hub that this build emitted as linkable listings. */
export function selectHubLinks(
  labelOf: (path: string) => string | null,
  candidates: readonly HubDemandPage[],
  limit = HUB_DEMAND_LINKS_LIMIT,
): { path: string; label: string }[] {
  const links: { path: string; label: string }[] = [];
  const labels = new Set<string>();
  for (const { path } of candidates.slice(0, MAX_TARGETS_READ)) {
    if (links.length >= limit) break;
    const label = labelOf(path);
    // Two pages with the same heading are one choice for the reader.
    if (!label || labels.has(label.toLowerCase())) continue;
    labels.add(label.toLowerCase());
    links.push({ path, label });
  }
  return links;
}

export function hubDemandLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'hub-demand-links',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      await Promise.all([
        staticPagesFlushed,
        sectorPagesFlushed,
        ...(shouldAwaitJobsSeoPagesFlushed() ? [jobsSeoPagesFlushed] : []),
        relatedSearchClustersFlushed(),
      ]);
      const distDir = np.resolve(rootDir, 'dist');
      const demand = readHubDemand(rootDir);
      const labelOf = pageLabels(distDir);
      const summary: string[] = [];
      const withoutSlot: string[] = [];
      for (const locale of (['it', 'en', 'de', 'fr'] as CantonLocale[]).filter(shouldEmitLocale)) {
        const searchIndexPath = `${hubPath(locale, 'TI')}${getSearchSlugPrefix(locale)}/`;
        const hasSearchIndex = fs.existsSync(pageFile(distDir, searchIndexPath));
        let hubs = 0;
        let linked = 0;
        for (const canton of HUB_CANTONS) {
          const path = hubPath(locale, canton);
          const html = readPage(distDir, path);
          if (html === null) continue;
          if (!html.includes(HUB_DEMAND_LINKS_SLOT)) {
            withoutSlot.push(path);
            continue;
          }
          const links = selectHubLinks(labelOf, demand.byHub.get(hubDemandKey(locale, canton)) ?? []);
          const block = renderHubDemandLinks({ locale, links, searchIndexPath: hasSearchIndex ? searchIndexPath : undefined });
          fs.writeFileSync(pageFile(distDir, path), html.replace(HUB_DEMAND_LINKS_SLOT, () => block), 'utf-8');
          hubs++;
          linked += links.length;
        }
        summary.push(`${locale}: ${linked} links on ${hubs} hubs`);
      }
      console.log(`\x1b[36m[hub-demand-links]\x1b[0m ${summary.join(', ')}`
        + (demand.dormantReason ? ` (no ranking: ${demand.dormantReason})` : ''));
      if (withoutSlot.length > 0) {
        console.warn(`\x1b[33m[hub-demand-links]\x1b[0m ${withoutSlot.length} hub(s) without the slot: ${withoutSlot.slice(0, 5).join(', ')}`);
      }
    },
  };
}
