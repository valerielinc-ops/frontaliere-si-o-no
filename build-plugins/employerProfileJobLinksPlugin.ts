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
 * the independent active-detail consistency pass.
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL } from './constants';
import { readAttr, scanMarkupTags } from '../scripts/lib/html-attr.mjs';
import { hasSelfCanonical } from './shared/sitemapCanonicalContract';
import { EOC_COMPANY_KEY, MAX_JOBS_LISTED } from './employerProfilePagesPlugin';
import { filterEmployerProfileJobLinks } from './shared/employerProfileJobLinks';
import {
  employerProfilesFlushed,
  getEmittedEocTicinoHubs,
  getJobSitemapAllowlist,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  type EmittedEmployerProfile,
} from './shared/buildSignals';

const EOC_LINK_LABELS = {
  it: { jobs: 'Offerte di lavoro EOC in Ticino', profile: 'Profilo dell’Ente Ospedaliero Cantonale (EOC)' },
  en: { jobs: 'EOC job openings in Ticino', profile: 'Ente Ospedaliero Cantonale (EOC) profile' },
  de: { jobs: 'Offene Stellen beim EOC im Tessin', profile: 'Profil des Ente Ospedaliero Cantonale (EOC)' },
  fr: { jobs: 'Offres d’emploi de l’EOC au Tessin', profile: 'Profil de l’Ente Ospedaliero Cantonale (EOC)' },
} as const;

function canonicalFiles(distDir: string, urlPath: string): string[] {
  const stem = urlPath.replace(/^\/+|\/+$/gu, '');
  return [np.join(distDir, stem, 'index.html'), np.join(distDir, stem + '.html')];
}

function readReciprocalLinkTarget(file: string, canonicalPath: string) {
  if (!fs.existsSync(file)) return null;
  const html = fs.readFileSync(file, 'utf-8');
  const canonicalUrl = new URL(canonicalPath, BASE_URL).href;
  if (!hasSelfCanonical(html, canonicalUrl)) return null;
  const headEnd = scanMarkupTags(html, 'head').find(({ closing }) => closing)?.index;
  if (scanMarkupTags(html, 'meta').some(({ raw, index, closing }) =>
    !closing && headEnd !== undefined && index < headEnd
    && readAttr(raw, 'name').toLowerCase() === 'robots'
    && /\bnoindex\b/iu.test(readAttr(raw, 'content')))) return null;

  const mainTags = scanMarkupTags(html, 'main');
  const opening = mainTags.find(({ raw, closing }) =>
    !closing && readAttr(raw, 'class').split(/\s+/u).includes('seo-static-content'));
  const mainEnd = opening && mainTags.find(({ closing, index }) => closing && index > opening.index);
  return mainEnd ? { file, html, insertAt: mainEnd.index } : null;
}

function linkEocProfileAndHub(distDir: string, profiles: readonly EmittedEmployerProfile[]): number {
  let updated = 0;
  const hubs = getEmittedEocTicinoHubs();
  for (const [locale, labels] of Object.entries(EOC_LINK_LABELS)) {
    const localizedProfiles = profiles.filter((profile) =>
      profile.locale === locale && profile.indexable && profile.attestedEocIdentity
      && profile.companyKey === EOC_COMPANY_KEY);
    const localizedHubs = hubs.filter((hub) => hub.locale === locale);
    if (localizedProfiles.length !== 1 || localizedHubs.length !== 1) continue;
    const profile = localizedProfiles[0];
    const hub = localizedHubs[0];
    const pair = [
      { path: profile.path, destination: hub.path, label: labels.jobs },
      { path: hub.path, destination: profile.path, label: labels.profile },
    ];
    const targets = pair.map(({ path, destination, label }) => {
      const [indexFile, flatFile] = canonicalFiles(distDir, path);
      return {
        index: readReciprocalLinkTarget(indexFile, path),
        flat: readReciprocalLinkTarget(flatFile, path),
        href: new URL(destination, BASE_URL).pathname,
        label,
      };
    });
    if (targets.some(({ index }) => index === null)) continue;

    // Profile flats contain the complete page. The TI writer can omit a flat
    // or emit a redirect bridge instead. Neither should be rewritten here.
    for (const { index, flat, href, label } of targets) {
      for (const target of [index, flat]) {
        if (!target || target.html.includes('data-eoc-reciprocal-link')) continue;
        const link = `<p data-eoc-reciprocal-link="1"><a href="${href}">${label}</a></p>`;
        fs.writeFileSync(
          target.file,
          target.html.slice(0, target.insertAt) + link + target.html.slice(target.insertAt),
          'utf-8',
        );
        updated++;
      }
    }
  }
  return updated;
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
      const reciprocalFiles = linkEocProfileAndHub(distDir, profiles);
      console.log(
        `\x1b[36m[employer-profile-job-links]\x1b[0m Filtered active-detail links in ${filteredFiles} profile file(s). Added reciprocal EOC links in ${reciprocalFiles} file(s).`,
      );
    },
  };
}
