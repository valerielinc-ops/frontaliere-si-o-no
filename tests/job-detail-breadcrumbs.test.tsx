// @vitest-environment jsdom
/**
 * The ad view draws the breadcrumb the static page served (#23135): same names,
 * same links, four languages. Without it the trail vanished at hydration.
 */
import React from 'react';
import fs from 'node:fs';
import ts from 'typescript';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobDetailBreadcrumbs } from '@/components/community/JobDetailBreadcrumbs';
import { jobBreadcrumbTrail, jobCityCrumb } from '@/build-plugins/shared/jobBreadcrumbCity';
import { resolveCantonSection, resolveJobCanton } from '@/build-plugins/shared/cantonSection';
import { CANTON_CODES, cantonPlacePhrase } from '@/services/cantonList';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

const EXPECTED = {
  it: [['Home', '/'], ['Cerca lavoro in Ticino', '/cerca-lavoro-ticino/'], ['Mendrisio', '/cerca-lavoro-ticino/mendrisio/']],
  en: [['Home', '/en/'], ['Find jobs in Ticino', '/en/find-jobs-ticino/'], ['Mendrisio', '/en/find-jobs-ticino/mendrisio/']],
  de: [['Startseite', '/de/'], ['Jobs im Tessin', '/de/jobs-im-tessin/'], ['Mendrisio', '/de/jobs-im-tessin/mendrisio/']],
  fr: [['Accueil', '/fr/'], ['Trouver un emploi au Tessin', '/fr/trouver-emploi-tessin/'], ['Mendrisio', '/fr/trouver-emploi-tessin/mendrisio/']],
};

describe('JobDetailBreadcrumbs', () => {
  afterEach(cleanup);

  it.each(LOCALES)('links home, canton and city with trailing slashes (%s)', (locale) => {
    render(<JobDetailBreadcrumbs locale={locale} job={{ canton: 'TI', location: 'Mendrisio' }} title="Addetto logistica" onSectionClick={() => {}} />);
    const nav = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect([...nav.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual(EXPECTED[locale]);
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Addetto logistica');
  });

  it('goes back to the list in-app from the canton level, and keeps modified clicks native', () => {
    const onSectionClick = vi.fn();
    render(<JobDetailBreadcrumbs locale="it" job={{ canton: 'TI', location: 'Mendrisio' }} title="x" onSectionClick={onSectionClick} />);
    const section = screen.getByRole('link', { name: 'Cerca lavoro in Ticino' });
    expect(fireEvent.click(section, { metaKey: true })).toBe(true);
    expect(onSectionClick).not.toHaveBeenCalled();
    expect(fireEvent.click(section)).toBe(false);
    expect(onSectionClick).toHaveBeenCalledTimes(1);
  });

  // The top banner is an ad slot: the trail must never take width from it.
  it('gives the banner a row of its own, in the app and on the static page', () => {
    render(
      <JobDetailBreadcrumbs locale="it" job={{ canton: 'TI', location: 'Mendrisio' }} title="x" onSectionClick={() => {}}>
        <div data-testid="banner" />
      </JobDetailBreadcrumbs>,
    );
    const nav = screen.getByRole('navigation', { name: 'breadcrumb' });
    const bannerRow = screen.getByTestId('banner').parentElement!;
    expect(nav.nextElementSibling).toBe(bannerRow);
    expect(bannerRow.contains(nav)).toBe(false);
    for (const file of ['index.css', 'build-plugins/shared/criticalCss.ts']) {
      const css = fs.readFileSync(file, 'utf-8');
      expect(css, file).toMatch(/\.job-detail-top-row\s*\{[^}]*flex-direction:\s*column/);
      expect(css, file).not.toMatch(/\.job-detail-top-row \.bn\s*\{[^}]*max-width/);
    }
  });

  // The generator's own lines, run as they are: a change there turns this red.
  it('builds the trail of the static page for every canton and language', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf-8');
    const between = (from: string, to: string) => {
      const start = source.indexOf(from);
      const end = source.indexOf(to, start);
      expect(start, from).toBeGreaterThan(-1);
      expect(end, to).toBeGreaterThan(start);
      return source.slice(start, end);
    };
    const code = [
      between('function getCantonDisplayLabel(', 'const CANTON_FALLBACK_POSTAL'),
      between('const homeLabel:', 'const localeCopy:'),
      between('const frenchCantonPrep =', 'const cantonPracticalNote0 ='),
      'const jobCanton = resolveJobCanton(job);',
      'const dc = getCantonDisplayLabel(String(job.canton || "TI"), locale);',
      between('const jobSectionPath =', 'const breadcrumbLd ='),
      'return jobTrail;',
    ].join('\n');
    const staticTrail = new Function(
      'job', 'locale', 'AGGREGATE_KEY', 'cantonPlacePhrase', 'resolveJobCanton', 'buildCantonAwareSection', 'jobCityCrumb', 'withSlash', 'localePrefix',
      ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    );
    const withSlash = (path: string) => `${path.replace(/\/+$/, '')}/`;
    for (const canton of CANTON_CODES) {
      for (const locale of LOCALES) {
        const job = { canton, location: canton === 'TI' ? 'Lugano' : 'Winterthur' };
        expect(jobBreadcrumbTrail(locale, job), `${canton} ${locale}`).toEqual(staticTrail(
          job, locale, '_AGGREGATE_', cantonPlacePhrase, resolveJobCanton, resolveCantonSection, jobCityCrumb, withSlash,
          { it: '', en: '/en', de: '/de', fr: '/fr' },
        ));
      }
    }
  });
});
