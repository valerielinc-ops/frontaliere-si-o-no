import type { Locale } from '@/services/i18n';
import { declaredJobContract } from '@/services/jobDataNormalization';
import { LONG_ONLINE_DAYS } from '@/services/jobAge';
import { salaryProvenanceSuffix } from '@/build-plugins/shared/salaryEstimateSuffix';

export interface JobSalaryMetadata {
 salaryMin?: number;
 salaryMax?: number;
 salarySource?: string;
 currency?: string;
 salaryCurrency?: string;
}

const CONTRACT_COPY: Record<string, Record<Locale, string>> = {
 'full-time': { it: 'Tempo pieno', en: 'Full-time', de: 'Vollzeit', fr: 'Temps plein' },
 'part-time': { it: 'Part-time', en: 'Part-time', de: 'Teilzeit', fr: 'Temps partiel' },
 temporary: { it: 'Temporaneo', en: 'Temporary', de: 'Temporär', fr: 'Temporaire' },
 contract: { it: 'Contratto/Progetto', en: 'Contract/Project', de: 'Vertrag/Projekt', fr: 'Contrat/Projet' },
 internship: { it: 'Stage', en: 'Internship', de: 'Praktikum', fr: 'Stage' },
 permanent: { it: 'Tempo indeterminato', en: 'Permanent', de: 'Unbefristet', fr: 'Durée indéterminée' },
 'fixed-term': { it: 'Tempo determinato', en: 'Fixed-term', de: 'Befristet', fr: 'Durée déterminée' },
 apprenticeship: { it: 'Apprendistato', en: 'Apprenticeship', de: 'Lehrstelle', fr: 'Apprentissage' },
};

export function formatJobSalary(job: JobSalaryMetadata, locale: Locale): string | null {
 const salaryMin = Number(job.salaryMin);
 if (!Number.isFinite(salaryMin) || salaryMin <= 0) return null;
 const salaryMax = Number(job.salaryMax);
 const min = (salaryMin / 1000).toFixed(0);
 const max = Number.isFinite(salaryMax) && salaryMax > 0 ? (salaryMax / 1000).toFixed(0) : null;
 const currency = job.currency ?? job.salaryCurrency ?? 'CHF';
 const range = max ? `${currency} ${min}k – ${max}k` : `${currency} ${min}k+`;
 const suffix = salaryProvenanceSuffix(job.salarySource, locale);
 return suffix ? `${range} ${suffix}` : range;
}

/** Label of the declared contract, the same one the job board shows; null when none is declared. */
export function formatJobContractLabel(contract: string | undefined, locale: Locale, title = ''): string | null {
 const declared = declaredJobContract(contract, title);
 if (!declared) return null;
 const copy = CONTRACT_COPY[contract === 'apprenticeship' ? contract : declared];
 return copy[locale] ?? copy.it;
}

export function formatDaysAgo(dateStr: string | undefined, locale: Locale): string | null {
 if (!dateStr) return null;
 const timestamp = new Date(dateStr).getTime();
 if (!Number.isFinite(timestamp)) return null;
 const diff = Math.floor((Date.now() - timestamp) / 86400000);
 if (diff < 0) return null;
 if (diff === 0) return locale === 'it' ? 'Oggi' : locale === 'de' ? 'Heute' : locale === 'fr' ? "Aujourd'hui" : 'Today';
 if (diff === 1) return locale === 'it' ? 'Ieri' : locale === 'de' ? 'Gestern' : locale === 'fr' ? 'Hier' : 'Yesterday';
 if (diff > LONG_ONLINE_DAYS) return locale === 'it' ? 'Online da tempo' : locale === 'de' ? 'Schon länger online' : locale === 'fr' ? 'En ligne depuis longtemps' : 'Online for a while';
 return locale === 'it' ? `${diff} giorni fa` : locale === 'de' ? `Vor ${diff} Tagen` : locale === 'fr' ? `Il y a ${diff} jours` : `${diff} days ago`;
}
