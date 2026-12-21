/**
 * Swiss Medical Network crawler parser tests
 *
 * Tests parseSwissMedicalJobs(), parseSmartRecruiterLinks(),
 * isTicinoLocation(), and inferCity() using HTML fixtures.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  parseSwissMedicalJobs,
  parseSmartRecruiterLinks,
  parseSmartRecruiterDetail,
  getClinicAddress,
  isTicinoLocation,
  inferCity,
  normalizeSpace,
  slugify,
  TICINO_CLINICS,
  CLINIC_ADDRESSES,
} from '@/scripts/lib/swiss-medical-network-job-parser.mjs';
import {
  buildJobFromPublicDetail,
  isDedicatedClinicOwnedPosting,
  mergeSwissMedicalNetworkCompanyJobs,
} from '@/scripts/update-swiss-medical-network-jobs.mjs';

describe('Swiss Medical Network umbrella ownership', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

  const storedJob = (id: string, companyKey = 'swiss-medical-network') => ({
    company: 'Swiss Medical Network',
    companyKey,
    url: `https://jobs.smartrecruiters.com/SwissMedicalNetwork1/${id}-role`,
    title: `Stored posting ${id}`,
    crawledAt: daysAgo(1),
  });

  const obachPosting = {
    id: '744000146478439',
    location: 'Solothurn',
    hospital: 'Privatklinik Obach',
  };

  it('excludes Obach postings even before the dedicated slice contains the id', () => {
    expect(isDedicatedClinicOwnedPosting(obachPosting)).toBe(true);
  });

  it('excludes Villa im Park PKV postings before the dedicated slice contains the id', () => {
    expect(isDedicatedClinicOwnedPosting({
      id: '744000124593045',
      location: 'Rothrist',
      hospital: 'Privatklinik Villa im Park',
    })).toBe(true);
  });

  it('does not infer clinic ownership from a stored posting id', () => {
    const networkPosting = {
      id: '744000100000000',
      hospital: 'Swiss Medical Network',
      location: 'Genolier',
    };
    expect(isDedicatedClinicOwnedPosting(networkPosting, new Set(['744000100000000']))).toBe(false);
  });

  it('applies every dedicated clinic matcher before any slice snapshot exists', () => {
    const clinicHospitalLabels = [
      ['Clinique de Genolier', 'Genolier'],
      ['Clinique de Montchoisi', 'Lausanne'],
      ['Clinique de Valère', 'Sion'],
      ['Clinique Générale-Beaulieu', 'Genève'],
      ['Clinique Générale Ste-Anne', 'Fribourg'],
      ['Hôpital de Moutier', 'Moutier'],
      ['Privatklinik Siloah', 'Gümligen'],
      ['Privatklinik Bethanien', 'Zürich'],
      ['Privatklinik Obach', 'Solothurn'],
    ];
    for (const [hospital, city] of clinicHospitalLabels) {
      expect(isDedicatedClinicOwnedPosting({
        id: `posting-${hospital}`,
        hospital,
        location: city,
      }), hospital).toBe(true);
    }
  });

  it('respects city-scoped shared departments from dedicated clinic matchers', () => {
    const reseauPosting = (city: string) => ({
      id: `reseau-${city}`,
      hospital: "Réseau de l'Arc",
      location: city,
    });
    expect(isDedicatedClinicOwnedPosting(reseauPosting('Moutier'))).toBe(true);
    expect(isDedicatedClinicOwnedPosting(reseauPosting('Saint-Imier'))).toBe(false);
  });

  it('keeps stored jobs on the first complete global-zero census under the existing miss grace', () => {
    const existing = [storedJob('744000100000001'), storedJob('744000100000002', 'privatklinik-obach')];
    const merged = mergeSwissMedicalNetworkCompanyJobs(existing, [], {
      total: 0,
      pageCount: 1,
      cards: [],
    });

    expect(merged).toHaveLength(existing.length);
    expect(merged.map(({ url }) => url)).toEqual(existing.map(({ url }) => url));
    expect(merged.every((job) => job.crawlerMissStreak === 1)).toBe(true);
  });

  it('keeps prior jobs when a complete board has only another clinic’s postings', () => {
    const existing = [storedJob('744000100000001'), storedJob('744000100000002', 'privatklinik-obach')];
    const otherClinicCard = {
      id: '744000100000003',
      hospital: 'Privatklinik Bethanien',
      location: 'Zürich',
    };
    expect(isDedicatedClinicOwnedPosting(otherClinicCard)).toBe(true);

    const merged = mergeSwissMedicalNetworkCompanyJobs(existing, [], {
      total: 1,
      pageCount: 1,
      cards: [otherClinicCard],
    });

    expect(merged.map(({ url }) => url)).toEqual(existing.map(({ url }) => url));
  });

  it('removes only explicitly excluded identities instead of applying miss grace to them', () => {
    const rejected = 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/12345678-rejected/';
    const retained = 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/87654321-unobserved/';
    const merged = mergeSwissMedicalNetworkCompanyJobs(
      [{ url: rejected }, { url: retained }],
      [],
      { total: 2 },
      [rejected.replace('rejected', 'new-slug')],
    );
    expect(merged.map(({ url }) => url)).toEqual([retained]);
  });

  it('keeps the configured umbrella seed on the permitted unfiltered public board', () => {
    const adapter = JSON.parse(readFileSync(
      new URL('../data/jobs-crawler-adapters/adapters/swiss-medical-network.json', import.meta.url),
      'utf8',
    ));
    expect(adapter.seedUrls).toEqual(['https://www.swissmedical.net/de/karriere/stellenangebote']);
    expect(JSON.stringify(adapter)).not.toMatch(/api\.smartrecruiters\.com|\?clinic=/i);
  });

  it('verifies the complete census and every linked detail before adapter or slice writes', () => {
    const source = readFileSync(new URL('../scripts/update-swiss-medical-network-jobs.mjs', import.meta.url), 'utf8');
    const main = source.slice(source.indexOf('async function main()'));
    const censusRead = main.indexOf('await fetchCompleteSwissMedicalNetworkBoardCensus()');
    const detailRead = main.indexOf('await fetchSwissMedicalNetworkPublicDetails(postings, COMPANY_KEY)');
    const adapterWrite = main.indexOf('updateAdapterConfig();');
    const snapshotWrite = main.indexOf('await mergeJobs(discoveredJobs, census, excludedVacancyUrls);');
    const crawlerSliceWrite = main.indexOf('writeJobsCrawlerSlice(COMPANY_KEY, companyJobs);');
    expect(censusRead).toBeGreaterThanOrEqual(0);
    expect(detailRead).toBeGreaterThan(censusRead);
    expect(adapterWrite).toBeGreaterThan(detailRead);
    expect(snapshotWrite).toBeGreaterThan(adapterWrite);
    expect(crawlerSliceWrite).toBeGreaterThan(snapshotWrite);
    expect(source).not.toContain('cleanStoredJobsOnSoftExit');
  });
});

// ─── Fixture: Ticino job listings with SmartRecruiters links ──────────────────

const FIXTURE_TICINO_JOBS = `
<html><body>
<div class="job-offers">
  <div class="job-card">
    <h3>Medico Ospedaliero</h3>
    <p>Clinica Sant'Anna, Sorengo</p>
    <p>Tasso di occupazione: 100%</p>
    <p>Inizio: Da subito o da convenire</p>
    <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/medico-ospedaliero-sorengo">Candidarsi</a>
  </div>
  <div class="job-card">
    <h3>Infermiere/a di Sala Operatoria</h3>
    <p>Clinica Ars Medica, Gravesano</p>
    <p>Tasso di occupazione: 80-100%</p>
    <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/infermiere-sala-operatoria">Candidarsi</a>
  </div>
</div>
</body></html>
`;

// ─── Fixture: Mixed locations (Ticino + non-Ticino) ───────────────────────────

const FIXTURE_MIXED = `
<html><body>
<div class="job-card">
  <h3>Physiothérapeute</h3>
  <p>Clinique de Genolier, Genolier</p>
  <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/physio-genolier">Apply</a>
</div>
<div class="job-card">
  <h3>Assistente di Cura</h3>
  <p>Clinica Moncucco, Lugano</p>
  <p>100%</p>
  <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/assistente-cura-lugano">Candidarsi</a>
</div>
</body></html>
`;

// ─── Fixture: No SmartRecruiters links ────────────────────────────────────────

const FIXTURE_NO_SR = `
<html><body>
<h1>Career Opportunities</h1>
<p>No positions currently available in this region.</p>
</body></html>
`;

// ─── parseSwissMedicalJobs tests ──────────────────────────────────────────────

describe('parseSwissMedicalJobs — Ticino jobs', () => {
  it('finds Ticino jobs', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_TICINO_JOBS);
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it('extracts at least one correct title', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_TICINO_JOBS);
    const titles = jobs.map((j) => j.title);
    expect(titles.some((t) => t.includes('Medico') || t.includes('Infermiere'))).toBe(true);
  });

  it('extracts SmartRecruiters URLs', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_TICINO_JOBS);
    for (const job of jobs) {
      expect(job.applyUrl).toContain('smartrecruiters.com');
    }
  });

  it('infers Ticino cities', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_TICINO_JOBS);
    const validCities = ['Sorengo', 'Gravesano', 'Lugano', 'Bellinzona', 'Locarno', 'Mendrisio', 'Acquarossa'];
    for (const job of jobs) {
      expect(validCities).toContain(job.city);
    }
  });

  it('assigns sequential idx', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_TICINO_JOBS);
    if (jobs.length >= 1) expect(jobs[0].idx).toBe(1);
    if (jobs.length >= 2) expect(jobs[1].idx).toBe(2);
  });
});

describe('parseSwissMedicalJobs — mixed locations', () => {
  it('filters out non-Ticino jobs', () => {
    const jobs = parseSwissMedicalJobs(FIXTURE_MIXED);
    // Should find the Lugano job but not the Genolier job
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    const cities = jobs.map((j) => j.city);
    expect(cities).toContain('Lugano');
    expect(cities).not.toContain('Genolier');
  });
});

describe('parseSwissMedicalJobs — guards', () => {
  it('returns empty for empty input', () => {
    expect(parseSwissMedicalJobs('')).toHaveLength(0);
  });

  it('returns empty when no SmartRecruiters links', () => {
    expect(parseSwissMedicalJobs(FIXTURE_NO_SR)).toHaveLength(0);
  });

  it('handles null/undefined', () => {
    expect(parseSwissMedicalJobs(null as any)).toHaveLength(0);
  });
});

// ─── parseSmartRecruiterLinks tests ───────────────────────────────────────────

describe('parseSmartRecruiterLinks', () => {
  it('extracts all SmartRecruiters URLs', () => {
    const links = parseSmartRecruiterLinks(FIXTURE_TICINO_JOBS);
    expect(links).toHaveLength(2);
    expect(links[0]).toContain('smartrecruiters.com/SwissMedicalNetwork');
  });

  it('returns empty for no links', () => {
    expect(parseSmartRecruiterLinks(FIXTURE_NO_SR)).toHaveLength(0);
  });

  it('deduplicates URLs', () => {
    const html = `
      <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/same-job">Apply</a>
      <a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/same-job">Apply again</a>
    `;
    const links = parseSmartRecruiterLinks(html);
    expect(links).toHaveLength(1);
  });
});

// ─── isTicinoLocation tests ───────────────────────────────────────────────────

describe('isTicinoLocation', () => {
  it('returns true for Sorengo', () => { expect(isTicinoLocation('Sorengo')).toBe(true); });
  it('returns true for Lugano', () => { expect(isTicinoLocation('Lugano')).toBe(true); });
  it('returns true for Clinica Sant\'Anna', () => { expect(isTicinoLocation('Clinica Sant\'Anna')).toBe(true); });
  // Cathedral 2026-05-10: Genolier (VD) and Zurich (ZH) are now target cantons — updated to true.
  it('returns false for Genolier', () => { expect(isTicinoLocation('Genolier')).toBe(true); });
  it('returns false for Zurich', () => { expect(isTicinoLocation('Zurich')).toBe(true); });
});

// ─── inferCity tests ──────────────────────────────────────────────────────────

describe('inferCity', () => {
  it('infers Sorengo from Clinica Sant\'Anna', () => { expect(inferCity('Clinica Sant\'Anna')).toBe('Sorengo'); });
  it('infers Gravesano from Ars Medica', () => { expect(inferCity('Clinica Ars Medica')).toBe('Gravesano'); });
  it('infers Lugano from Moncucco', () => { expect(inferCity('Clinica Moncucco')).toBe('Lugano'); });
  it('defaults to Lugano for unknown Ticino text', () => { expect(inferCity('some unknown clinic')).toBe('Lugano'); });
});

// ─── getClinicAddress tests ──────────────────────────────────────────────────

describe('getClinicAddress', () => {
  it('returns correct address for Clinica Sant\'Anna', () => {
    const addr = getClinicAddress('Clinica Sant\'Anna', 'Sorengo');
    expect(addr.postalCode).toBe('6924');
    expect(addr.streetAddress).toContain('Sant\'Anna');
  });

  it('returns correct address for Clinica Ars Medica', () => {
    const addr = getClinicAddress('Clinica Ars Medica', 'Gravesano');
    expect(addr.postalCode).toBe('6929');
  });

  it('returns correct address for Clinica Moncucco', () => {
    const addr = getClinicAddress('Clinica Moncucco', 'Lugano');
    expect(addr.postalCode).toBe('6900');
  });

  it('falls back by city when clinic name is unknown', () => {
    const addr = getClinicAddress('Unknown Clinic', 'Sorengo');
    expect(addr.postalCode).toBe('6924');
  });

  it('defaults to Lugano HQ for unknown clinic and city', () => {
    const addr = getClinicAddress('Unknown', 'Unknown');
    expect(addr.postalCode).toBe('6900');
  });
});

// ─── parseSmartRecruiterDetail tests ─────────────────────────────────────────

describe('parseSmartRecruiterDetail', () => {
  const SR_DETAIL = `
<html><body>
<main>
  <h1>Medico Ospedaliero</h1>
  <div class="job-description">
    <p>Swiss Medical Network, il principale gruppo sanitario privato in Svizzera, cerca un Medico Ospedaliero
       per la Clinica Sant'Anna a Sorengo, Cantone Ticino. La posizione prevede responsabilità cliniche
       nella gestione dei pazienti ricoverati, collaborazione con specialisti di diverse discipline,
       partecipazione alla formazione dei medici assistenti e contributo allo sviluppo dei protocolli clinici.</p>
    <h2>Requisiti</h2>
    <ul>
      <li>Laurea in Medicina con specializzazione completata</li>
      <li>Riconoscimento MEBEKO per diplomi esteri</li>
      <li>Ottima conoscenza della lingua italiana (minimo B2)</li>
      <li>Esperienza clinica di almeno 3 anni</li>
      <li>Ottime capacità relazionali e di lavoro in team</li>
    </ul>
    <h2>Offriamo</h2>
    <p>Ambiente di lavoro stimolante in un gruppo in costante crescita, condizioni contrattuali
       allineate ai CCL EOC, e opportunità di sviluppo professionale continuo.</p>
  </div>
</main>
</body></html>`;

  it('extracts title from h1', () => {
    const result = parseSmartRecruiterDetail(SR_DETAIL);
    expect(result.title).toBe('Medico Ospedaliero');
  });

  it('extracts rich description with >50 words', () => {
    const result = parseSmartRecruiterDetail(SR_DETAIL);
    const wordCount = result.description.split(/\s+/).length;
    expect(wordCount).toBeGreaterThanOrEqual(50);
  });

  it('returns empty for null input', () => {
    const result = parseSmartRecruiterDetail('');
    expect(result.title).toBe('');
    expect(result.description).toBe('');
  });
});

describe('buildJobFromPublicDetail — the source text and details, never substitute data', () => {
  const posting = {
    id: '744000152145969',
    publicUrl: 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/744000152145969-instrumentiste',
    title: 'TSO ou instrumentiste au bloc opératoire',
    datePosted: new Date(Date.now() - 7 * 86400000).toISOString(),
    employmentType: 'FULL_TIME',
    hiringOrganizationName: 'Swiss Medical Network',
    addressLocality: 'Genolier',
    addressRegion: 'VD',
    postalCode: '1272',
    streetAddress: 'Route du Muids 3',
  };
  // A real 18-word posting (minimized from the SmartRecruiters detail of the
  // stored job 744000152145969): the runner used to replace every text under
  // 50 words with "Open position: … at Swiss Medical Network …".
  const SHORT_POSTING = '• Préparation et instrumentation de toutes les opérations pratiquées dans les différentes spécialités\n\n• Réception et retour du matériel en prêt';

  it('keeps a short real posting, keyed by its language', () => {
    const job = buildJobFromPublicDetail({ ...posting, description: SHORT_POSTING });
    expect(job.description).toBe(SHORT_POSTING);
    expect(job.sourceLang).toBe('fr');
    expect(job.descriptionByLocale).toEqual({ fr: SHORT_POSTING });
  });

  it('gives a posting without text no description', () => {
    const job = buildJobFromPublicDetail({ ...posting, description: '' });
    expect(job.description).toBe('');
    expect(JSON.stringify(job)).not.toMatch(/Open position:|Posizione aperta:|leading private healthcare group/);
  });
});
