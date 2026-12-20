import type { TickerArticle } from '../data/news-ticker-data';

export const NEWS_TICKER_PATH = '/news-ticker-live.json';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

function isLocaleMap(value: unknown): value is TickerArticle['title'] {
  return value !== null && typeof value === 'object' &&
    LOCALES.every((locale) => {
      const text = (value as Record<string, unknown>)[locale];
      return typeof text === 'string' && text.trim().length > 0;
    });
}

function isTickerArticle(value: unknown): value is TickerArticle {
  if (value === null || typeof value !== 'object') return false;
  const { id, date, title, slug } = value as Record<string, unknown>;
  return typeof id === 'string' && id.trim().length > 0 &&
    typeof date === 'string' && date.trim().length > 0 &&
    isLocaleMap(title) && isLocaleMap(slug) && title.it !== `blog.article.${id}.title`;
}

export function normalizeNewsTicker(payload: unknown): TickerArticle[] | null {
  const envelope = payload as { schema?: unknown; articles?: unknown } | null | undefined;
  const articles = Array.isArray(payload) ? payload : envelope?.schema === 1 ? envelope.articles : null;
  return Array.isArray(articles) && articles.length > 0 && articles.every(isTickerArticle)
    ? articles
    : null;
}
