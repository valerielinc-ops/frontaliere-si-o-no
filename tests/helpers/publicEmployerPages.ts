/** A reader over invented pages: a number stands for the HTTP status of a failed page. */
export function pagesReader(pages: Record<string, string | number | { body: string; headers?: Record<string, string>; url?: string }>) {
  return async (url: string) => {
    const page = pages[url] ?? 404;
    if (typeof page === 'number') {
      throw Object.assign(new Error(`Source page unavailable (${page}): ${url}`), { status: page });
    }
    const { body, headers, url: finalUrl } = typeof page === 'string' ? { body: page, headers: undefined, url: undefined } : page;
    return { ok: true, status: 200, url: finalUrl ?? url, body, headers };
  };
}

export const SAMPLE_BODY = 'Du bearbeitest erfundene Dossiers, pflegst die Musterdatenbank und arbeitest mit einem kleinen Team an Beispielprojekten.';

export function jobPostingPage(posting: Record<string, unknown>) {
  const data = { '@context': 'https://schema.org', '@type': 'JobPosting', description: `<p>${SAMPLE_BODY}</p>`, ...posting };
  return `<html><body><script type="application/ld+json">${JSON.stringify(data)}</script></body></html>`;
}

export const place = (address: Record<string, string>) => ({ '@type': 'Place', address: { '@type': 'PostalAddress', ...address } });
