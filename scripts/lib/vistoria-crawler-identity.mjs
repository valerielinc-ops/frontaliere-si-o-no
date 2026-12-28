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

  const key = normalizeCrawlerKey(job?.company || '');
  const company = String(job?.company || '').trim().toLowerCase();
  const url = String(job?.url || '').trim().toLowerCase();

  return (
    key === expectedKey ||
    key.startsWith(`${expectedKey}-`) ||
    company.includes('vistoria group') ||
    url.includes('vistoria.ch')
  );
}
