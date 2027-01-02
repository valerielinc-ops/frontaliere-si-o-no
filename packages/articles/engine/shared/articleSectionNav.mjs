const LABELS = {
  it: { frontaliere: 'Frontalieri', svizzera: 'Svizzera' },
  en: { frontaliere: 'Cross-border', svizzera: 'Switzerland' },
  de: { frontaliere: 'Grenzgänger', svizzera: 'Schweiz' },
  fr: { frontaliere: 'Frontaliers', svizzera: 'Suisse' },
};

/**
 * First paint of `<ArticleSectionNav>`, the bar the app draws above the archives
 * of the frontaliere and Switzerland sections. Served in the page so that the archive does not move down by its
 * height (58 px, CLS 0.065 on a phone) when the app mounts; the app removes this
 * copy as it draws its own. The engine cannot import the site's `hubChrome.ts`,
 * which serves the same bar elsewhere: `tests/build-plugins/static-hub-subnav-parity.test.ts`
 * keeps the two identical. The canton button arrives with the app, in the same row.
 */
export function renderArticleSectionNavHtml({ locale, activeSection, indexSlugs, swissIndexSlugs }) {
  const prefix = locale === 'it' ? '' : `/${locale}`;
  const labels = LABELS[locale] ?? LABELS.it;
  const links = [['frontaliere', indexSlugs[locale]], ['svizzera', swissIndexSlugs[locale]]]
    .map(([section, slug]) => {
      const isActive = section === activeSection;
      const activeClasses = isActive
        ? 'bg-tab-active-bg text-tab-active-text ring-2 ring-tab-active-border'
        : 'text-tab-inactive-text hover:bg-tab-hover-bg';
      return `<a href="${prefix}/${slug}/"${isActive ? ' aria-current="page"' : ''} data-article-section="${section}" class="inline-flex min-h-11 min-w-0 items-center justify-center rounded-xl px-2 text-sm font-semibold leading-tight transition-[color,background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 sm:px-3 truncate ${activeClasses}"><span class="truncate">${labels[section]}</span></a>`;
    })
    .join('\n      ');

  return `<nav class="seo-hub-subnav relative z-40 border-t border-edge bg-surface font-sans" aria-label="Hub navigation" data-hub="frontaliere">
  <div class="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8">
    <div class="grid min-h-14 grid-cols-3 items-center gap-1 md:flex md:justify-start md:gap-1.5">
      ${links}
    </div>
  </div>
</nav>`;
}
