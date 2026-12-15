import fs from 'node:fs';
import path from 'node:path';
import { BASE_URL, buildCanonicalBridgePage, SPA_ACTION_REDIRECT_SCRIPT } from '../constants';
import { hasClaimedOrReservedPath } from '../sharedWriteRegistry';
import { parseArticlePath } from './articleRedirects.mjs';
import { getSafeDistPageTargets, isSafeDistTargetPath } from './distPathSafety';
import { isApexHttpRedirectPath } from './edgeRedirectMembership';
import { readAllAttr, scanMarkupTags } from '../../scripts/lib/html-attr.mjs';
import { shouldEmitPath } from './localeEmitFilter';
import { isUnshippablePath } from './unshippableSections';

const HTML_SUFFIX = /\.html\/*$/i;

const BRIDGE_COPY = {
  it: ['Articolo spostato', 'L’articolo è disponibile all’indirizzo aggiornato.', 'Apri l’articolo'],
  en: ['Article moved', 'The article is available at its updated address.', 'Open the article'],
  de: ['Artikel verschoben', 'Der Artikel ist unter seiner neuen Adresse verfügbar.', 'Artikel öffnen'],
  fr: ['Article déplacé', 'L’article est disponible à sa nouvelle adresse.', 'Ouvrir l’article'],
} as const;

function hasUsableArticleTarget(html: string, url: string): boolean {
  const tags = scanMarkupTags(html);
  const [head, headEnd, extraHead] = tags.filter(({ name }) => name === 'head');
  if (!head || head.closing || !headEnd?.closing || extraHead) return false;

  const canonicals = tags.filter(({ name, closing, raw }) => name === 'link' && !closing
    && readAllAttr(raw, 'rel').some((rel) => rel.toLowerCase().split(/\s+/).includes('canonical')));
  const [canonical] = canonicals;
  if (canonicals.length !== 1 || !canonical || canonical.index < head.end || canonical.end > headEnd.index) return false;
  const rels = readAllAttr(canonical.raw, 'rel');
  const hrefs = readAllAttr(canonical.raw, 'href');
  return rels.length === 1 && hrefs.length === 1 && hrefs[0] === url
    && tags.some(({ name, closing, raw, index }) => name === 'article' && !closing && index > headEnd.index
      && readAllAttr(raw, 'class').join(' ') === 'ft-blog-article');
}

/** Resolve the extensionless route of an exact flat article URL candidate. */
export function articleRouteFromFlatPath(pathname: string): ReturnType<typeof parseArticlePath> {
  if (!HTML_SUFFIX.test(pathname)) return null;
  return parseArticlePath(pathname.replace(/\/+/g, '/').replace(HTML_SUFFIX, ''));
}

/** Preserve any existing file and only fill the exact flat location. */
export function emitArticleFlatBridge(
  distDir: string,
  from: string,
  to: string,
  unshippablePrefixes: readonly string[],
  logPrefix: string,
): 'written' | 'skipped' | 'failed' {
  const normalizedFrom = from.replace(/\/+/g, '/');
  const source = articleRouteFromFlatPath(normalizedFrom);
  if (!source || !Object.hasOwn(BRIDGE_COPY, source.locale)) return 'skipped';
  const locale = source.locale as keyof typeof BRIDGE_COPY;
  const file = path.join(distDir, normalizedFrom.replace(/\/$/, ''));
  if (path.basename(file).toLowerCase() === 'index.html'
    || !shouldEmitPath(file, distDir) || isUnshippablePath(normalizedFrom, unshippablePrefixes)
    || !parseArticlePath(to) || HTML_SUFFIX.test(to)) return 'skipped';

  const target = getSafeDistPageTargets(distDir, to, { includeFlat: false });
  if (!target || !isSafeDistTargetPath(file) || hasClaimedOrReservedPath(file) || fs.existsSync(file)) return 'skipped';

  try {
    if (!fs.statSync(target.indexPath, { throwIfNoEntry: false })?.isFile()) return 'skipped';
    const targetHtml = fs.readFileSync(target.indexPath, 'utf8');
    const targetUrl = `${BASE_URL}${to}`;
    // Require the article emitter's own markup and a self-canonical page at
    // the exact destination. A generic section match only proves the section.
    if (!hasUsableArticleTarget(targetHtml, targetUrl)) return 'skipped';

    const [title, description, ctaLabel] = BRIDGE_COPY[locale];
    let html = buildCanonicalBridgePage({
      canonicalUrl: targetUrl,
      pathLabel: to,
      title,
      description,
      body: description,
      ctaLabel,
      lang: locale,
      noindex: true,
      crossPageSignals: false,
    }).replace(SPA_ACTION_REDIRECT_SCRIPT, '');
    const edgePath = normalizedFrom.endsWith('/') ? normalizedFrom : `${normalizedFrom}/`;
    if (!isApexHttpRedirectPath(edgePath)) {
      html = html.replace('</head>', ` <meta http-equiv="refresh" content="0; url=${targetUrl}">\n </head>`);
    }

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html, { encoding: 'utf8', flag: 'wx' });
    return 'written';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'skipped';
    console.warn(`[${logPrefix}] skipped unwritable path ${from}:`, error);
    return 'failed';
  }
}
