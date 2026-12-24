// Does a job slug still name the role of a posting? Used where nothing else
// proves that an old address and the record that holds it are one vacancy.

// Connectives, gender and workload markers in the four locales, plus the program
// values a broken title once printed into a slug.
const NOISE = new Set((
  'ad al alla alle allo agli ai con da dal dalla dei del della delle di e ed il in la le lo nel nella o od per presso su tra un una '
  + 'an at by for of on or the to with '
  + 'als am auf bei das dem den der des die ein eine einen einer fur im mit oder und vom von zu zum zur '
  + 'au aux avec chez dans de des du en et les ou pour sur une '
  + 'all ch gn mwd wmd mfd dfm fmd hf fh trice m w f d h '
  + 'object undefined nan null'
).split(' '));

// Words of any job advert, in the four locales: they name no trade, so a shared
// one proves nothing.
const GENERIC = new Set((
  'stelle stellen stellenangebot stellenangebote stellenausschreibung job jobs karriere arbeit angebot bewerbung vakanz '
  + 'offene mitarbeiter mitarbeiterin mitarbeitende team personal '
  + 'lavoro offerta offerte annuncio posizione posizioni posto impiego carriera candidatura opportunita '
  + 'collaboratore collaboratrice collaboratori addetto addetta addetti personale '
  + 'offer offers position positions vacancy vacancies career careers opening openings opportunity application '
  + 'employee employees staff worker member hiring '
  + 'emploi emplois offre offres poste postes travail annonce carriere recrutement candidature '
  + 'collaborateur collaboratrice collaborateurs employe employes personnel'
).split(' '));

function words(value: unknown): string[] {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/)
    // Numbers and the id disambiguator a slug ends with name nothing.
    .filter((word) => word.length > 1 && !/^\d+$/.test(word) && !/^(?=[a-f]*\d)[0-9a-f]{6,}$/.test(word) && !NOISE.has(word));
}

// Inflections and close translations: assistant / assistent / assistente.
const sameWord = (a: string, b: string): boolean =>
  a === b || (a.length > 5 && b.length > 5 && a.slice(0, 5) === b.slice(0, 5));

// Employer and place as a slug may spell them: `zurcher` or `zuercher`, and
// the employer also in one piece (`zuercherconsulting`).
function surroundingWords(values: unknown[]): string[] {
  return values.flatMap((value) => {
    const plain = String(value ?? '');
    const expanded = plain.replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue');
    return [plain, expanded].flatMap((spelling) => [...words(spelling), words(spelling).join('')]);
  });
}

export interface RoleNamingPosting {
  title?: unknown;
  titleByLocale?: unknown;
  company?: unknown;
  companyKey?: unknown;
  location?: unknown;
}

/** The role words of the current titles, one list per language. */
export function postingRoleWords(job: RoleNamingPosting): { titles: string[][]; surroundings: string[] } {
  const byLocale = job.titleByLocale && typeof job.titleByLocale === 'object'
    ? Object.values(job.titleByLocale as Record<string, unknown>) : [];
  return {
    titles: [job.title, ...byLocale].map(words).filter((title) => title.length > 0),
    surroundings: surroundingWords([job.company, job.companyKey, job.location]),
  };
}

/**
 * True when most role words of `slug` (its words minus employer, place and
 * advert boilerplate) are in one of the current titles. A slug with no role
 * word left proves nothing.
 */
export function slugNamesRole(slug: string, posting: ReturnType<typeof postingRoleWords>): boolean {
  const role = [...new Set(words(slug))].filter((word) => !posting.surroundings.includes(word) && !GENERIC.has(word));
  return role.length > 0 && posting.titles.some((title) => (
    role.filter((word) => title.some((other) => sameWord(word, other))).length * 2 > role.length
  ));
}
