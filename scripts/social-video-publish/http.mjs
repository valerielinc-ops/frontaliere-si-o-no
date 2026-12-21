import { isAmbiguousSocialPublishResponse } from '../lib/social-publish-outcome.mjs';

export class VideoApiError extends Error {
  constructor(operation, response) {
    super(`${operation}: risposta API non conclusiva o negativa${response ? ` (HTTP ${response.status})` : ''}`);
    this.status = response?.status ?? null;
    this.ambiguous = !response || response.ok || isAmbiguousSocialPublishResponse(response);
  }
}

export async function apiRequest(fetchImpl, operation, url, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new VideoApiError(operation);
  }
  if (!response.ok) throw new VideoApiError(operation, response);
  return response;
}

export async function apiJson(fetchImpl, operation, url, options) {
  const response = await apiRequest(fetchImpl, operation, url, options);
  const result = await response.json().catch(() => null);
  if (!result || result.error) throw new VideoApiError(operation, response);
  return result;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
