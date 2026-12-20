// Bootstrap the site shell before the shared engine is evaluated.
import './articlesSiteShellBootstrap';
import { newsTickerDataPlugin as createNewsTickerDataPlugin } from '../packages/articles/engine/newsTickerDataPlugin';
import { ARTICLES_API_BASE } from '../scripts/lib/articles-api-base.mjs';
import { NEWS_TICKER_PATH, normalizeNewsTicker } from '../services/newsTicker';

export * from '../packages/articles/engine/newsTickerDataPlugin';

export function newsTickerDataPlugin(rootDir: string) {
  return createNewsTickerDataPlugin(rootDir, async () => {
    try {
      const response = await fetch(ARTICLES_API_BASE.replace(/\/$/, '') + NEWS_TICKER_PATH, {
        signal: AbortSignal.timeout(5000),
      });
      const articles = response.ok ? normalizeNewsTicker(await response.json()) : null;
      if (articles) return articles;
    } catch {
      // The bundled snapshot keeps builds working when the corpus API is unavailable.
    }
    console.warn('[news-ticker-data] corpus HTTP ticker unavailable or invalid; using local fallback');
    return null;
  });
}
