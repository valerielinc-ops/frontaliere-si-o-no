import { createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { loadCantonUrlSlugs } from './canton-url-slugs.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const DETAIL_PATH = /^(?:(\/(en|de|fr))?\/[a-z-]+\/)([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
const RESERVED_LEAF = /^(?:azienda|company|unternehmen|entreprise)-/;
let roots;

export function exactVacancyPath(value) {
  if (typeof value !== 'string') throw new Error('Missing exact vacancy path');
  const match = DETAIL_PATH.exec(value);
  if (!match || RESERVED_LEAF.test(match[3])) throw new Error('Invalid exact vacancy path');
  const locale = match[2] ?? 'it';
  const slug = match[3];
  const root = value.slice(0, -(slug.length + 1));
  if (!roots) {
    const cantonSlugFile = loadCantonUrlSlugs();
    const { resolveCantonSection } = createCantonResolvers({ cantonSlugFile, municipalitiesFile: { cantons: {} } });
    roots = new Map(LOCALES.flatMap((key) =>
      Object.keys(cantonSlugFile.cantons).map((canton) =>
        [`${key === 'it' ? '' : '/' + key}/${resolveCantonSection(key, canton)}/`, canton])));
  }
  const canton = roots.get(root);
  if (!canton) throw new Error('Unrecognized exact vacancy canton namespace');
  return { canton, locale, root, slug };
}

export function isExactVacancyOwnerId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}
