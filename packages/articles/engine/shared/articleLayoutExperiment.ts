export const ARTICLE_DETAIL_LAYOUT_ENABLED = 'ARTICLE_DETAIL_LAYOUT_ENABLED';
// v2 carries the assigned arm. Pages rendered before the split only know v1 and
// would put every visitor in the treatment, so v1 is never written again and any
// leftover is deleted on each refresh.
export const ARTICLE_LAYOUT_LEGACY_CACHE_KEY = 'frontaliere.article-layout-preview.v1';
export const ARTICLE_LAYOUT_PREVIEW_CACHE_KEY = 'frontaliere.article-layout-preview.v2';
export const ARTICLE_LAYOUT_ARM_KEY = 'frontaliere.article-layout-arm.v1';
/** Written by services/consentService.ts; the inline bootstrap cannot import it. */
const CONSENT_STORAGE_KEY = 'frontaliere_consent';
export const ARTICLE_LAYOUT_EXPOSURE_KEY = 'frontaliere.article-layout-exposure.v1';
export const ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE = 'data-ft-article-layout-preview';
const ARTICLE_LAYOUT_APPLIED_ATTRIBUTE = 'data-ft-article-layout-applied';
/** The arm a document counts in. Only the bootstrap with the split writes it. */
export const ARTICLE_LAYOUT_ARM_ATTRIBUTE = 'data-ft-article-layout-arm';
const ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE = 'data-ft-article-layout-deadline';
const ARTICLE_LAYOUT_PREFIX_BUDGET_MS = 60;
export const ARTICLE_LAYOUT_SUMMARY_ORIGIN_ATTRIBUTE = 'data-ft-layout-summary-origin';
export const ARTICLE_LAYOUT_SUMMARY_HEADING_ATTRIBUTE = 'data-ft-layout-summary-heading';
export const ARTICLE_LAYOUT_VERSION = 'article-detail-layout-v1';

export function isArticleLayoutTreatment(root: Pick<HTMLElement, 'getAttribute'> | undefined): boolean {
 return root?.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE) === 'eligible'
  && root.getAttribute(ARTICLE_LAYOUT_APPLIED_ATTRIBUTE) === ARTICLE_LAYOUT_VERSION;
}

export type ArticleLayoutVariant = 'control' | 'treatment';

/**
 * Draws the 50/50 arm once per browser. Only the arm is stored, never an
 * identifier. Without persistent storage there is no stable arm, so the
 * visitor stays outside the experiment (current layout, no exposure).
 */
export function assignArticleLayoutVariant(
 getStorage: () => Pick<Storage, 'getItem' | 'setItem'>,
 random: () => number = Math.random,
): ArticleLayoutVariant | null {
 try {
  const storage = getStorage();
  const stored = storage.getItem(ARTICLE_LAYOUT_ARM_KEY);
  if (stored === 'control' || stored === 'treatment') return stored;
  const variant = random() < 0.5 ? 'treatment' : 'control';
  storage.setItem(ARTICLE_LAYOUT_ARM_KEY, variant);
  return storage.getItem(ARTICLE_LAYOUT_ARM_KEY) === variant ? variant : null;
 } catch {
  return null;
 }
}

/**
 * The arm this document can be counted in, for GA4 and for any ad channel.
 * Null covers everything that is not a fair comparison: flag off, no analytics
 * consent, desktop, old HTML, SPA entry without a marker, and a page that
 * missed the prefix deadline in either arm.
 */
export function resolveArticleLayoutExposure(
 root: Pick<HTMLElement, 'getAttribute'> | undefined,
): ArticleLayoutVariant | null {
 const arm = root?.getAttribute(ARTICLE_LAYOUT_ARM_ATTRIBUTE);
 if (arm === 'treatment') return isArticleLayoutTreatment(root) ? arm : null;
 return arm === 'control' && root?.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE) === 'control' ? arm : null;
}

/**
 * True the first time an arm is exposed in a tab session. The key includes the
 * arm: if storage is cleared midway and the arm changes, both exposures are
 * sent and the session can be discarded as mixed.
 */
export function claimArticleLayoutExposure(
 root: Pick<HTMLElement, 'dataset'>,
 variant: ArticleLayoutVariant,
 getStorage: () => Pick<Storage, 'getItem' | 'setItem'>,
): boolean {
 const claim = `${ARTICLE_LAYOUT_VERSION}:${variant}`;
 if (root.dataset.ftArticleLayoutExposure === claim) return false;
 root.dataset.ftArticleLayoutExposure = claim;
 try {
  const storage = getStorage();
  const key = `${ARTICLE_LAYOUT_EXPOSURE_KEY}:${claim}`;
  if (storage.getItem(key) !== null) return false;
  storage.setItem(key, '1');
 } catch {
  // The document marker above still limits this to one event per document.
 }
 return true;
}

export const ARTICLE_LAYOUT_STYLE = `
html[data-ft-article-layout-preview="pending"] [data-ft-layout-static] [data-ft-x1-reflow]{visibility:hidden}
[data-ft-layout-static] [data-ft-layout-opening]{display:contents}
[data-ft-layout-static] [data-ft-layout-share]{display:none}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static]{padding-top:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]{display:flex;flex-direction:column}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]>*{order:1}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-opening]>:is([data-ft-layout-header],[data-ft-layout-hero]){order:0}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-share]{display:flex;flex-wrap:wrap;align-items:center;gap:0 24px}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-share] :is(a,button){display:inline-flex;align-items:center;min-height:44px}
html[data-ft-article-layout-preview="eligible"] [data-ft-layout-static] [data-ft-layout-share] button{padding:0;border:0;background:none;font:inherit;color:inherit;text-decoration:underline;cursor:pointer}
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
 let arm = null;
 try {
  // The consent may have been withdrawn after the decision was stored.
  const consented = JSON.parse(localStorage.getItem(${JSON.stringify(CONSENT_STORAGE_KEY)}) ?? 'null')?.analytics === true;
  const cached = JSON.parse(sessionStorage.getItem(${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY)}) ?? 'null');
  const now = Date.now();
  if (consented && mode !== 'control' && cached?.enabled === true && Number.isFinite(cached.fetchedAt) && Number.isFinite(cached.expiresAt)
      && cached.fetchedAt <= now && now < cached.expiresAt && matchMedia('(width < 640px)').matches) {
   if (cached.variant === 'treatment' || cached.variant === 'control') arm = cached.variant;
  }
 } catch {}
 // Both arms run the same deadline, so a slow page leaves the count in both.
 if (arm && mode === 'prefix') {
  const deadline = ${JSON.stringify(ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE)};
  root.setAttribute(deadline, String(performance.now() + ${ARTICLE_LAYOUT_PREFIX_BUDGET_MS}));
  root.setAttribute(attribute, arm === 'treatment' ? 'pending' : 'control');
  setTimeout(() => {
   if (root.getAttribute(attribute) === 'pending') root.setAttribute(attribute, 'control');
   root.removeAttribute(deadline);
  }, ${ARTICLE_LAYOUT_PREFIX_BUDGET_MS});
  return;
 }
 if (arm) {
  if (arm === 'treatment') root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_APPLIED_ATTRIBUTE)}, ${JSON.stringify(ARTICLE_LAYOUT_VERSION)});
  root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_ARM_ATTRIBUTE)}, arm);
 }
 root.setAttribute(attribute, arm === 'treatment' ? 'eligible' : 'control');
})();
</script>`;
}

export function renderArticleLayoutPrefixCommit(): string {
 return `<template ${ARTICLE_LAYOUT_SUMMARY_ORIGIN_ATTRIBUTE}="${ARTICLE_LAYOUT_VERSION}"></template><script data-ft-layout-prefix-commit>
(() => {
 const root = document.documentElement;
 const attribute = ${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)};
 const deadline = ${JSON.stringify(ARTICLE_LAYOUT_DEADLINE_ATTRIBUTE)};
 const assignedControl = root.getAttribute(attribute) === 'control' && root.hasAttribute(deadline);
 if (root.getAttribute(attribute) !== 'pending' && !assignedControl) return;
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
 if (assignedControl) {
  root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_ARM_ATTRIBUTE)}, 'control');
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
 root.setAttribute(${JSON.stringify(ARTICLE_LAYOUT_ARM_ATTRIBUTE)}, 'treatment');
 root.setAttribute(attribute, 'eligible');
 root.removeAttribute(deadline);
})();
</script>`;
}
