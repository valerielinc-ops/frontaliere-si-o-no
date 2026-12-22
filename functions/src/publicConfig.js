/**
 * publicConfig.js — the browser-safe allowlist of Remote Config parameters.
 *
 * The Firebase client SDK's `fetchAndActivate` downloads the ENTIRE Remote
 * Config template into every visitor's browser (readable in IndexedDB), which
 * leaked all server secrets (ESP keys, AdSense/GSC tokens, AI provider keys…).
 * Instead the client now fetches ONLY this allowlist via `getPublicConfig`
 * (functions/index.js), read server-side. Everything not listed here never
 * reaches the browser — default-deny, so a new RC secret can't leak by accident.
 *
 * Keys tagged PHASE-2 are still read by client code (chatbot, exchange rates,
 * feedback issue creation) and stay until those calls are proxied server-side;
 * removing them from this list is what finishes de-secreting the browser.
 */

import { getArticleLayoutConfigValue, getRemoteConfigValue } from './remoteConfigSecrets.js';
import { PUBLIC_CONFIG_KEYS } from './publicConfigKeys.js';

export { PUBLIC_CONFIG_KEYS };

const ARTICLE_LAYOUT_KEY = 'ARTICLE_DETAIL_LAYOUT_ENABLED';
const ARTICLE_LAYOUT_FETCHED_AT_HEADER = 'X-Article-Layout-Config-Fetched-At';

/** Keep the body restricted to the allowlist. An error returns the existing fail-open response. */
export async function servePublicConfig(_req, res) {
  let articleLayoutFetchedAt;
  let values;
  try {
    const entries = await Promise.all(PUBLIC_CONFIG_KEYS.map(async (key) => {
      if (key !== ARTICLE_LAYOUT_KEY) return [key, await getRemoteConfigValue(key)];
      const { value, fetchedAt } = await getArticleLayoutConfigValue();
      articleLayoutFetchedAt = fetchedAt;
      return [key, value];
    }));
    values = Object.fromEntries(entries.filter(([, value]) => value !== ''));
  } catch (error) {
    console.error('[getPublicConfig]', error instanceof Error ? error.message : String(error));
    res.set('Cache-Control', 'no-store');
    res.status(200).json({});
    return;
  }
  res.set('Cache-Control', 'public, max-age=300, s-maxage=300');
  if (articleLayoutFetchedAt !== undefined) {
    res.set(ARTICLE_LAYOUT_FETCHED_AT_HEADER, String(articleLayoutFetchedAt));
    res.set('Access-Control-Expose-Headers', ARTICLE_LAYOUT_FETCHED_AT_HEADER);
  }
  res.status(200).json(values);
}
