import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import SEO_PAGES from '@/services/seo/seo-pages';
import { PUBLIC_CONTACT_EMAIL } from '@/services/publicContact';
import { renderSiteOwnerHtml, SITE_OWNER, SITE_OWNER_COPY } from '@/services/siteOwner';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('who is responsible for the site', () => {
  it.each(LOCALES)('names the owner, the profile and the public contact in %s', (locale) => {
    const html = renderSiteOwnerHtml(locale, { heading: 'h', link: 'a' }).join('');
    expect(html).toContain(SITE_OWNER_COPY[locale].title);
    expect(html).toContain('Valerie Linc, CEO');
    expect(html).toContain('Lugano');
    expect(html).toContain(`href="${SITE_OWNER.linkedin}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toContain(`mailto:${PUBLIC_CONTACT_EMAIL}`);
  });

  it('declares the same person, and nothing more, in the structured data', () => {
    const nodes = SEO_PAGES['chi-siamo'].structuredData as Array<Record<string, unknown>>;
    const person = nodes.find((node) => node['@type'] === 'Person');
    expect(person).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Person',
      '@id': 'https://frontaliereticino.ch/chi-siamo/#responsabile',
      name: SITE_OWNER.name,
      jobTitle: SITE_OWNER.jobTitle,
      sameAs: [SITE_OWNER.linkedin],
      worksFor: { '@id': 'https://frontaliereticino.ch/#organization' },
    });
  });

  it('is part of both pre-rendered /chi-siamo/ sources', () => {
    expect(readFileSync('build-plugins/staticPagesPlugin.ts', 'utf8')).toContain("renderSiteOwnerHtml('it'");
    const translated = readFileSync('build-plugins/editorialContent.ts', 'utf8');
    for (const locale of ['en', 'de', 'fr']) expect(translated).toContain(`renderSiteOwnerHtml('${locale}'`);
  });
});
