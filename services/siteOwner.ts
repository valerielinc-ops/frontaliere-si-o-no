/**
 * Who is responsible for the site, as shown on /chi-siamo/ (React and static
 * HTML). Only facts the owner gave on 2026-12-26: name, role, city, LinkedIn
 * profile. No postal address (owner's explicit choice, as in
 * functions/src/lib/dataControllerIdentity.js), and no article or tax
 * qualification is attributed to this person.
 *
 * Relative imports only: build plugins import this module too.
 */
import { PUBLIC_CONTACT_EMAIL } from './publicContact';

export const SITE_OWNER = {
  name: 'Valerie Linc',
  jobTitle: 'CEO',
  city: 'Lugano',
  linkedin: 'https://www.linkedin.com/in/valerie-linc-543715174/',
} as const;

type OwnerLocale = 'it' | 'en' | 'de' | 'fr';

const who = `${SITE_OWNER.name}, ${SITE_OWNER.jobTitle}`;

export const SITE_OWNER_COPY: Record<OwnerLocale, {
  title: string;
  line: string;
  bylines: string;
  linkedin: string;
  contact: string;
}> = {
  it: {
    title: 'Chi è responsabile del sito',
    line: `Responsabile del sito: ${who} di frontaliereticino.ch, ${SITE_OWNER.city}.`,
    bylines: 'Gli articoli sono firmati dalla Redazione Frontaliere Ticino; quelli degli autori ospiti portano il loro nome.',
    linkedin: 'Profilo LinkedIn',
    contact: 'Contatto',
  },
  en: {
    title: 'Who is responsible for the site',
    line: `Responsible for the site: ${who} of frontaliereticino.ch, ${SITE_OWNER.city}.`,
    bylines: 'Articles are signed by the Frontaliere Ticino newsroom; those by guest authors carry their name.',
    linkedin: 'LinkedIn profile',
    contact: 'Contact',
  },
  de: {
    title: 'Wer für die Website verantwortlich ist',
    line: `Verantwortlich für die Website: ${who} von frontaliereticino.ch, ${SITE_OWNER.city}.`,
    bylines: 'Artikel sind mit Redaktion Frontaliere Ticino gezeichnet; Beiträge von Gastautoren tragen deren Namen.',
    linkedin: 'LinkedIn-Profil',
    contact: 'Kontakt',
  },
  fr: {
    title: 'Qui est responsable du site',
    line: `Responsable du site : ${who} de frontaliereticino.ch, ${SITE_OWNER.city}.`,
    bylines: 'Les articles sont signés par la Rédaction Frontaliere Ticino ; ceux des auteurs invités portent leur nom.',
    linkedin: 'Profil LinkedIn',
    contact: 'Contact',
  },
};

/** The same section as static HTML, for the pre-rendered page. */
export function renderSiteOwnerHtml(locale: OwnerLocale, classes: { heading: string; link: string }): string[] {
  const copy = SITE_OWNER_COPY[locale];
  return [
    `<h2 class="${classes.heading}">${copy.title}</h2>`,
    `<p>${copy.line} <a class="${classes.link}" href="${SITE_OWNER.linkedin}" target="_blank" rel="noopener noreferrer">${copy.linkedin}</a>. ${copy.contact}: <a class="${classes.link}" href="mailto:${PUBLIC_CONTACT_EMAIL}">${PUBLIC_CONTACT_EMAIL}</a>. ${copy.bylines}</p>`,
  ];
}
