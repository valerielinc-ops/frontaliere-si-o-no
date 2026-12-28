function normalizeCrawlerKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function isVistoriaCrawlerJobForKey(job, expectedCrawlerKey) {
  const expectedKey = normalizeCrawlerKey(expectedCrawlerKey);
  const companyKey = normalizeCrawlerKey(job?.companyKey || '');

  if (companyKey) {
    return companyKey === expectedKey || companyKey.startsWith(`${expectedKey}-`);
  }

  // These Vistoria crawlers share a company name and host, so an unkeyed row
  // needs its stable crawler-prefixed id before a runner can claim it.
  const id = normalizeCrawlerKey(job?.id || '');
  return id === expectedKey || id.startsWith(`${expectedKey}-`);
}
