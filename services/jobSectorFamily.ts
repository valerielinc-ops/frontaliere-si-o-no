/**
 * One sector list for the job board filter. Sources write the same sector in
 * several ways and four languages; the filter groups them into these families.
 */
import type { Locale } from '@/services/i18n';
import { normalizeSearchText } from './textUtils';

const FAMILIES = {
  health: { it: 'Sanità', en: 'Healthcare', de: 'Gesundheit', fr: 'Santé' },
  pharma: { it: 'Farmaceutica e biotecnologie', en: 'Pharma and biotech', de: 'Pharma und Biotech', fr: 'Pharma et biotechnologies' },
  social: { it: 'Sociale', en: 'Social work', de: 'Soziales', fr: 'Social' },
  public: { it: 'Amministrazione pubblica', en: 'Public administration', de: 'Öffentliche Verwaltung', fr: 'Administration publique' },
  education: { it: 'Istruzione e ricerca', en: 'Education and research', de: 'Bildung und Forschung', fr: 'Formation et recherche' },
  insurance: { it: 'Assicurazioni', en: 'Insurance', de: 'Versicherungen', fr: 'Assurances' },
  finance: { it: 'Banca e finanza', en: 'Banking and finance', de: 'Banken und Finanzen', fr: 'Banque et finance' },
  retail: { it: 'Commercio', en: 'Retail and trade', de: 'Handel', fr: 'Commerce' },
  hospitality: { it: 'Ristorazione, alberghi e turismo', en: 'Hospitality and tourism', de: 'Gastgewerbe und Tourismus', fr: 'Hôtellerie, restauration et tourisme' },
  luxury: { it: 'Moda, lusso e orologi', en: 'Fashion, luxury and watches', de: 'Mode, Luxus und Uhren', fr: 'Mode, luxe et horlogerie' },
  food: { it: 'Alimentare e agricoltura', en: 'Food and agriculture', de: 'Lebensmittel und Landwirtschaft', fr: 'Alimentation et agriculture' },
  energy: { it: 'Energia', en: 'Energy', de: 'Energie', fr: 'Énergie' },
  logistics: { it: 'Trasporti e logistica', en: 'Transport and logistics', de: 'Transport und Logistik', fr: 'Transport et logistique' },
  construction: { it: 'Edilizia e impianti', en: 'Construction and building services', de: 'Bau und Gebäudetechnik', fr: 'Bâtiment et installations' },
  tech: { it: 'Informatica e telecomunicazioni', en: 'IT and telecoms', de: 'Informatik und Telekommunikation', fr: 'Informatique et télécoms' },
  industry: { it: 'Industria', en: 'Manufacturing', de: 'Industrie', fr: 'Industrie' },
  consulting: { it: 'Consulenza e ingegneria', en: 'Consulting and engineering', de: 'Beratung und Ingenieurwesen', fr: 'Conseil et ingénierie' },
  media: { it: 'Media e marketing', en: 'Media and marketing', de: 'Medien und Marketing', fr: 'Médias et marketing' },
  other: { it: 'Altro', en: 'Other', de: 'Andere', fr: 'Autres' },
} satisfies Record<string, Record<Locale, string>>;

export type JobSectorFamily = keyof typeof FAMILIES;

/** First match wins, so the narrower reading of a mixed label comes first. */
const RULES: ReadonlyArray<readonly [JobSectorFamily, RegExp]> = [
  ['insurance', /assicura|insurance|versicher|assurance/],
  ['pharma', /farmaceutic|pharma\b|pharmaceutic|biotec|life science|scienze della vita|cdmo/],
  ['health', /\b(sanita|salute|sante|gesundheit\w*|health\w*|ospedal\w*|klinik|psychiatr\w*|suchtmedizin|suchtberatung|medical\w*|medtech|dispositivi medici|dental|readaptation|ergoterapia|ottica)\b/],
  ['social', /\b(sociale|social|sozial\w*|ngo|non profit)\b/],
  ['education', /istruzione|education|universit|ricerca$|ricerca scienza|formazione|scuol|bildung/],
  ['finance', /finanz|finance|\bbanc|banking|\bbank|fintech|wealth|asset management|private equity|previdenza|revisione contabile/],
  ['retail', /automotive retail|retail|commercio|dettaglio|e commerce|vendit|cooperativa|department store/],
  ['hospitality', /ristorazione|hotel|ospitalita|hospitality|gastronomi|turismo|catering/],
  ['luxury', /lusso|luxury|orolog|watch|gioiell|\bmoda\b|fashion|sportswear/],
  ['energy', /energ|utilit/],
  ['public', /^(?!it\b).*(amministrazione pubblica|pubblica amministrazione|administration publique|service public|servizi pubblici)/],
  ['logistics', /logisti|trasport|transport|ferrovia|postali|freight|aviazione|funivie/],
  ['industry', /chimic|chemical/],
  ['construction', /ediliz|construction|costruzion|\bbau\b|immobil|impiantistica|facility|architett|cement/],
  ['tech', /^it\b|\bit\b.*(consult|digital|telecom|software|sap)|tecnologia it|software|informatic|data center|semiconduttor|intelligenza artificiale|sicurezza digitale|telecomunicazion|blockchain|health tech/],
  ['food', /aliment|food|beverage|agricolt|dolciumi|lattiero|dairy/],
  ['media', /media|marketing|pubblicit|editoria|broadcasting/],
  ['industry', /industr|manufactur|manifattur|meccanic|mechatron|meccatron|automazione|robotic|metall|precision|produzione|automotive|aerospazio|difesa|machine|strumentazione|rail vehicle|macchin/],
  ['consulting', /consulenz|consult|legale|ingegneria|engineering|project management/],
  ['tech', /tecnologi|technolog|digital|\bit\b/],
];

const cache = new Map<string, JobSectorFamily>();

export function jobSectorFamily(raw: string | null | undefined): JobSectorFamily {
  const key = String(raw || '');
  let family = cache.get(key);
  if (!family) {
    const text = normalizeSearchText(key);
    family = RULES.find(([, rule]) => rule.test(text))?.[0] ?? 'other';
    cache.set(key, family);
  }
  return family;
}

export function jobSectorFamilyLabel(family: JobSectorFamily, locale: Locale): string {
  return FAMILIES[family][locale] ?? FAMILIES[family].it;
}

export interface JobSectorOption {
  readonly family: JobSectorFamily;
  /** Most common source spelling, lower-cased: what saved searches and alerts receive. */
  readonly value: string;
  readonly label: string;
}

/** Filter options for the sectors present in `jobs`, most offers first, «Other» last. */
export function jobSectorOptions(jobs: Iterable<{ readonly sector?: string }>, locale: Locale): JobSectorOption[] {
  const families = new Map<JobSectorFamily, { total: number; spellings: Map<string, number> }>();
  for (const job of jobs) {
    const value = (job.sector || '').trim().toLowerCase();
    if (!value) continue;
    const family = jobSectorFamily(value);
    const entry = families.get(family) ?? { total: 0, spellings: new Map<string, number>() };
    entry.total += 1;
    entry.spellings.set(value, (entry.spellings.get(value) ?? 0) + 1);
    families.set(family, entry);
  }
  return [...families]
    .sort(([a, x], [b, y]) => Number(a === 'other') - Number(b === 'other') || y.total - x.total)
    .map(([family, { spellings }]) => ({
      family,
      value: [...spellings].sort((a, b) => b[1] - a[1])[0][0],
      label: jobSectorFamilyLabel(family, locale),
    }));
}
