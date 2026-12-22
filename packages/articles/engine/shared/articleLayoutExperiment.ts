export const ARTICLE_DETAIL_LAYOUT_ENABLED = 'ARTICLE_DETAIL_LAYOUT_ENABLED';
export const ARTICLE_LAYOUT_PREVIEW_CACHE_KEY = 'frontaliere.article-layout-preview.v1';
export const ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE = 'data-ft-article-layout-preview';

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

export function renderArticleLayoutPreviewBootstrap(): string {
 return `<script data-ft-article-layout-bootstrap>
(() => {
 const root = document.documentElement;
 const attribute = ${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)};
 if (root.hasAttribute(attribute)) return;
 let candidate = 'control';
 try {
  const cached = JSON.parse(sessionStorage.getItem(${JSON.stringify(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY)}) ?? 'null');
  const now = Date.now();
  if (cached?.enabled === true && Number.isFinite(cached.fetchedAt) && Number.isFinite(cached.expiresAt)
      && cached.fetchedAt <= now && now < cached.expiresAt && matchMedia('(width < 640px)').matches) {
   candidate = 'eligible';
  }
 } catch {}
 root.setAttribute(attribute, candidate);
})();
</script>`;
}
