/**
 * Where the article corpus publishes its API.
 *
 * The article corpus builds `dist/api/`, which is served as static files from
 * the CDN (default in `articles-api-default-base.mjs`); this site reads
 * `manifest.json`, `articles.json`, `swiss-articles.json`, `slugs.json` and the
 * sitemaps from there. The URL was
 * written out in every reader — two of them today — and a corpus that moves
 * (a new Pages host, a CDN cutover) would have to be found in each. One
 * export, one place to change, `ARTICLES_API_BASE` to point a run somewhere
 * else without editing anything.
 */

import { DEFAULT_ARTICLES_API_BASE } from './articles-api-default-base.mjs';

export const ARTICLES_API_BASE = process.env.ARTICLES_API_BASE ?? DEFAULT_ARTICLES_API_BASE;
