import type { EmployerBrand } from '../../services/employerBrands';
import type { Locale } from '../../services/i18n';
import { esc } from './seoContentTokensPure';

/**
 * Curated employer card (header, facts, places, benefits, how to apply, FAQ)
 * for a company page without ads of its own to list. `emptyStateNote` says
 * where the employer publishes its jobs.
 */
export function renderEmployerBrandWithoutAds(brand: EmployerBrand, locale: Locale, afterNoteHtml = ''): string {
  const copy = brand.copy[locale];
  const { sectionHeadings } = copy;
  const section = (heading: string, body: string) => `<section class="s-KeNgmc"><h2>${esc(heading)}</h2>${body}</section>`;
  const paragraph = (text: string) => `<p>${esc(text)}</p>`;
  const list = (items: readonly string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
  return [
    `<header><p class="s-Lk3xVq">${esc(brand.shortName)}</p><h1>${esc(copy.h1)}</h1><p class="s-Yy-luh">${esc(copy.tagline)}</p></header>`,
    section(sectionHeadings.openRoles, paragraph(copy.emptyStateNote) + afterNoteHtml),
    section(sectionHeadings.about, copy.paragraphs.map(paragraph).join('')),
    section(sectionHeadings.locations, paragraph(copy.locationsIntro) + list(brand.locations.map(esc))),
    section(sectionHeadings.benefits, list(copy.benefits.map(({ title, desc }) => `<strong>${esc(title)}.</strong> ${esc(desc)}`))),
    section(sectionHeadings.howToApply, `${paragraph(copy.howToApply)}<p><a class="s-NXSorZ" href="${esc(brand.careersUrl)}" rel="noopener noreferrer" target="_blank">${esc(new URL(brand.careersUrl).host.replace(/^www\./, ''))} &rarr;</a></p>`),
    section(sectionHeadings.faq, copy.faqs.map(({ q, a }) => `<div class="s-7-U_cj"><h3 class="s-uaMy8e">${esc(q)}</h3><p class="s-iQySYg">${esc(a)}</p></div>`).join('')),
  ].join('\n');
}
