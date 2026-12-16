// Fixture inventate per i test della copia residenziale di alten: nessuna
// pagina reale, nessun dato di recruiter.
export const FIXTURE_LISTING_URL = 'https://www.alten.ch/career/jobs/';

export function listingHtml(rows: Array<{ id: number; title: string; location: string }>): string {
  const cards = rows.map((row) => `
    <div class="wp-block-webfactory-card">
      <div class="card-inner row offer-item offer-list-item">
        <a class="card-title" href="https://www.alten.ch/jobs/${row.id}-fixture-${row.id}/"><b>${row.title}</b></a>
        <div class="card-location"><span class="location-list">${row.location}</span></div>
        <div class="card-date"><span class="mx-2">03/12/2026</span></div>
      </div>
    </div>`).join('\n');
  return `<!doctype html><html><head><title>Jobs - ALTEN Switzerland</title></head><body>${cards}</body></html>`;
}

export function detailHtml(id: number, title: string, location: string): string {
  return `<!doctype html><html><head><title>${title} - ALTEN Switzerland</title></head><body>
    <div class="wp-block-jobboard-offer">
      <h1>${title}</h1>
      <div class="wp-block-jobboard-offer-meta"><div class="block--inner" title="tasks"><span>
        <div><strong>Location:</strong> ${location}</div>
        <div><strong>Contract:</strong> Permanent contract</div>
        <p>Invented description for fixture ${id}: build and operate an invented platform.</p>
      </span></div></div>
      <a href="https://www.alten.ch/jobs/${id}-fixture-${id}/apply">APPLY</a>
    </div></body></html>`;
}

export const CHALLENGE_HTML = '<!doctype html><html><head><title>Nur einen Moment…</title></head><body><script src="https://challenges.cloudflare.com/x.js"></script></body></html>';

export const FIXTURE_ROWS = [
  { id: 901, title: 'Cloud Engineer Fixture', location: 'Ticino' },
  { id: 902, title: 'Platform Engineer Fixture', location: 'Geneva' },
  { id: 903, title: 'Paris Only Fixture', location: 'Paris, France' },
];

export function fixturePages() {
  return [
    { kind: 'listing', url: FIXTURE_LISTING_URL, status: 200, title: 'Jobs - ALTEN Switzerland', html: listingHtml(FIXTURE_ROWS) },
    { kind: 'detail', url: 'https://www.alten.ch/jobs/901-fixture-901/', status: 200, title: 'Cloud Engineer Fixture - ALTEN Switzerland', html: detailHtml(901, 'Cloud Engineer Fixture', 'Ticino') },
    { kind: 'detail', url: 'https://www.alten.ch/jobs/902-fixture-902/', status: 200, title: 'Platform Engineer Fixture - ALTEN Switzerland', html: detailHtml(902, 'Platform Engineer Fixture', 'Geneva') },
  ];
}
