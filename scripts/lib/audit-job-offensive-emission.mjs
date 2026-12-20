import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { iterateJsonArrayFile } from './read-large-json.mjs';
import { hasOffensiveTerm, introducesOffensiveTerm, jobOffensiveSourceTitle } from './offensive-term-guard.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const JOB_LEAF = /^\/(?:(en|de|fr)\/)?(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|job-search|jobsuche|recherche-emploi)-[a-z-]+\/([^/]+)\/$/;

function readSourceTitles(dist) {
  const sources = new Map();
  for (const file of ['jobs.json', 'expired-jobs.json']) {
    const path = join(dist, 'data', file);
    if (!existsSync(path)) continue;
    for (const job of iterateJsonArrayFile(path)) {
      const title = jobOffensiveSourceTitle(job);
      if (!hasOffensiveTerm(title)) continue;
      for (const locale of LOCALES) {
        const slug = job?.slugByLocale?.[locale] ?? job?.slug;
        if (!slug || introducesOffensiveTerm(slug, locale, title)) continue;
        const key = `${locale}|${slug}`;
        if (!sources.has(key)) sources.set(key, title);
        else if (sources.get(key) !== title) sources.set(key, '');
      }
    }
  }
  return sources;
}

function introducedPath(path, sources) {
  const match = JOB_LEAF.exec(path);
  if (!match) return false;
  const locale = match[1] ?? 'it';
  let slug = match[2];
  try { slug = decodeURIComponent(slug); } catch { /* use the literal leaf */ }
  return introducesOffensiveTerm(slug, locale, sources.get(`${locale}|${slug}`));
}

export function factory({ distDir, sampleRate }) {
  let stubH1 = 0;
  let stubs = 0;
  return {
    name: 'job-offensive-emission',
    collect(_file, html) {
      // The unverified stubs do not serialize a recorded title.
      const match = html.match(/window\.__EXPIRED_JOB_DATA__=(\{[^\n]*?\});<\/script>/);
      if (!match) return;
      let payload;
      try { payload = JSON.parse(match[1]); } catch { return; }
      if (!payload || payload.title) return;
      stubs++;
      const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]*>/g, ' ');
      const locale = html.match(/<html\b[^>]*\blang="([a-z]{2})"/i)?.[1];
      if (introducesOffensiveTerm(h1, locale)) stubH1++;
    },
    report() {
      try {
        const sources = readSourceTitles(distDir);
        let sitemap = 0;
        let shards = 0;
        let jobCanon = 0;
        for (const name of readdirSync(distDir)) {
          if (!/^sitemap-.*\.xml$/.test(name)) continue;
          const xml = readFileSync(join(distDir, name), 'utf8');
          for (const [, path] of xml.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]+)<\/loc>/g)) {
            if (introducedPath(path, sources)) sitemap++;
          }
        }
        const maps = join(distDir, 'job-canon', 'v2');
        if (existsSync(maps)) {
          for (const name of readdirSync(maps).filter((file) => file.endsWith('.json'))) {
            shards++;
            const bucket = JSON.parse(readFileSync(join(maps, name), 'utf8'));
            for (const [slug, entry] of Object.entries(bucket)) {
              for (const locale of LOCALES) {
                const target = entry[locale] ? `${entry[locale]}/${slug}/` : entry.alias?.[locale];
                if (target && introducedPath(target, sources)) jobCanon++;
              }
              for (const claim of Object.values(entry.exactVacancyRedirects ?? {})) {
                if (introducedPath(claim.destination, sources)) jobCanon++;
              }
            }
          }
        }
        const counts = { sitemap, jobCanon: shards ? jobCanon : null, jobCanonShards: shards, stubH1, stubs, sampleRate };
        const message = `[job-offensive-emission] candidates without source-title evidence ${JSON.stringify(counts)}`;
        if (sitemap || jobCanon || stubH1) console.warn(message);
        else console.log(message);
        return { passed: true, extra: counts, humanSummary: message };
      } catch (error) {
        const message = `[job-offensive-emission] counts unavailable (${error.code || error.name})`;
        console.warn(message);
        return { passed: true, extra: { available: false }, humanSummary: message };
      }
    },
  };
}
