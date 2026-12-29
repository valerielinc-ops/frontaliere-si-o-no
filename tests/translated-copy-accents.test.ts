import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * German and French copy used to be typed without umlauts and accents
 * ("fuer Grenzgaenger", "impot a la source"). Readers see these strings in
 * FAQs, page names and calculators, so the spelling has to stay complete.
 * URLs and slugs keep their ASCII form: only strings with a space are read.
 */
const ROOT = path.resolve(__dirname, '..');
const FILES = [
  'services/seo/faq-translations.ts',
  'services/seo/entity-translations.ts',
  'services/seo/howto-translations.ts',
  'services/seo/page-translations.ts',
  'services/seo/article-translations.ts',
  'components/calculator/SeasonalNaspiSimulator.tsx',
  'components/calculator/NewFrontierOver20KmHub.tsx',
  'components/fisco/WithholdingRatesHub.tsx',
  'build-plugins/jobEditorialLanding.ts',
  'build-plugins/shared/companyCityCopy.ts',
  'build-plugins/shared/companyHubFacts.ts',
  'build-plugins/shared/companyHubFrontalierContext.ts',
  'build-plugins/shared/companyProfileFacts.ts',
  'build-plugins/shared/expiredJobFaq.ts',
  'build-plugins/shared/weeklyEmployersCopy.ts',
  'build-plugins/shared/locationFrontalierContext.ts',
  'build-plugins/jobsSeoPagesPlugin.ts',
  'components/community/JobBoard.tsx',
  'services/locales/fr-core.ts',
  'services/locales/fr-fisco.ts',
  'scripts/lib/goline-job-parser.mjs',
  'scripts/lib/tsmg-job-parser.mjs',
  'functions/src/assistedApplicationPostalPacket.js',
];

const LITERAL = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g;
const GERMAN = /(?<![\w/-])(?:fuer|fur (?!et)|ueber\w*|Ueber\w*|Grenzg(?:ae|a)nger\w*|koennen|konnen|muessen|Beitraege\w*|Loehne\w*|Gehaelter|Pruef\w*|pruef\w*|verfuegbar|muessen|vollstandige\w*|jaehrlich\w*|moeglich\w*|oeffentlich\w*|offentlich\w*|Woechentlich\w*|Vollstaendig\w*|Haufig\w*|haufig\w*)(?![\w/-])/;
const FRENCH = /(?<![\w/-])(?:impots?|sante|deja|annee|chomage|baremes?|jusqu'a|a la source|a jour|qualite|separement|activites|numerique|donnees|cout de|dernieres|hopitaux|educateurs|frequentes?)(?![\w/-])/;

function proseOf(source: string): string[] {
  return [...source.matchAll(LITERAL)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? '')
    .filter((value) => value.includes(' '));
}

describe('German and French copy keeps umlauts and accents', () => {
  it.each(FILES)('%s', (file) => {
    const prose = proseOf(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    expect(prose.length).toBeGreaterThan(10);
    expect(prose.filter((value) => GERMAN.test(value) || FRENCH.test(value))).toEqual([]);
  });
});
