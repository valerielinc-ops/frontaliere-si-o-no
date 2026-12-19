import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import { keepStoredSourceBodies } from '../scripts/lib/stored-source-body.mjs';
import { extractStableJobId } from '../scripts/lib/job-match-key.mjs';
import {
  buildIstDescriptionFields,
  classifyIstDetailWalk,
  classifyIstDetailPage,
  dropIstFabricatedText,
  extractIstMicrodata,
  filterPublishableIstStoredJobs,
  fetchIstJobs,
  hasCompleteIstDetailEvidence,
  hasIstSitemapPositiveHint,
  isIstDetailJob,
  markIstFacilityFacetEmptySnapshot,
  markIstSearchEmptySnapshot,
  parseIstFacilityFacetResponse,
  parseCountryCode,
  parseIstSitemapJobUrls,
} from '@/scripts/update-ist-jobs.mjs';

function extractIstMerge(dependencies: Record<string, unknown>) {
  const source = fs.readFileSync(path.resolve('scripts/update-ist-jobs.mjs'), 'utf8');
  const ast = ts.createSourceFile('update-ist-jobs.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = ast.statements.find(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'mergeIstJobs',
  );
  if (!declaration) throw new Error('Missing mergeIstJobs');
  return new Function(
    ...Object.keys(dependencies),
    `return (${declaration.getText(ast)});`,
  )(...Object.values(dependencies)) as (jobs: unknown[]) => Promise<unknown>;
}

describe('IST country-code parsing', () => {
  it('keeps Swiss canton codes Swiss when they are the final location component', () => {
    expect(parseCountryCode('St. Gallen, SG')).toBe('CH');
    expect(parseCountryCode('Fribourg, FR')).toBe('CH');
  });

  it('retains a genuinely foreign final country code', () => {
    expect(parseCountryCode('Como, IT')).toBe('IT');
    expect(parseCountryCode('Zurich, FR')).toBe('FR');
    expect(parseCountryCode('CR')).toBe('CR');
  });
});

describe('IST sitemap discovery', () => {
  it('treats an empty flat sitemap as an authoritative empty snapshot', () => {
    expect(parseIstSitemapJobUrls('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'))
      .toEqual({ urls: [], authoritativeEmptySnapshot: true });
  });

  it('rejects a reachable sitemap whose URL shape no longer matches the parser', () => {
    expect(() => parseIstSitemapJobUrls(
      '<urlset><url><loc>https://jobs.inspirededu.com/careers/teacher</loc></url></urlset>',
    )).toThrow(/contains URL entries but no \/job\//);
  });

  it('extracts job URLs and does not confuse foreign listings with an empty feed', () => {
    expect(parseIstSitemapJobUrls(
      '<urlset>'
      + '<url><loc>https://jobs.inspirededu.com/job/Lugano-Teacher/12345/</loc></url>'
      + '<url><loc>https://jobs.inspirededu.com/job/Milan-Teacher/67890/</loc></url>'
      + '</urlset>',
    )).toEqual({
      urls: [
        'https://jobs.inspirededu.com/job/Lugano-Teacher/12345/',
        'https://jobs.inspirededu.com/job/Milan-Teacher/67890/',
      ],
      authoritativeEmptySnapshot: false,
    });
  });

  it('decodes XML entities in live sitemap job URLs', () => {
    const xml = fs.readFileSync(
      path.join(__dirname, 'fixtures', 'ist', 'inspired-sitemap-xml.xml'),
      'utf8',
    );

    expect(parseIstSitemapJobUrls(xml)).toEqual({
      urls: [
        'https://jobs.inspirededu.com/job/Primary-Teacher-&-Science/12345/',
        "https://jobs.inspirededu.com/job/Head's-PA/67890/",
      ],
      authoritativeEmptySnapshot: false,
    });
  });

  it('recognizes positive IST and Ticino tokens in sitemap paths only', () => {
    expect(hasIstSitemapPositiveHint([
      'https://jobs.inspirededu.com/job/international-school-of-ticino/12345/',
      'https://jobs.inspirededu.com/job/Milan-Teacher/67890/',
    ])).toBe(true);
    expect(hasIstSitemapPositiveHint([
      'https://jobs.inspirededu.com/job/Lugano-Teacher/12345/',
      'https://jobs.inspirededu.com/job/cadempino-admin/67890/',
      'https://jobs.inspirededu.com/job/ist-library/99999/',
    ])).toBe(true);
    expect(hasIstSitemapPositiveHint([
      'https://jobs.inspirededu.com/job/Milan-Teacher/67890/',
      'https://jobs.inspirededu.com/job/listener/99999/',
    ])).toBe(false);
  });
});

describe('IST native facility facet empty proof', () => {
  const noIstPayload = {
    complete: true,
    facets: {
      map: {
        facility: [
          { name: 'International School of Como', count: 1 },
          { name: 'Head Office', count: 32 },
        ],
        location: [
          { name: 'London, GB', count: 32 },
          { name: 'Milan, IT', count: 1 },
        ],
      },
    },
  };

  it('stamps an empty snapshot only when the complete native facet omits IST', () => {
    const parsed = parseIstFacilityFacetResponse(noIstPayload);

    expect(parsed).toMatchObject({
      complete: true,
      facilityCount: 2,
      activeListingCount: 33,
      locationCount: 2,
      hasIstFacility: false,
      hasTicinoLocation: false,
    });

    const snapshot = markIstFacilityFacetEmptySnapshot(noIstPayload);
    expect(isAuthoritativeEmptySnapshot(snapshot)).toBe(true);
    expect(snapshot.authoritativeEmptyEvidence).toContain('School Name facet');
    expect(snapshot.authoritativeEmptyEvidence).toContain('no International School of Ticino entry');
  });

  it('fails closed when nonempty facet maps lack endpoint completeness proof', () => {
    const payloadWithoutCoverageProof = { facets: noIstPayload.facets };

    expect(parseIstFacilityFacetResponse(payloadWithoutCoverageProof)).toMatchObject({ complete: false });
    expect(markIstFacilityFacetEmptySnapshot(payloadWithoutCoverageProof)).toBeNull();
  });

  it('does not stamp zero when the native facet contains IST', () => {
    expect(markIstFacilityFacetEmptySnapshot({
      facets: {
        map: {
          facility: [{ name: 'International School of Ticino', count: 1 }],
          location: [{ name: 'Lugano, CH', count: 1 }],
        },
      },
    })).toBeNull();
  });

  it('does not stamp zero for renamed IST facility names', () => {
    for (const name of [
      'IST Lugano',
      'Inspired Ticino',
      'International School of Ticino - Cadempino',
      'Scuola Internazionale del Ticino',
    ]) {
      expect(markIstFacilityFacetEmptySnapshot({
        facets: {
          map: {
            facility: [{ name, count: 1 }],
            location: [{ name: 'London, GB', count: 1 }],
          },
        },
      }), name).toBeNull();
    }
  });

  it('does not stamp zero when a neutral facility has a Ticino location', () => {
    expect(markIstFacilityFacetEmptySnapshot({
      facets: {
        map: {
          facility: [{ name: 'Head Office', count: 1 }],
          location: [{ name: 'Lugano, Ticino', count: 1 }],
        },
      },
    })).toBeNull();
  });

  it('keeps a missing location facet fail-closed', () => {
    const payload = {
      facets: {
        map: {
          facility: [{ name: 'Head Office', count: 1 }],
        },
      },
    };

    expect(parseIstFacilityFacetResponse(payload)).toMatchObject({ complete: false });
    expect(markIstFacilityFacetEmptySnapshot(payload)).toBeNull();
  });

  it('does not authorize a later facet page even when its rows are valid', () => {
    const payload = {
      page: 2,
      total: 89,
      facets: {
        map: {
          facility: [{ name: 'Other', count: 1 }],
          location: [{ name: 'Zurich', count: 1 }],
        },
      },
    };

    expect(parseIstFacilityFacetResponse(payload)).toMatchObject({ complete: false });
    expect(markIstFacilityFacetEmptySnapshot(payload)).toBeNull();
  });

  it('keeps malformed or empty facet responses fail-closed', () => {
    expect(markIstFacilityFacetEmptySnapshot({ facets: { map: {} } })).toBeNull();
    expect(markIstFacilityFacetEmptySnapshot({
      facets: { map: { facility: [{ name: 'Head Office' }] } },
    })).toBeNull();
    expect(markIstFacilityFacetEmptySnapshot({
      facets: { map: { facility: [] } },
    })).toBeNull();
    expect(markIstFacilityFacetEmptySnapshot({
      facets: {
        map: {
          facility: [{ name: 'Head Office', count: 1 }],
          location: [{ name: 'London, GB' }],
        },
      },
    })).toBeNull();
  });
});

describe('IST detail extraction', () => {
  it('accepts reordered and single-quoted SuccessFactors attributes', () => {
    const html = `
      <meta content="2026-09-25" itemprop='datePosted'>
      <meta content='Inspired Education' itemprop = "hiringOrganization">
      <span data-careersite-propertyid = 'title'>Primary Teacher</span>
      <div data-careersite-propertyid='location'><span>Lugano, CH</span></div>
      <div data-careersite-propertyid='description'><p>Teach a primary class.</p><p>Work with families.</p></div>
    `;

    expect(extractIstMicrodata(html)).toEqual(expect.objectContaining({
      title: 'Primary Teacher',
      location: 'Lugano, CH',
      datePosted: '2026-09-25',
      hiringOrganization: 'Inspired Education',
      description: 'Teach a primary class.\nWork with families.',
    }));
  });

  it('uses the detail heading when a portal skin omits structured title fields', () => {
    const html = `
      <meta property='og:title' content='Receptionist Job Details | Inspired Education'>
      <h1><span>Receptionist</span></h1>
      <span itemprop='streetAddress'>London, GB</span>
      <meta itemprop='hiringOrganization' content='Inspired Education'>
    `;

    expect(extractIstMicrodata(html)).toEqual(expect.objectContaining({
      title: 'Receptionist',
      location: 'London, GB',
      hiringOrganization: 'Inspired Education',
    }));
  });

  it('composes the native locality when location contains only the country marker', () => {
    const html = `
      <h1 data-job-field="title">Primary Teacher</h1>
      <div data-job-field="location">CH</div>
      <div data-job-field="city">Lugano</div>
      <div data-job-field="country">CH</div>
      <div data-job-field="hiringOrganization">Inspired Education</div>
      <div data-job-field="facility">International School of Ticino</div>
    `;

    expect(extractIstMicrodata(html)).toEqual(expect.objectContaining({
      title: 'Primary Teacher',
      location: 'Lugano, CH',
    }));

    expect(classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Teacher/12345/',
      status: 200,
      html,
    })).toMatchObject({
      outcome: 'classified',
      isIst: true,
      detail: { location: 'Lugano, CH' },
    });
  });
});

describe('IST empty-source proof', () => {
  it('accepts a complete global detail walk with no IST jobs as authoritative empty', () => {
    expect(hasCompleteIstDetailEvidence({
      title: 'Teacher',
      location: 'London, GB',
      hiringOrganization: 'Inspired Education',
    })).toBe(true);
    expect(classifyIstDetailWalk({
      discoveredCount: 301,
      parsedCount: 0,
      completeDetailCount: 301,
    })).toEqual({ authoritativeEmptySnapshot: true, lastFetchOutcome: 'filtered_empty' });
  });

  it('does not certify an empty source when a Swiss detail lacks tenant evidence', () => {
    expect(hasCompleteIstDetailEvidence({
      title: 'Teacher',
      location: 'Lugano, CH',
      hiringOrganization: 'Inspired Education',
    })).toBe(false);
    expect(classifyIstDetailWalk({
      discoveredCount: 301,
      parsedCount: 0,
      completeDetailCount: 300,
    })).toEqual({ authoritativeEmptySnapshot: false, lastFetchOutcome: 'selector_miss' });
  });

  it('does not certify a Swiss country-only detail without a resolved canton', () => {
    expect(hasCompleteIstDetailEvidence({
      title: 'Teacher',
      location: 'Switzerland',
      company: 'International School of Ticino',
      tenant: 'International School of Ticino',
    })).toBe(false);
  });

  it('does not certify a foreign detail when tenant identity fields are missing', () => {
    expect(hasCompleteIstDetailEvidence({
      title: 'Teacher',
      location: 'Milan, IT',
    })).toBe(false);
  });

  it('keeps an unrecognized country-like suffix fail-closed', () => {
    expect(hasCompleteIstDetailEvidence({
      title: 'Teacher',
      location: 'Lugano, ZZ',
      company: 'International School of Ticino',
      tenant: 'International School of Ticino',
    })).toBe(false);
  });

  it('keeps a partially classified detail walk fail-closed even with parsed jobs', () => {
    expect(classifyIstDetailWalk({
      discoveredCount: 2,
      parsedCount: 1,
      completeDetailCount: 1,
    })).toEqual({ authoritativeEmptySnapshot: false, lastFetchOutcome: 'selector_miss' });
  });
});

describe('IST detail response classification', () => {
  const detailUrl = 'https://jobs.inspirededu.com/job/Teacher/12345/';

  it('classifies the generic Swiss Inspired role with native detail evidence', () => {
    const sourceUrl = 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440257/';
    const result = classifyIstDetailPage({
      sourceUrl,
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">German Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            An Inspired Education Group school in Central/Western Europe is seeking a German Teacher for an IB World School.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: true,
      detail: { sourceUrl },
    });
  });

  it('does not treat generic role-summary prose as another campus identity', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440258/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">German Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            ROLE SUMMARY: This is an Inspired Education Group school in Lugano. This is an IB World School.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: true,
    });
  });

  it('does not treat first-person Inspired boilerplate as another campus identity', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440259/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">German Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            ROLE SUMMARY: Our Inspired Education Group school in Lugano. This is an IB World School.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: true,
    });
  });

  it('classifies first-person Inspired boilerplate without an IB marker', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440260/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">German Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            ROLE SUMMARY: Our Inspired Education Group school in Lugano.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: true,
    });
  });

  it('classifies a Lugano role whose role summary names International School of Ticino itself', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Mathematics-Teacher/1378343857/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Mathematics Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            Inspired Education is a global group of premium schools with a portfolio of schools across several continents.
            ROLE SUMMARY: For International School of Ticino, we seek a Mathematics Teacher to join the secondary team.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: true,
    });
  });

  it('tolerates spacing and a possessive after the school name in the role summary', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Mathematics-Teacher/1378343858/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Mathematics Teacher</h1>
          <div data-job-field="location">Cadempino, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            Inspired Education is a global group of premium schools with a portfolio of schools across several continents.
            ROLE  SUMMARY :  For  International School of Ticino’s secondary department, we seek a Mathematics Teacher.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({ outcome: 'classified', isIst: true });
  });

  it('does not attribute a Lugano role naming a different Inspired school to International School of Ticino', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Mathematics-Teacher/1378343859/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Mathematics Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            Inspired Education is a global group of premium schools with a portfolio of schools across several continents.
            ROLE SUMMARY: For Lakeside Meadow International School, we seek a Mathematics Teacher.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({ isIst: false });
  });

  it('does not accept the school name for a Swiss role outside the Lugano area', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Montreux-Mathematics-Teacher/1378343860/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Mathematics Teacher</h1>
          <div data-job-field="location">Montreux, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            Inspired Education is a global group of premium schools with a portfolio of schools across several continents.
            ROLE SUMMARY: For International School of Ticino, we seek a Mathematics Teacher.
          </div>
        </article>
      `,
    });

    expect(result).not.toMatchObject({ isIst: true });
  });

  it('classifies a Swiss role whose role summary explicitly names another Inspired school', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Montreux-Specialist-Teacher-Humanities/1375742257/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Specialist Teacher - Humanities</h1>
          <div data-job-field="location">Montreux, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            ROLE SUMMARY: St. George's International School in Clarens, Switzerland, seeks a Humanities Teacher.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      evidence: 'native-detail-fields',
      isIst: false,
    });
  });

  it('keeps generic group prose without a named role-summary school fail-closed', () => {
    const result = classifyIstDetailPage({
      sourceUrl: 'https://jobs.inspirededu.com/job/Montreux-Teacher/1375742258/',
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Teacher</h1>
          <div data-job-field="location">Montreux, CH</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-careersite-propertyid="description">
            Inspired schools form an international family of schools across the globe.
          </div>
        </article>
      `,
    });

    expect(result).toMatchObject({ outcome: 'incomplete', evidence: 'unknown-template' });
  });

  it('treats HTTP 410 as proof that the sitemap entry is no longer active', () => {
    expect(classifyIstDetailPage({ sourceUrl: detailUrl, status: 410 }))
      .toMatchObject({ outcome: 'removed', evidence: 'http-410' });
  });

  it('treats HTTP 404 as proof that the sitemap entry is no longer active', () => {
    expect(classifyIstDetailPage({ sourceUrl: detailUrl, status: 404 }))
      .toMatchObject({ outcome: 'removed', evidence: 'http-404' });
  });

  it('classifies an active detail after a redirect to a careers path', () => {
    const result = classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      finalUrl: 'https://jobs.inspirededu.com/careers/teacher/1',
      redirects: [{ status: 302, to: 'https://jobs.inspirededu.com/careers/teacher/1' }],
      html: `
        <article>
          <h1 data-job-field="title">Primary Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">International School of Ticino</div>
          <div data-job-field="facility">International School of Ticino</div>
        </article>
      `,
    });

    expect(result).toMatchObject({ outcome: 'classified', isIst: true });
  });

  it('treats the native filled-position message as a removed entry', () => {
    expect(classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      html: `
        <div class="jobDisplayShell" itemscope="itemscope">
          <div class="jobDisplay">
            <div class="content">
              <div class="jobTitle"></div>
              <div class="job"><p><strong>Sorry, this position has been filled.</strong></p></div>
            </div>
          </div>
        </div>
      `,
    })).toMatchObject({ outcome: 'removed', evidence: 'native-filled-message' });
  });

  it('does not treat an unrelated filled-position aside as removal', () => {
    expect(classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      html: `
        <aside class="job-help"><p>This position has been filled.</p></aside>
        <article>
          <h1 data-job-field="title">Primary Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">International School of Ticino</div>
          <div data-job-field="facility">International School of Ticino</div>
        </article>
      `,
    })).toMatchObject({ outcome: 'classified', isIst: true });
  });

  it('reads native markers from an alternate template for an IST detail', () => {
    const result = classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Primary Teacher</h1>
          <div data-job-field="location">Lugano, CH</div>
          <div data-job-field="hiringOrganization">International School of Ticino</div>
          <div data-job-field="facility">International School of Ticino</div>
        </article>
      `,
    });

    expect(result).toMatchObject({
      outcome: 'classified',
      isIst: true,
      detail: {
        title: 'Primary Teacher',
        location: 'Lugano, CH',
        hiringOrganization: 'International School of Ticino',
        facility: 'International School of Ticino',
      },
    });
  });

  it('reads native markers from an alternate template for another tenant', () => {
    const result = classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      html: `
        <article>
          <h1 data-job-field="title">Primary Teacher</h1>
          <div data-job-field="location">London, GB</div>
          <div data-job-field="hiringOrganization">Inspired Education</div>
          <div data-job-field="company">Sevenoaks School</div>
          <div data-job-field="facility">Sevenoaks School</div>
        </article>
      `,
    });

    expect(result).toMatchObject({ outcome: 'classified', isIst: false });
  });

  it('keeps a 5xx response and an unknown template incomplete', () => {
    expect(classifyIstDetailPage({ sourceUrl: detailUrl, status: 503 }))
      .toMatchObject({ outcome: 'incomplete', evidence: 'http-503' });
    expect(classifyIstDetailPage({
      sourceUrl: detailUrl,
      status: 200,
      html: '<html><h1>Primary Teacher</h1></html>',
    })).toMatchObject({ outcome: 'incomplete', evidence: 'unknown-template' });
    expect(classifyIstDetailWalk({
      discoveredCount: 1,
      parsedCount: 0,
      completeDetailCount: 0,
    })).toEqual({ authoritativeEmptySnapshot: false, lastFetchOutcome: 'selector_miss' });
  });
});

describe('IST detail tenant identity', () => {
  it('accepts the exact hyphenated IST tenant slug without a city allowlist', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      sourceUrl: 'https://jobs.inspirededu.com/job/international-school-of-ticino/12345/',
      location: 'Zürich, CH',
    })).toBe(true);
  });

  it('accepts an exact structured IST company name without relying on the portal host', () => {
    expect(isIstDetailJob({
      company: 'International School of Ticino',
      sourceUrl: 'https://jobs.inspirededu.com/job/campus-role/12345/',
      location: 'Lugano, CH',
    })).toBe(true);
  });

  it('accepts a generic city URL when the detail payload carries a verified facility field', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      facility: 'International School of Ticino — Lugano campus',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Teacher/12345/',
      location: 'Lugano, CH',
    })).toBe(true);
  });

  it('rejects a generic city URL when the facility belongs to another Inspired school', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      facility: 'Sevenoaks School',
      sourceUrl: 'https://jobs.inspirededu.com/job/Zurich-Teacher/12345/',
      location: 'Zürich, CH',
    })).toBe(false);
  });

  it('accepts a generic city URL when the detail payload carries an exact tenant field', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      tenant: 'International School of Ticino',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Teacher/12345/',
      location: 'Lugano, CH',
    })).toBe(true);
  });

  it('accepts a generic city URL when the detail body contains the official hiring sentence', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-Part-Time-Music-Teacher/12345/',
      description: 'The International School of Ticino is seeking an enthusiastic Music Teacher. About the School.',
      location: 'Lugano, CH',
    })).toBe(true);
  });

  it('accepts the live generic Swiss role only with native role-context proof', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440257/',
      description: 'An Inspired Education Group school in Central/Western Europe is seeking a German Teacher for an IB World School.',
      location: 'Lugano, CH',
    })).toBe(true);
  });

  it('rejects the generic Swiss role when a campus identity names another school', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      tenant: 'Other School',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440257/',
      description: 'An Inspired Education Group school in Central/Western Europe is seeking a German Teacher for an IB World School.',
      location: 'Lugano, CH',
    })).toBe(false);
  });

  it('keeps a generic Swiss detail incomplete without the IB role-context proof', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      sourceUrl: 'https://jobs.inspirededu.com/job/Lugano-German-Teacher/1375440257/',
      description: 'An Inspired Education Group school is seeking a German Teacher.',
      location: 'Lugano, CH',
    })).toBe(false);
  });

  it('rejects another Inspired tenant even when its description mentions IST', () => {
    expect(isIstDetailJob({
      hiringOrganization: 'Inspired Education',
      sourceUrl: 'https://jobs.inspirededu.com/job/seven-oaks-school/67890/',
      description: 'An opportunity to work with the International School of Ticino team.',
      location: 'Zürich, CH',
    })).toBe(false);
  });
});

// Fixture: the start of a live jobs.inspirededu.com posting text (2026-09-29).
describe('IST description fields', () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'ist', 'inspired-description-cover-teacher.txt'), 'utf8').trim();

  it('does not retain metadata-only or thin stored rows during a thin-source merge', () => {
    const staleMetadataOnly = {
      url: '',
      title: '',
      companyKey: 'international-school-of-ticino',
      description: '',
      descriptionByLocale: {},
    };
    const thin = {
      url: 'https://jobs.inspirededu.com/job/teacher/123456/',
      title: 'English Teacher',
      companyKey: 'international-school-of-ticino',
      sourceLang: 'en',
      description: 'Short source text',
      descriptionByLocale: { en: 'Short source text' },
    };
    const publishable = {
      ...thin,
      description: text,
      descriptionByLocale: { en: text },
    };

    expect(filterPublishableIstStoredJobs([staleMetadataOnly, thin, publishable])).toEqual([publishable]);
  });

  it('removes a thin discovery and its stale stored row instead of failing before the merge', async () => {
    const jobUrl = 'https://jobs.inspirededu.com/job/teacher/123456/';
    const storedThin = {
      url: jobUrl,
      title: 'English Teacher',
      companyKey: 'international-school-of-ticino',
      sourceLang: 'en',
      description: 'Short source text',
      descriptionByLocale: { en: 'Short source text' },
    };
    const written: unknown[] = [];
    const merge = extractIstMerge({
      readExistingCrawlerJobs: () => [storedThin],
      IST_KEY: 'international-school-of-ticino',
      DATA_JOBS: 'scratch',
      PUBLIC_JOBS: 'scratch-public',
      isLegacyIstJob: (job: any) => job?.companyKey === 'international-school-of-ticino',
      isIstJob: (job: any) => job?.companyKey === 'international-school-of-ticino',
      dropIstFabricatedText: () => false,
      filterPublishableIstStoredJobs,
  fetchIstJobs,
      keepStoredSourceBodies,
      extractStableJobId,
      mergePreserveLocaleData: (existing: unknown[], fresh: unknown[]) => [...existing, ...fresh],
      withLegacyPostingDay: (job: unknown) => job,
      IST_COMPANY_NAME: 'International School of Ticino',
      dropStaleLocaleDescriptions: () => {},
      writeJsonAtomic: (_file: string, jobs: unknown[]) => written.push(jobs),
      fs: { mkdirSync: () => {} },
      path,
    });

    const result: any = await merge([{
      ...storedThin,
      description: 'Short source text',
      descriptionByLocale: { en: 'Short source text' },
    }]);

    expect(result.publishedIstJobs).toBe(0);
    expect(written).toEqual([[] , []]);
  });

  it('publishes the posting text alone, keyed by its language', () => {
    const fields = buildIstDescriptionFields('Primary Cover Teacher', text, 'Lugano', 'TI');
    expect(fields.description).toBe(text);
    expect(fields.descriptionByLocale).toEqual({ en: text });
    expect(fields.description).not.toContain('The International School of Ticino (IST) is part of the Inspired Education Group');
  });

  it('removes the Italian blurb and the translations of the blurb-appended source from a stored job', () => {
    const job: any = {
      sourceLang: 'en',
      descriptionByLocale: {
        en: `${text}\n\nThe International School of Ticino (IST) is part of the Inspired Education Group, one of the world's leading premium school groups.`,
        it: 'Posizione aperta presso la International School of Ticino a Lugano.\nRuolo: Primary Cover Teacher.\n\nLa International School of Ticino (IST) fa parte di Inspired Education Group.',
      },
    };
    expect(dropIstFabricatedText(job)).toBe(true);
    expect(Object.keys(job.descriptionByLocale)).toEqual(['en']);
    expect(job.needsRetranslation).toBe(true);
  });
});


describe('IST official search empty proof', () => {
  const html = fs.readFileSync(new URL('./fixtures/ist/search-empty.html', import.meta.url), 'utf8');
  const url = 'https://jobs.inspirededu.com/search/?q=ticino';

  it('stamps the official 200 response with the query-specific empty message', () => {
    const snapshot = markIstSearchEmptySnapshot(html, url, 200);
    expect(isAuthoritativeEmptySnapshot(snapshot)).toBe(true);
    expect(snapshot?.authoritativeEmptyEvidence).toContain('no open positions matching "ticino"');
  });

  it('uses the verified search when the native facet cannot prove absence', async () => {
    const fetchMock = vi.fn(async (request: string) => {
      if (request.endsWith('/sitemap.xml')) {
        return new Response('<urlset><url><loc>https://jobs.inspirededu.com/job/London/123/</loc></url></urlset>');
      }
      if (request.includes('/facetValues/')) return Response.json({});
      if (request !== url) throw new Error(`Unexpected request: ${request}`);
      const response = new Response(html);
      Object.defineProperty(response, 'url', { value: url });
      return response;
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(isAuthoritativeEmptySnapshot(await fetchIstJobs())).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects the empty notice when an opaque job URL is present', () => {
    const contradictory = html.replace('</body>', '<a href="/job/123/">Teacher — Lugano</a></body>');
    expect(markIstSearchEmptySnapshot(contradictory, url, 200)).toBeNull();
  });

  it('rejects failures, other sources and queries, and unrecognized or contradictory HTML', () => {
    expect(markIstSearchEmptySnapshot(html, url, 206)).toBeNull();
    expect(markIstSearchEmptySnapshot(html, url.replace('inspirededu.com', 'example.com'), 200)).toBeNull();
    expect(markIstSearchEmptySnapshot(html, url.replace('q=ticino', 'q=lugano'), 200)).toBeNull();
    expect(markIstSearchEmptySnapshot(html.replace('Inspired Education Jobs', 'Other Jobs'), url, 200)).toBeNull();
    expect(markIstSearchEmptySnapshot(html.replace('id="noresults"', 'id="other"'), url, 200)).toBeNull();
    expect(markIstSearchEmptySnapshot(html.replace('</body>', '<a href="/job/Ticino/123/">Teaching role</a></body>'), url, 200)).toBeNull();
  });
});
