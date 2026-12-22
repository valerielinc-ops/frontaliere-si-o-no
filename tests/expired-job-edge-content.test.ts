import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { composeExpiredJobCoreParts } from '../build-plugins/shared/expiredJobCoreHtml';
import { renderExpiredJobEdgeHtml } from '../scripts/lib/expired-job-edge-dataset.mjs';

const TEMPLATE = '<!DOCTYPE html><html><head><title>__FT_EDGE_TITLE__</title>'
  + '<meta name="robots" content="noindex, follow"><meta property="og:title" content="__FT_EDGE_SOCIAL_TITLE__">'
  + '<meta name="description" content="__FT_EDGE_DESCRIPTION__"><meta property="og:description" content="__FT_EDGE_SOCIAL_DESCRIPTION__">'
  + '<link rel="canonical" href="https://frontaliereticino.ch/__FT_EDGE_CANONICAL_PATH__">__FT_EDGE_HREFLANG____FT_EDGE_JSONLD__'
  + '<script>window.__EXPIRED_JOB_DATA__=__FT_EDGE_DATA__;</script>__FT_EDGE_AD_SNIPPET__</head><body>__FT_EDGE_BODY__</body></html>';

const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const DESCRIPTION = 'Cerchiamo un magazziniere. Bonus di $& e $$ al mese, turni su tre fasce.';
const core = composeExpiredJobCoreParts({
  locale: 'it', esc, hasRealTitle: true, unknownDetailsHeading: 'Dettagli',
  jobTitle: 'Magazziniere', jobCompany: 'Esempio SA', jobLocation: 'Bellinzona', displayCanton: 'Ticino',
  jobDescription: DESCRIPTION, jobRequirements: ['Patente del carrello'], salaryText: 'CHF 52.000',
  jobContract: 'Fisso', jobSector: 'Logistica', jobDatePosted: '2026-02-01', jobExpiredAt: '2026-03-01',
}).join('\n');

const record = {
  canonicalPath: '/cerca-lavoro-ticino/magazziniere-esempio/',
  slug: 'magazziniere-esempio',
  title: 'Magazziniere',
  employer: 'Esempio SA',
  expiredMessage: 'Offerta scaduta',
  similarActiveJobs: [],
};
const full = { ...record, contentHtml: core, payload: { slug: record.slug, title: record.title, description: DESCRIPTION } };

describe('expired job edge content', () => {
  it('serves the whole description, the requirements and the recorded facts', () => {
    const html = renderExpiredJobEdgeHtml(TEMPLATE, full, 'it') as string;
    expect(html).toContain('Bonus di $&amp; e $$ al mese');
    expect(html).toContain('Patente del carrello');
    expect(html).toContain('<strong>Stipendio:</strong> CHF 52.000');
    expect(html.indexOf('ft-expired-description')).toBeLessThan(html.indexOf('ft-expired-details'));
    expect(html).toContain(`"description":"Cerchiamo un magazziniere. Bonus di $& e $$ al mese`);
  });

  it('renders a record without content as before', () => {
    const html = renderExpiredJobEdgeHtml(TEMPLATE, record, 'it') as string;
    expect(html).not.toContain('ft-expired-description');
    expect(html).toContain('"company":"Esempio SA"');
  });

  it('is what the build writes for a requested section', () => {
    const plugin = fs.readFileSync(new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url), 'utf8');
    expect(plugin).toContain("{ contentHtml: composeExpiredCore().join('\\n'), payload: expiredDataObj }");
    expect(plugin).toContain('staticBodyParts.push(...composeExpiredCore());');
  });
});
