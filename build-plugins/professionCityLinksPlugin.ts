/**
 * Profession × city landings — internal-links injector.
 *
 * {@link professionCityLandings} emits `/lavoro-{city}-{role}/` (+ /en/jobs-,
 * /de/arbeit-, /fr/travail-); without real links into them the pages ship past
 * `audit:max-bfs-depth`'s MAX_DEPTH=4 (epic #4301/#4488). This plugin links
 * them from pages that already exist, after every producer has flushed:
 *
 *   1. each city hub `/cerca-lavoro-{canton}/{city}/` → up to 12 professions of
 *      that city, by openings;
 *   2. each full canton page of a profession (and each Ticino landing) → up to
 *      12 municipalities of the canton with that profession's page;
 *   3. the HTML sitemap page of each locale (in the main navigation) → the hubs
 *      of the municipalities that have a page, plus a direct link to every pair
 *      its hub does not link.
 *
 * Idempotent through one marker per block, see `shared/injectAfterMain.ts`.
 */

import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import {
  PROFESSION_LOCALES,
  buildProfessionLandingPath,
  type ProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';
import {
  PROFESSION_CITY_BASELINE_IDS,
  buildProfessionCityPath,
  parseProfessionCityPath,
  getProfessionCityDef,
  getProfessionCityPages,
  type ProfessionCityPageRef,
} from './professionCityData';
import { isCityOnlyProfessionId, type ProfessionCityId } from './professionCityRoles';
import { buildProfessionCantonPath, isProfessionCantonPath } from './professionCantonData';
import { professionCityHubPath } from './professionCityLandings';
import { fitPlacePrepositions, professionCityName, professionCityRoleInSentence, professionCityRoleName } from './professionCityNames';
import {
  staticPagesFlushed,
  professionCitiesFlushed,
  professionCantonsFlushed,
  professionLandingsFlushed,
  shouldAwaitProfessionLandingsFlushed,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
} from './shared/buildSignals';
import { injectBlockAfterMain, injectBlockBeforeMainClose } from './shared/injectAfterMain';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { SITE_MAP_PAGE_DIR as SITEMAP_PAGE_DIR } from './shared/siteMapPageDir';

const MARKER = 'data-profession-cities-links';
const HUB_MARKER = 'data-profession-city-hub-links';
const TOWNS_MARKER = 'data-profession-city-towns';
/** Professions on a city hub, municipalities on a canton page. */
export const MAX_BLOCK_LINKS = 12;

const BLOCK_COPY: Record<ProfessionLocale, {
  heading: string;
  intro: string;
  hubHeading: (city: string) => string;
  /** `role` capitalised, `sentenceRole` as written inside a sentence. */
  townsHeading: (role: string, sentenceRole: string) => string;
}> = {
  it: {
    heading: 'Lavoro per città e professione',
    intro: 'Offerte attive per professione nei comuni svizzeri: la pagina di ogni comune elenca i mestieri con offerte.',
    hubHeading: (c) => `Lavoro per professione a ${c}`,
    townsHeading: (r) => `${r}: offerte per città`,
  },
  en: {
    heading: 'Jobs by city and profession',
    intro: 'Active openings by profession in Swiss towns: each town page lists the professions that have openings.',
    hubHeading: (c) => `Jobs by profession in ${c}`,
    townsHeading: (r) => `${r} jobs by town`,
  },
  de: {
    heading: 'Stellen nach Stadt und Beruf',
    intro: 'Aktive Stellen nach Beruf in Schweizer Gemeinden: Die Seite jeder Gemeinde nennt die Berufe mit offenen Stellen.',
    hubHeading: (c) => `Stellen nach Beruf in ${c}`,
    townsHeading: (r) => `${r}-Stellen nach Ort`,
  },
  fr: {
    heading: 'Emplois par ville et profession',
    intro: 'Offres actives par métier dans les communes suisses : la page de chaque commune indique les métiers qui recrutent.',
    hubHeading: (c) => `Emplois par profession à ${c}`,
    townsHeading: (_r, s) => `Emploi ${s} par ville`,
  },
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface LinkItem {
  href: string;
  label: string;
}

/** Build the injected block for one locale; '' when the locale has no links. */
export function renderCityLinksBlock(locale: ProfessionLocale, items: readonly LinkItem[]): string {
  if (items.length === 0) return '';
  const copy = BLOCK_COPY[locale];
  const lis = items
    .map((it) => `<li class="s-xu5DGK"><a class="s-U9K6Vf" href="${esc(it.href)}">${esc(it.label)}</a></li>`)
    .join('');
  return (
    `<aside ${MARKER}>` +
    `<h3 class="s-ghlfvV">${esc(copy.heading)}</h3>` +
    `<p>${esc(copy.intro)}</p>` +
    `<ul class="s--Vsbr1">${lis}</ul>` +
    `</aside>`
  );
}

/**
 * Group emitted profession-city canonical paths into per-locale, sorted link
 * items. Exported for unit testing the grouping without touching disk.
 */
export function buildCityLinkItems(
  emittedPaths: readonly string[],
): Record<ProfessionLocale, LinkItem[]> {
  const byLocale: Record<ProfessionLocale, LinkItem[]> = { it: [], en: [], de: [], fr: [] };
  for (const path of emittedPaths) {
    const parsed = parseProfessionCityPath(path);
    if (!parsed) continue;
    const { locale, cityKey, id } = parsed;
    // Same names the linked page shows.
    const city = professionCityName(locale, cityKey, getProfessionCityDef(cityKey)?.display ?? cityKey);
    const role = professionCityRoleName(locale, id);
    byLocale[locale].push({
      href: buildProfessionCityPath(locale, cityKey, id),
      label: `${role} · ${city}`,
    });
  }
  for (const loc of PROFESSION_LOCALES) {
    byLocale[loc].sort((a, b) => a.label.localeCompare(b.label));
  }
  return byLocale;
}

interface CountedLink extends LinkItem {
  readonly count: number;
}

const byCountThenLabel = (a: CountedLink, b: CountedLink): number => b.count - a.count || a.label.localeCompare(b.label);

/** Links of one locale towards the pages of the build, grouped as they are injected. */
export function planCityLinks(locale: ProfessionLocale, pages: readonly ProfessionCityPageRef[]): {
  /** Per municipality: all its professions with a page, most openings first. */
  byCity: Map<string, CountedLink[]>;
  /** Per canton and profession: its municipalities with a page, most openings first. */
  byCantonProfession: Map<string, CountedLink[]>;
} {
  const byCity = new Map<string, CountedLink[]>();
  const byCantonProfession = new Map<string, CountedLink[]>();
  const push = (map: Map<string, CountedLink[]>, key: string, link: CountedLink): void => {
    const list = map.get(key);
    if (list) list.push(link);
    else map.set(key, [link]);
  };
  for (const { cityKey, id, count } of pages) {
    const def = getProfessionCityDef(cityKey);
    const href = buildProfessionCityPath(locale, cityKey, id);
    // A canton-owned address is the canton page, not this pair's.
    if (!def || isProfessionCantonPath(href)) continue;
    push(byCity, cityKey, { href, label: professionCityRoleName(locale, id), count });
    push(byCantonProfession, `${def.cantonUrlKey} ${id}`, { href, label: professionCityName(locale, cityKey, def.display), count });
  }
  for (const list of [...byCity.values(), ...byCantonProfession.values()]) list.sort(byCountThenLabel);
  return { byCity, byCantonProfession };
}

/** A heading and a comma-separated run of links: little markup per name. */
function renderCompactBlock(marker: string, heading: string, links: readonly CountedLink[]): string {
  return `<aside ${marker}><h2 class="s-h2">${esc(heading)}</h2><p>${links
    .map((l) => `<a href="${esc(l.href)}">${esc(l.label)} (${l.count})</a>`)
    .join(', ')}</p></aside>`;
}

/** Inject `block` at the end of the main content of an emitted page; false when the file is absent. */
function patchPage(distDir: string, urlPath: string, block: string, marker: string, failures: string[]): boolean {
  const file = np.join(distDir, urlPath.replace(/^\/+/, ''), 'index.html');
  if (!fs.existsSync(file)) return false;
  const { html, outcome } = injectBlockBeforeMainClose(fs.readFileSync(file, 'utf-8'), block, marker);
  if (outcome === 'no-anchor') failures.push(` - [no-anchor] ${np.relative(distDir, file)}`);
  if (outcome === 'inserted') fs.writeFileSync(file, html, 'utf-8');
  return outcome !== 'no-anchor';
}

export function professionCityLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'profession-city-landings-links',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_PROFESSION_CITIES === '1') return;

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      // Wait for the city emitter and for every producer of the pages patched
      // here: sitemap pages, city hubs, canton and Ticino profession pages.
      const [emittedPaths, cantonPaths, tiPaths] = await Promise.all([
        professionCitiesFlushed,
        professionCantonsFlushed,
        shouldAwaitProfessionLandingsFlushed() ? professionLandingsFlushed : Promise.resolve([] as readonly string[]),
        staticPagesFlushed,
        shouldAwaitJobsSeoPagesFlushed() ? jobsSeoPagesFlushed : Promise.resolve(),
      ]);

      if (emittedPaths.length === 0) {
        console.log('\x1b[36m[profession-city-landings-links]\x1b[0m No emitted pages — nothing to link.');
        return;
      }

      const pages = getProfessionCityPages();
      // Full pages only: a bridge never gets (nor gives) links.
      const fullPages = new Set([...cantonPaths, ...tiPaths]);
      const failures: string[] = [];
      let injected = 0;
      let hubs = 0;
      let towns = 0;
      for (const locale of PROFESSION_LOCALES) {
        // Per-locale shard build (BUILD_LOCALE): skip locales this shard did
        // not emit — their sitemap pages are absent and would hard-fail as
        // missing-file. No-op in the default all-locale build.
        if (!shouldEmitLocale(locale)) continue;
        const copy = BLOCK_COPY[locale];
        const { byCity, byCantonProfession } = planCityLinks(locale, pages);

        const hubLinks: LinkItem[] = [];
        const direct: string[] = [];
        for (const [cityKey, links] of byCity) {
          const def = getProfessionCityDef(cityKey)!;
          const city = professionCityName(locale, cityKey, def.display);
          const hubPath = professionCityHubPath(locale, def);
          const top = links.slice(0, MAX_BLOCK_LINKS);
          if (patchPage(distDir, hubPath, renderCompactBlock(HUB_MARKER, fitPlacePrepositions(locale, copy.hubHeading(city), city), top), HUB_MARKER, failures)) {
            hubs++;
            hubLinks.push({ href: hubPath, label: city });
            direct.push(...links.slice(MAX_BLOCK_LINKS).map((l) => l.href));
          } else {
            direct.push(...links.map((l) => l.href));
          }
        }

        for (const [key, links] of byCantonProfession) {
          const [canton, id] = key.split(' ') as [string, ProfessionCityId];
          if (isCityOnlyProfessionId(id)) continue; // no canton page
          // Ticino has its own landings, for the 24 first professions only.
          const target = canton !== 'TI'
            ? buildProfessionCantonPath(locale, canton, id)
            : PROFESSION_CITY_BASELINE_IDS.includes(id) ? buildProfessionLandingPath(locale, id as ProfessionId) : undefined;
          if (!target || !fullPages.has(target)) continue;
          const heading = copy.townsHeading(professionCityRoleName(locale, id), professionCityRoleInSentence(locale, id));
          const block = renderCompactBlock(TOWNS_MARKER, heading, links.slice(0, MAX_BLOCK_LINKS));
          if (patchPage(distDir, target, block, TOWNS_MARKER, failures)) towns++;
        }

        const items = [
          ...hubLinks.sort((a, b) => a.label.localeCompare(b.label)),
          ...buildCityLinkItems(direct)[locale],
        ];
        if (items.length === 0) continue; // nothing emitted for this locale
        const indexPath = np.join(distDir, SITEMAP_PAGE_DIR[locale], 'index.html');
        if (!fs.existsSync(indexPath)) {
          failures.push(` - [missing-file] ${np.relative(distDir, indexPath)}`);
          continue;
        }
        const html = fs.readFileSync(indexPath, 'utf-8');
        const block = renderCityLinksBlock(locale, items);
        const { html: patched, outcome } = injectBlockAfterMain(html, block, MARKER);
        if (outcome === 'inserted') {
          fs.writeFileSync(indexPath, patched, 'utf-8');
          injected++;
        } else if (outcome === 'no-anchor') {
          failures.push(` - [no-anchor] ${np.relative(distDir, indexPath)}`);
        }
        // 'duplicate' → already patched this build, no-op.
      }

      console.log(
        `\x1b[36m[profession-city-landings-links]\x1b[0m Injected links into ${injected} locale sitemap page(s), ${hubs} city hub(s) and ${towns} canton profession page(s).`,
      );

      // Hard-fail on any miss: an un-patched page re-opens the
      // sitemap-profession-cities.xml orphan tier audit:max-bfs-depth hard-fails on.
      if (failures.length > 0) {
        throw new Error(
          `[profession-city-landings-links] failed to inject into ${failures.length} target(s):\n${failures.join('\n')}\n\n` +
            'This re-orphans sitemap-profession-cities.xml (audit:max-bfs-depth). ' +
            'The target sitemap page did not exist after staticPagesFlushed (race / slug drift) ' +
            'or had no <main>/</main>/</body> anchor. See build-plugins/shared/injectAfterMain.ts.',
        );
      }
    },
  };
}
