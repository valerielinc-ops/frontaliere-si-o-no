import { readFileSync } from 'node:fs';
import { GSC_SITE_PROPERTY, GSC_SITE_URL } from './gsc-property.mjs';
import { createJwtAssertion, exchangeAssertionForToken } from './google-service-account-token.mjs';
import { submitIndexNowUrlsStreaming } from './indexnow-submit.mjs';
import { NEW_JOBS_SITEMAP_PATH } from './new-jobs-sitemap.mjs';

const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters';
const sitemapUrl = GSC_SITE_URL + NEW_JOBS_SITEMAP_PATH;

export async function submitNewJobsSitemap(accessToken) {
  try {
    if (!accessToken) {
      const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
      if (!credentialsPath) throw new Error('service account not configured');
      const credentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
      accessToken = await exchangeAssertionForToken(createJwtAssertion(credentials, WEBMASTERS_SCOPE));
    }
    const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE_PROPERTY)}/sitemaps/${encodeURIComponent(sitemapUrl)}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    console.log(`[new-jobs] Search Console sitemaps.submit HTTP ${response.status}: ${sitemapUrl}`);
    return true;
  } catch (error) {
    console.warn(`[new-jobs] Search Console sitemaps.submit failed: ${error.code || error.message}`);
    return false;
  }
}

export function logNewJobsIndexNowResults({ results, remaining }) {
  for (const result of results) {
    if (result.ok) console.log(`[new-jobs] IndexNow: ${result.count} URLs accepted (HTTP ${result.status}, ${result.engine})`);
  }
  if (remaining > 0) console.warn(`[new-jobs] IndexNow: ${remaining} URLs without acceptance`);
}

export async function notifyFastNewJobs(urls) {
  if (urls.length === 0) return;
  await Promise.all([
    submitNewJobsSitemap(),
    submitIndexNowUrlsStreaming(urls, {
      batchSize: 500,
      delayMs: 500,
      deadlineMs: Date.now() + 60_000,
    }).then(logNewJobsIndexNowResults).catch((error) => {
      console.warn(`[new-jobs] IndexNow failed: ${error.message}`);
    }),
  ]);
}
