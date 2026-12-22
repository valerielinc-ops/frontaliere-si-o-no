export const ARTICLE_DETAIL_LAYOUT_ENABLED = 'ARTICLE_DETAIL_LAYOUT_ENABLED';
export const ARTICLE_LAYOUT_PREVIEW_CACHE_KEY = 'frontaliere.article-layout-preview.v1';
export const ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE = 'data-ft-article-layout-preview';
const ARTICLE_LAYOUT_APPLIED_ATTRIBUTE = 'data-ft-article-layout-applied';
const ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE = 'data-ft-article-layout-deadline';
const ARTICLE_LAYOUT_PREFIX_BUDGET_MS = 60;
export const ARTICLE_LAYOUT_SUMMARY_ORIGIN_ATTRIBUTE = 'data-ft-layout-summary-origin';
export const ARTICLE_LAYOUT_SUMMARY_HEADING_ATTRIBUTE = 'data-ft-layout-summary-heading';
export const ARTICLE_LAYOUT_VERSION = 'article-detail-layout-v1';

export function isArticleLayoutTreatment(root: Pick<HTMLElement, 'getAttribute'> | undefined): boolean {
 return root?.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE) === 'eligible'
  && root.getAttribute(ARTICLE_LAYOUT_APPLIED_ATTRIBUTE) === ARTICLE_LAYOUT_VERSION;
}

export const ARTICLE_LAYOUT_STYLE = `
html[data-ft-article-layout-preview="pending"] [data-ft-layout-static] [data-ft-x1-reflow]{visibility:hidden}
[data-ft-layout-static] [data-ft-layout-opening]{display:contents}
[data-ft-layout-static] [data-ft-layout-share]{display:none}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static]{padding-top:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]{display:flex;flex-direction:column}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]>*{order:1}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]>:is([data-ft-layout-header],[data-ft-layout-hero]){order:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-share]{display:block}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-hero]{margin:0;aspect-ratio:2/1;overflow:hidden}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-hero] img{width:100%;height:100%;object-fit:cover;border-radius:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-header],
[data-ft-layout-live] [data-ft-layout-header]{font-family:system-ui,sans-serif;padding:12px 16px;color:var(--color-body)}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-header] h1,
[data-ft-layout-live] [data-ft-layout-header] h1{font-family:inherit;font-size:24px;font-weight:800;line-height:1.2;margin:0;color:var(--color-heading)}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-summary],
[data-ft-layout-live] [data-ft-layout-summary]{margin-top:12px;padding:12px;border-radius:8px;background:var(--color-surface-alt);font-size:14px;line-height:1.5}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-summary] :is(h2,h3,h4,h5,h6,p,ul,ol,li),
[data-ft-layout-live] [data-ft-layout-summary] :is(h2,h3,h4,h5,h6,p,ul,ol,li){margin:0;padding:0;font:inherit;border:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-summary] :is(ul,ol),
[data-ft-layout-live] [data-ft-layout-summary] :is(ul,ol){padding-inline-start:20px}
`;

// The timestamp must describe the Remote Config template read, not the HTTP
// response. Even an uncached HTTP response can carry a stale server template.
export const ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER = 'X-Article-Layout-Config-Fetched-At';

export function resolveArticleLayoutPreviewExpiry(
 flag: string | undefined,
 headers: Pick<Headers, 'get'> | undefined,
 now: number,
 ttlMs: number,
): number | null {
 if (flag !== 'true' || !headers) return null;
 const fetchedAt = headers.get(ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER);
 if (!fetchedAt || !/^\d+$/.test(fetchedAt)) return null;
 const templateTime = Number(fetchedAt);
 if (!Number.isSafeInteger(templateTime) || templateTime <= 0 || templateTime > now) return null;

 const age = headers.get('Age');
 if (age !== null && !/^\d+$/.test(age)) return null;
 const date = headers.get('Date');
 const responseTime = date === null ? now : Date.parse(date);
 if (!Number.isFinite(responseTime) || responseTime > now) return null;
 const expiry = Math.min(templateTime, responseTime, now - Number(age ?? 0) * 1000) + ttlMs;
 return expiry > now ? expiry : null;
}

export function renderArticleLayoutPreviewBootstrap(mode: 'direct' | 'prefix' | 'control' = 'direct'): string {
 return `<script data-ft-article-layout-bootstrap>
(() => {
 const root = document.documentElement;
 const attribute = ${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)};
 const mode = ${JSON.stringify(mode)};
 if (root.hasAttribute(attribute)) return;
 let candidate = 'control';
 try {
  const cached = JSON.parse(sessionStorage.getItem(${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY)}) ?? 'null');
  const now = Date.now();
  if (mode !== 'control' && cached?.enabled === true && Number.isFinite(cached.fetchedAt) && Number.isFinite(cached.expiresAt)
      && cached.fetchedAt <= now && now < cached.expiresAt && matchMedia('(width < 640px)').matches) {
   candidate = 'eligible';
  }
 } catch {}
 if (candidate === 'eligible' && mode === 'prefix') {
  const deadline = ${JSON.stringify(ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE)};
  root.setAttribute(deadline, String(performance.now() + ${ARTICLE_LAYOUT_PREFIX_BUDGET_MS}));
  root.setAttribute(attribute, 'pending');
  setTimeout(() => {
   if (root.getAttribute(attribute) === 'pending') root.setAttribute(attribute, 'control');
   root.removeAttribute(deadline);
  }, ${ARTICLE_LAYOUT_PREFIX_BUDGET_MS});
  return;
 }
 if (candidate === 'eligible' && mode === 'direct') {
  root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_APPLIED_ATTRIBUTE)}, ${JSON.stringify(ARTICLE_LAYOUT_VERSION)});
 }
 root.setAttribute(attribute, candidate);
})();
</script>`;
}

export function renderArticleLayoutPrefixCommit(): string {
 return `<template ${ARTICLE_LAYOUT_SUMMARY_ORIGIN_ATTRIBUTE}="${ARTICLE_LAYOUT_VERSION}"></template><script data-ft-layout-prefix-commit>
(() => {
 const root = document.documentElement;
 const attribute = ${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)};
 if (root.getAttribute(attribute) !== 'pending') return;
 const deadline = ${JSON.stringify(ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE)};
 const origin = document.currentScript?.previousElementSibling;
 const source = origin?.previousElementSibling;
 const heading = document.querySelector('[data-ft-layout-static] [data-ft-layout-header] > h1');
 if (!heading || origin?.getAttribute(${JSON.stringify(ARTICLE_LAYOUT_SUMMARY_ORIGIN_ATTRIBUTE)}) !== ${JSON.stringify(ARTICLE_LAYOUT_VERSION)}
     || !source?.hasAttribute('data-ft-layout-summary-source')
     || source.closest('article') !== heading.closest('article')
     || performance.now() >= Number(root.getAttribute(deadline))) {
  root.setAttribute(attribute, 'control');
  root.removeAttribute(deadline);
  return;
 }
 const summaryHeadings = Array.from(source.children).filter(element => /^H[2-6]$/.test(element.tagName));
 const markdownLevel = element => Number(element.getAttribute('data-source-heading-level')) || 2;
 const titleLevel = summaryHeadings.length ? markdownLevel(summaryHeadings[0]) : 2;
 let previousLevel = 2;
 for (const original of summaryHeadings) {
  // The static section wrapper adds one level and can compress deeper headings.
  // Use the Markdown depth for the visible hierarchy and keep the actual tag for recovery.
  const level = Math.max(2, Math.min(2 + markdownLevel(original) - titleLevel, previousLevel + 1));
  previousLevel = level;
  if (original.tagName === 'H' + level) continue;
  const replacement = document.createElement('h' + level);
  for (const attribute of original.attributes) replacement.setAttribute(attribute.name, attribute.value);
  replacement.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_SUMMARY_HEADING_ATTRIBUTE)}, original.tagName);
  replacement.append(...original.childNodes);
  original.replaceWith(replacement);
 }
 heading.after(source);
 source.removeAttribute('data-ft-layout-summary-source');
 source.setAttribute('data-ft-layout-summary', '');
 root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_APPLIED_ATTRIBUTE)}, ${JSON.stringify(ARTICLE_LAYOUT_VERSION)});
 root.setAttribute(attribute, 'eligible');
 root.removeAttribute(deadline);
})();
</script>`;
}
