/**
 * Read endpoint for the published article-corpus JSON API.
 *
 * Node scripts, the browser bundle and Vite build plugins share this default.
 * The Cloudflare Worker is standalone and its matching value is tested.
 * Corpus repository and Pages publisher identity live in corpus-identity.json.
 */
export const DEFAULT_ARTICLES_API_BASE = 'https://cdn.frontaliereticino.ch/edge/articles-api';
