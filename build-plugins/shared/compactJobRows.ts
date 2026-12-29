import type { JobLandingLocale } from '../jobEditorialLanding';
import type { RecencyCompactJobLink } from '../jobRecencyLanding';
import { escHtml } from './htmlEscape';
import { LINK_ACCENT_STYLE } from './seoContentTokensPure';

const COMPACT_JOB_ROWS_STYLE = `<style>
.fjr{list-style:none;margin:0;padding:0}
.fjr>li{margin:0;border-bottom:1px solid var(--color-edge);content-visibility:auto;contain-intrinsic-size:auto 62px}
.fjr>li[data-has-language-links]{contain-intrinsic-size:auto 110px}
.fjr>li>a{${LINK_ACCENT_STYLE};display:flex;flex-direction:column;justify-content:center;min-height:44px;padding:6px 0;text-decoration:none;font-weight:600}
.fjr>li>a>span{font-weight:400;font-size:13px;color:var(--color-subtle)}
.fjr-language-links{display:flex;flex-wrap:wrap;gap:4px;margin:2px 0 8px;padding:0}
.fjr-language-links>a{${LINK_ACCENT_STYLE};display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;padding:0 8px;text-decoration:none}
</style>`;

const LANGUAGE_NAMES: Record<JobLandingLocale, string> = {
  it: 'Italiano',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
};

function siteRelativePath(href: string, origin: string): string {
  const relative = href.startsWith(`${origin}/`) ? href.slice(origin.length) : href;
  return relative.endsWith('/') ? relative : `${relative}/`;
}

export function renderJobRowLanguageLinks(
  row: Pick<RecencyCompactJobLink, 'title' | 'alt'>,
  origin: string,
): string {
  return row.alt?.length
      ? `<p class="fjr-language-links" data-recency-row-language-links>${row.alt.map((link) => {
          const altPath = siteRelativePath(link.href, origin);
          const language = LANGUAGE_NAMES[link.locale];
          return `<a href="${escHtml(altPath)}" hreflang="${escHtml(link.locale)}" aria-label="${escHtml(`${language}: ${row.title}`)}">${escHtml(link.locale.toUpperCase())}</a>`;
        }).join('')}</p>`
      : '';
}

export function renderCompactJobRows(
  rows: readonly RecencyCompactJobLink[],
  baseUrl: string,
): string {
  if (rows.length === 0) return '';

  const origin = baseUrl.replace(/\/+$/, '');
  const items = rows.map((row) => {
    const path = siteRelativePath(row.href, origin);
    const meta = [row.company, row.location].filter(Boolean).join(' · ');
    const rel = row.nofollow ? ' rel="nofollow"' : '';
    const altLinks = renderJobRowLanguageLinks(row, origin);
    const languageMarker = row.alt?.length ? ' data-has-language-links' : '';
    return `<li${languageMarker}><a href="${escHtml(path)}"${rel}>${escHtml(row.title)}<span>${escHtml(meta)}</span></a>${altLinks}</li>`;
  }).join('');

  return `${COMPACT_JOB_ROWS_STYLE}<ul class="fjr">${items}</ul>`;
}
