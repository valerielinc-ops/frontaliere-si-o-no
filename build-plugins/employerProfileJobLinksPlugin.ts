/**
 * Final active-detail boundary for employer-profile pages.
 *
 * employerProfilePagesPlugin must run before the jobs producer because the
 * latter awaits the emitted employer identities. That means the profile
 * renderer cannot always see the producer's final all-locale detail registry
 * while it is rendering. This separate post-consumer waits for that registry
 * and removes stale job cards and ItemList entries from the already-emitted
 * profile files.
 *
 * Kept separate from employerProfilePagesLinksPlugin: that plugin owns only
 * the HTML-sitemap block that makes employer hubs crawlable. This plugin owns
 * the independent active-detail consistency pass, and the links between each
 * profile and the canton job pages of the same employer: both sides exist on
 * disk only once the two producers have finished.
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL } from './constants';
import { cantonLocative } from './shared/cantonLocative';
import { escHtml as esc } from './shared/htmlEscape';
import { readAttr, scanMarkupTags } from '../scripts/lib/html-attr.mjs';
import { hasSelfCanonical } from './shared/sitemapCanonicalContract';
import { EOC_COMPANY_KEY, MAX_JOBS_LISTED } from './employerProfilePagesPlugin';
import { filterEmployerProfileJobLinks } from './shared/employerProfileJobLinks';
import {
  employerProfilesFlushed,
  getEmittedEmployerJobHubs,
  getJobSitemapAllowlist,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  type EmittedEmployerJobHub,
  type EmittedEmployerProfile,
} from './shared/buildSignals';

function canonicalFiles(distDir: string, urlPath: string): string[] {
  const stem = urlPath.replace(/^\/+|\/+$/gu, '');
  return [np.join(distDir, stem, 'index.html'), np.join(distDir, stem + '.html')];
}

/** The block this plugin writes, so a second pass replaces it instead of adding one. */
const RECIPROCAL_BLOCK_RE = /<nav data-employer-reciprocal-links="1"[\s\S]*?<\/nav>/u;

const RECIPROCAL_LABELS = {
  it: {
    nav: 'Offerte e profilo dell’azienda',
    jobs: (name: string, where: string) => `Offerte di lavoro ${name} ${where}`,
    profile: (name: string) => `Profilo di ${name}`,
  },
  en: {
    nav: 'Employer jobs and profile',
    jobs: (name: string, where: string) => `${name} job openings ${where}`,
    profile: (name: string) => `${name} employer profile`,
  },
  de: {
    nav: 'Stellen und Profil des Arbeitgebers',
    jobs: (name: string, where: string) => `Offene Stellen bei ${name} ${where}`,
    profile: (name: string) => `Arbeitgeberprofil: ${name}`,
  },
  fr: {
    nav: 'Offres et profil de l’employeur',
    jobs: (name: string, where: string) => `Offres d’emploi chez ${name} ${where}`,
    profile: (name: string) => `Profil employeur : ${name}`,
  },
} as const;

type ReciprocalLink = { readonly path: string; readonly label: string };

/** Why a hub got no link: each excluded pair counts under exactly one reason. */
export interface ReciprocalLinkStats {
  linkedPairs: number;
  updatedFiles: number;
  excluded: {
    /** No indexable `/aziende/{slug}/` in this locale. */
    profileNotIndexable: number;
    companyKeyMissing: number;
    /** The job page itself lists ads of two employer keys under one name. */
    companyKeyMixed: number;
    companyKeyMismatch: number;
    eocNotAttested: number;
    /** File missing, noindex, foreign canonical or without the static main. */
    pageNotLinkable: number;
  };
}

interface LinkablePage {
  readonly file: string;
  readonly onDisk: string;
  /** The page without a block left by an earlier pass. */
  readonly html: string;
  readonly insertAt: number;
}

function readLinkablePage(file: string, canonicalPath: string, sibling?: LinkablePage): LinkablePage | null {
  if (!fs.existsSync(file)) return null;
  const onDisk = fs.readFileSync(file, 'utf-8');
  // A profile flat is a copy of its index: the checks already passed there.
  if (sibling && onDisk === sibling.onDisk) return { ...sibling, file };
  const html = onDisk.replace(RECIPROCAL_BLOCK_RE, '');
  // One scan per page: this runs on thousands of files.
  const tags = scanMarkupTags(html);
  const headClose = tags.find(({ name, closing }) => closing && name === 'head');
  if (!headClose) return null;
  if (!hasSelfCanonical(html.slice(0, headClose.end), new URL(canonicalPath, BASE_URL).href)) return null;
  if (tags.some(({ name, raw, index, closing }) =>
    !closing && name === 'meta' && index < headClose.index
    && readAttr(raw, 'name').toLowerCase() === 'robots'
    && /\bnoindex\b/iu.test(readAttr(raw, 'content')))) return null;

  const opening = tags.find(({ name, raw, closing }) =>
    !closing && name === 'main' && readAttr(raw, 'class').split(/\s+/u).includes('seo-static-content'));
  const mainEnd = opening && tags.find(({ name, closing, index }) =>
    closing && name === 'main' && index > opening.index);
  return mainEnd ? { file, onDisk, html, insertAt: mainEnd.index } : null;
}

function writeReciprocalLinks(
  page: LinkablePage,
  locale: EmittedEmployerProfile['locale'],
  links: readonly ReciprocalLink[],
): boolean {
  const items = links
    .map(({ path, label }) => `<li><a href="${esc(new URL(path, BASE_URL).pathname)}" class="text-sm font-semibold text-link">${esc(label)} →</a></li>`)
    .join('');
  const block = `<nav data-employer-reciprocal-links="1" class="mt-8" aria-label="${esc(RECIPROCAL_LABELS[locale].nav)}"><ul class="space-y-2 list-none p-0 m-0">${items}</ul></nav>`;
  const updated = page.html.slice(0, page.insertAt) + block + page.html.slice(page.insertAt);
  if (updated === page.onDisk) return false;
  fs.writeFileSync(page.file, updated, 'utf-8');
  return true;
}

const pairKey = (locale: string, slug: string): string => `${locale}|${slug}`;

/** `/en/aziende/acme/` → `acme`. */
function profileSlug(path: string): string | null {
  return /(?:^|\/)aziende\/([^/]+)\/?$/u.exec(path)?.[1] ?? null;
}

/**
 * Link every employer profile to its own canton job pages, and each of those
 * pages back to the profile. The pairs come from what this build wrote: same
 * locale, same canonical slug, same crawler key on both sides. A shared slug
 * alone is not enough, because two employers can have the same name; when they
 * share a canton too, their ads share one job page and that page gets no link.
 */
export function linkEmployerProfilesAndHubs(
  distDir: string,
  profiles: readonly EmittedEmployerProfile[],
  hubs: readonly EmittedEmployerJobHub[],
): ReciprocalLinkStats {
  const stats: ReciprocalLinkStats = {
    linkedPairs: 0,
    updatedFiles: 0,
    excluded: {
      profileNotIndexable: 0,
      companyKeyMissing: 0,
      companyKeyMixed: 0,
      companyKeyMismatch: 0,
      eocNotAttested: 0,
      pageNotLinkable: 0,
    },
  };
  const profilesByKey = new Map<string, EmittedEmployerProfile>();
  for (const profile of profiles) {
    const slug = profileSlug(profile.path);
    if (slug && profile.indexable) profilesByKey.set(pairKey(profile.locale, slug), profile);
  }

  const hubsByProfile = new Map<EmittedEmployerProfile, EmittedEmployerJobHub[]>();
  for (const hub of hubs) {
    const profile = profilesByKey.get(pairKey(hub.locale, hub.slug));
    if (!profile) stats.excluded.profileNotIndexable++;
    else if (!hub.companyKey || !profile.companyKey) stats.excluded.companyKeyMissing++;
    else if (hub.companyKeyMixed) stats.excluded.companyKeyMixed++;
    else if (hub.companyKey !== profile.companyKey) stats.excluded.companyKeyMismatch++;
    // The EOC key is an attribution boundary: only the employer's domain proves it.
    else if ([hub.slug, hub.companyKey].includes(EOC_COMPANY_KEY) && !(hub.attestedEocIdentity && profile.attestedEocIdentity)) {
      stats.excluded.eocNotAttested++;
    } else {
      const own = hubsByProfile.get(profile);
      if (own) own.push(hub);
      else hubsByProfile.set(profile, [hub]);
    }
  }

  // One profile and one hub in memory at a time. A hub is written only after
  // its profile proved linkable, and the profile lists only the written hubs.
  for (const [profile, ownHubs] of hubsByProfile) {
    const { locale } = profile;
    const labels = RECIPROCAL_LABELS[locale];
    const [profileIndex, profileFlat] = canonicalFiles(distDir, profile.path);
    const profilePage = readLinkablePage(profileIndex, profile.path);
    if (!profilePage) {
      stats.excluded.pageNotLinkable += ownHubs.length;
      continue;
    }
    const jobLinks: ReciprocalLink[] = [];
    for (const hub of ownHubs) {
      const [hubIndex, hubFlat] = canonicalFiles(distDir, hub.path);
      const hubPage = readLinkablePage(hubIndex, hub.path);
      if (!hubPage) {
        stats.excluded.pageNotLinkable++;
        continue;
      }
      // A hub flat is usually absent or a redirect bridge: neither is a page.
      for (const page of [hubPage, readLinkablePage(hubFlat, hub.path, hubPage)]) {
        if (page && writeReciprocalLinks(page, locale, [{ path: profile.path, label: labels.profile(profile.label) }])) {
          stats.updatedFiles++;
        }
      }
      jobLinks.push({ path: hub.path, label: labels.jobs(profile.label, cantonLocative(locale, hub.canton)) });
      stats.linkedPairs++;
    }
    if (jobLinks.length === 0) continue;
    jobLinks.sort((a, b) => a.label.localeCompare(b.label, locale));
    for (const page of [profilePage, readLinkablePage(profileFlat, profile.path, profilePage)]) {
      if (page && writeReciprocalLinks(page, locale, jobLinks)) stats.updatedFiles++;
    }
  }
  return stats;
}

function filterProfileFiles(
  distDir: string,
  profiles: readonly EmittedEmployerProfile[],
  allowlist: ReadonlySet<string>,
): number {
  const filteredPaths = new Set<string>();
  let filteredFiles = 0;
  for (const profile of profiles) {
    if (filteredPaths.has(profile.path)) continue;
    filteredPaths.add(profile.path);
    for (const filePath of canonicalFiles(distDir, profile.path)) {
      if (!fs.existsSync(filePath)) continue;
      const html = fs.readFileSync(filePath, 'utf-8');
      const filtered = filterEmployerProfileJobLinks(html, allowlist, MAX_JOBS_LISTED);
      if (filtered === html) continue;
      fs.writeFileSync(filePath, filtered, 'utf-8');
      filteredFiles++;
    }
  }
  return filteredFiles;
}

export function employerProfileJobLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'employer-profile-job-links',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_EMPLOYER_PROFILE_PAGES === '1') return;
      if (!shouldAwaitJobsSeoPagesFlushed()) return;

      const [profiles] = await Promise.all([employerProfilesFlushed, jobsSeoPagesFlushed]);
      if (profiles.length === 0) return;

      // jobsSeoPagesPlugin and the profile emitter can create dist while their
      // parallel closeBundle hooks are still running. Check only after both
      // producers have flushed their final outputs.
      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      const allowlist = getJobSitemapAllowlist();
      if (allowlist === null) {
        throw new Error(
          '[employer-profile-job-links] jobs producer completed without publishing its detail allowlist',
        );
      }

      const filteredFiles = filterProfileFiles(distDir, profiles, allowlist);
      const linksStartedAt = Date.now();
      const links = linkEmployerProfilesAndHubs(distDir, profiles, getEmittedEmployerJobHubs());
      const excluded = Object.entries(links.excluded);
      console.log(
        `\x1b[36m[employer-profile-job-links]\x1b[0m Filtered active-detail links in ${filteredFiles} profile file(s).`,
      );
      console.log(
        `\x1b[36m[employer-profile-job-links]\x1b[0m Profile and job page pairs: ${links.linkedPairs} linked, `
        + `${excluded.reduce((total, [, count]) => total + count, 0)} excluded `
        + `(${excluded.map(([reason, count]) => `${reason} ${count}`).join(', ')}); `
        + `${links.updatedFiles} file(s) written in ${Date.now() - linksStartedAt} ms.`,
      );
    },
  };
}
