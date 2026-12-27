import type { RecencyCompactJobLink } from '../jobRecencyLanding';
import { escHtml } from './htmlEscape';
import { LINK_ACCENT_STYLE } from './seoContentTokensPure';

const COMPACT_JOB_ROWS_STYLE = `<style>
.fjr{list-style:none;margin:0;padding:0}
.fjr>li{margin:0;border-bottom:1px solid var(--color-edge);content-visibility:auto;contain-intrinsic-size:auto 62px}
.fjr>li>a{${LINK_ACCENT_STYLE};display:flex;flex-direction:column;justify-content:center;min-height:44px;padding:6px 0;text-decoration:none;font-weight:600}
.fjr>li>a>span{font-weight:400;font-size:13px;color:var(--color-subtle)}
</style>`;

export function renderCompactJobRows(
  rows: readonly RecencyCompactJobLink[],
  baseUrl: string,
): string {
  if (rows.length === 0) return '';

  const origin = baseUrl.replace(/\/+$/, '');
  const items = rows.map((row) => {
    const href = row.href.startsWith(origin + '/') ? row.href.slice(origin.length) : row.href;
    const path = href.endsWith('/') ? href : `${href}/`;
    const meta = [row.company, row.location].filter(Boolean).join(' · ');
    return `<li><a href="${escHtml(path)}">${escHtml(row.title)}<span>${escHtml(meta)}</span></a></li>`;
  }).join('');

  return `${COMPACT_JOB_ROWS_STYLE}<ul class="fjr">${items}</ul>`;
}
