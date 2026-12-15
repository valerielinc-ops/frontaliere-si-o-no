/**
 * Left-out receipt of a low-yield sitemap family (SEO recovery F8b).
 *
 * The coverage ratchet accepts a sitemap decrease only when the removed URLs
 * were left out BY THE RULE, not lost. The rule's decisions exist only at build
 * time (GSC evidence, url-first-seen ledger, build date), so the plugin writes
 * them down: one small JSON per family and language in `dist/assets/`, which is
 * not part of any published shard (non-IT legs prune `assets/`; the IT prep step
 * removes these files once the evidence is built). The evidence builder reads it.
 */
import fs from 'node:fs';
import np from 'node:path';
import { BASE_URL } from '../constants';
import {
  SITEMAP_LEFT_OUT_RECEIPT_KIND,
  SITEMAP_LEFT_OUT_RECEIPT_VERSION,
  sitemapLeftOutReceiptName,
} from '../../scripts/lib/sitemap-family-coverage.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type ReceiptLocale = (typeof LOCALES)[number];

function localeOfPath(urlPath: string): ReceiptLocale {
  for (const locale of ['en', 'de', 'fr'] as const) if (urlPath.startsWith(`/${locale}/`)) return locale;
  return 'it';
}

/**
 * Write the four per-language receipts of one family. An empty list is a real
 * statement ("the rule ran and left nothing out"), so all four files are always
 * written. Returns the number of URLs recorded.
 */
export function writeLowYieldLeftOutReceipts(opts: {
  distDir: string;
  /** Coverage-ratchet family key (`events`, `profession-cantons`), not the rule's log label. */
  family: string;
  leftOutPaths: readonly string[];
  /**
   * Optional per-path decision record (demand-noindex receipt): written as
   * `decisions` keyed by the absolute URL, only for the paths of that language.
   * The coverage loader ignores it; the evidence builder cross-checks it.
   */
  decisions?: ReadonlyMap<string, Readonly<Record<string, string | number>>>;
}): number {
  const byLocale = new Map<ReceiptLocale, string[]>(LOCALES.map((locale) => [locale, []]));
  for (const urlPath of opts.leftOutPaths) byLocale.get(localeOfPath(urlPath))!.push(`${BASE_URL}${urlPath}`);
  const dir = np.join(opts.distDir, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  for (const locale of LOCALES) {
    const urls = byLocale.get(locale)!.sort();
    const decisions = opts.decisions
      ? Object.fromEntries(urls.map((url) => [url, opts.decisions!.get(url.slice(BASE_URL.length))]).filter(([, d]) => d !== undefined))
      : undefined;
    fs.writeFileSync(
      np.join(dir, sitemapLeftOutReceiptName(opts.family, locale)),
      `${JSON.stringify({
        schemaVersion: SITEMAP_LEFT_OUT_RECEIPT_VERSION,
        kind: SITEMAP_LEFT_OUT_RECEIPT_KIND,
        complete: true,
        family: opts.family,
        locale,
        urls,
        ...(decisions ? { decisions } : {}),
      })}\n`,
      'utf-8',
    );
  }
  return opts.leftOutPaths.length;
}
