/**
 * The part of an expired job page that is about the job itself: the full source
 * description with its requirements, then the recorded facts.
 *
 * One composer for both surfaces, the static page and the edge record, so a page
 * served by the Worker cannot lose the text the owner's rendering contract of
 * 29/10 requires (`docs/JOB-DETAIL-RENDERING-CONTRACT.md`).
 */
import { renderJobDescriptionContent } from './jobDescriptionContent';

export type ExpiredJobCoreLocale = 'it' | 'en' | 'de' | 'fr';

export interface ExpiredJobCoreInput {
  locale: ExpiredJobCoreLocale;
  esc: (value: string) => string;
  hasRealTitle: boolean;
  unknownDetailsHeading: string;
  jobTitle: string;
  jobCompany: string;
  jobLocation: string;
  displayCanton: string;
  jobDescription: string;
  jobRequirements: string[];
  salaryText: string;
  jobContract: string;
  jobSector: string;
  jobDatePosted: string;
  jobExpiredAt: string;
}

const LABELS = {
  it: { heading: "Dettagli dell'offerta", company: 'Azienda', position: 'Posizione', location: 'Sede', salary: 'Stipendio', contract: 'Tipo contratto', sector: 'Settore', posted: 'Pubblicata il', expired: 'Scaduta il' },
  en: { heading: 'Job details', company: 'Company', position: 'Position', location: 'Location', salary: 'Salary', contract: 'Contract type', sector: 'Sector', posted: 'Posted on', expired: 'Expired on' },
  de: { heading: 'Stellendetails', company: 'Unternehmen', position: 'Position', location: 'Standort', salary: 'Gehalt', contract: 'Vertragsart', sector: 'Branche', posted: 'Ver\u00f6ffentlicht am', expired: 'Abgelaufen am' },
  fr: { heading: "D\u00e9tails de l'offre", company: 'Entreprise', position: 'Poste', location: 'Lieu', salary: 'Salaire', contract: 'Type de contrat', sector: 'Secteur', posted: 'Publi\u00e9e le', expired: 'Expir\u00e9e le' },
} as const;

/** HTML fragments in page order; the caller joins them with `\n`. */
export function composeExpiredJobCoreParts(input: ExpiredJobCoreInput): string[] {
  const { locale, esc, hasRealTitle } = input;
  const labels = LABELS[locale];
  const parts: string[] = ['<div class="ft-expired-description">'];
  if (input.jobDescription.trim() || input.jobRequirements.length) {
    parts.push(renderJobDescriptionContent(input.jobDescription, locale, input.jobRequirements));
  }
  parts.push('</div>');

  const items: string[] = [];
  const item = (label: string, value: string) => items.push(`<li><strong>${label}:</strong> ${value}</li>`);
  if (input.jobCompany) item(labels.company, esc(input.jobCompany));
  item(labels.position, esc(input.jobTitle));
  if (input.jobLocation) item(labels.location, `${esc(input.jobLocation)}${hasRealTitle ? `, ${esc(input.displayCanton)}` : ''}`);
  if (input.salaryText) item(labels.salary, esc(input.salaryText));
  if (hasRealTitle && input.jobContract) item(labels.contract, esc(input.jobContract));
  if (hasRealTitle && input.jobSector) item(labels.sector, esc(input.jobSector));
  if (hasRealTitle && input.jobDatePosted) item(labels.posted, esc(input.jobDatePosted.slice(0, 10)));
  if (hasRealTitle && input.jobExpiredAt) item(labels.expired, esc(input.jobExpiredAt.slice(0, 10)));
  const heading = hasRealTitle ? labels.heading : input.unknownDetailsHeading;
  parts.push(`<section class="ft-expired-details"><h2>${esc(heading)}</h2><ul>${items.join('')}</ul></section>`);
  return parts;
}
