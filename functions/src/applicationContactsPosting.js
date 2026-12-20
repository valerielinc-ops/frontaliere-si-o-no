import { carriesContactDetails, companyCore, foldText, pageNamesPerson, usableSourceUrl } from './applicationContactsCore.js';

const LABEL = /^(per informazioni|persona di contatto|(?:ihre )?ansprechperson|kontakt|personne de contact|contact person|fragen beantwortet ihnen)(?=$|[\s:–—])/iu;
const CLOSED = /\b(?:job (?:is )?(?:expired|closed|no longer available)|position (?:has been filled|is no longer available)|annuncio (?:scaduto|ritirato|non più disponibile)|stelle (?:ist )?(?:besetzt|nicht mehr verfügbar)|offre (?:expirée|pourvue|n.est plus disponible)|bewerbungsfrist abgelaufen)\b/iu;
const OPPOSITION = /\b(?:nicht kontaktieren|keine kontaktaufnahme|bitte nicht (?:anrufen|anschreiben)|(?:please )?(?:do not|don.t) contact|ne pas contacter|non contattare|non (?:telefonare|chiamare))\b/iu;
export const postingOpposesContact = (text) => OPPOSITION.test(text);

const PLACEHOLDER = /\b(?:hr team|team hr|recruiting team|talent acquisition team|personalabteilung|human resources|contact person|john doe|jane doe|max mustermann|erika mustermann|nome cognome|vorname nachname|first name|last name|prenom nom|test user|placeholder|confidential)\b/iu;
const INTERMEDIARY = /\b(?:staffing|headhunt\w*|recruitment agency|agence de recrutement|agentur|personalvermittlung|agenzia|intermediari[oa]|on behalf of|im auftrag|per conto|pour le compte)\b/iu;
const NAME = /^(?:\p{Lu}[\p{L}\p{M}'’.-]+)(?: +(?:\p{Lu}[\p{L}\p{M}'’.-]+|de|di|van|von|du)){1,4}$/u;

const list = (value) => Array.isArray(value) ? value : value ? [value] : [];
const hasType = (item, type) => list(item?.['@type']).some((value) => value === type || value === `https://schema.org/${type}`);
const includesPhrase = (text, phrase) => Boolean(phrase && ` ${text} `.includes(` ${phrase} `));

function contactLines(text) {
  const contacts = [];
  let label = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim().replace(/^[-•]\s*/, '');
    if (!line) continue;
    const heading = LABEL.exec(line);
    if (heading) label = heading[1];
    const entry = heading ? line.slice(heading[0].length).replace(/^\s*[:–—]?\s*/, '') : line;
    if (!label || !entry) continue;
    const [name, role] = entry.replace(/\)$/, '').split(/\s+[(]|\s+[-–—]\s+|,\s*/, 2);
    if (!NAME.test(name)) {
      label = '';
      continue;
    }
    contacts.push({ name, role: role || label });
  }
  return contacts;
}

function postingMatches(posting, order) {
  const employer = companyCore(order.companyName);
  const organization = posting.hiringOrganization;
  if (!employer || companyCore(organization?.name) !== employer
    && !(hasType(organization, 'Person') && companyCore(organization?.worksFor?.name) === employer)) return false;
  const title = foldText(order.jobTitle);
  if (title && foldText(posting.title) !== title) return false;
  const id = String(order.jobId || '');
  const identifiers = list(posting.identifier).map((entry) => String(entry?.value ?? entry));
  if (id && identifiers.includes(id)) return true;
  // Site IDs can be namespaced independently of the external ATS.
  if (id && !id.includes(':') && identifiers.length) return false;
  const location = foldText(order.location);
  return Boolean(title && location && list(posting.jobLocation).some((place) =>
    foldText(place?.address?.addressLocality || place?.address) === location));
}

export function contactsFromPosting(page, { order, requestedUrl, nowMs, isRecent, observe = () => {} }) {
  const sourceUrl = usableSourceUrl(page?.finalUrl);
  if (!sourceUrl || !page?.text || CLOSED.test(page.text) || OPPOSITION.test(page.text)) return [];
  if (new URL(sourceUrl).origin !== new URL(requestedUrl).origin) return [];
  const postings = page.jobPostings || [];
  const matches = postings.filter((posting) => postingMatches(posting, order)
    && (!posting.url || usableSourceUrl(posting.url) === sourceUrl));
  if (matches.length > 1 || (postings.length && !matches.length)) return [];
  const posting = matches[0];
  if (postings.length > 1 && !posting?.url) return [];
  const expiry = posting?.validThrough;
  if (expiry && !(Date.parse(expiry) > nowMs)) return [];
  const date = posting?.datePosted || page.publishedOn;
  if (date && !isRecent(String(date).slice(0, 10), nowMs)) return [];
  const visible = page.postingBody;
  const employer = companyCore(order.companyName);
  const title = foldText(order.jobTitle);
  const location = foldText(order.location);
  const scoped = visible && (posting ? postings.length === 1 && foldText(visible.heading) === foldText(posting.title)
    : sourceUrl === requestedUrl && title && location && foldText(visible.heading) === title
      && includesPhrase(foldText(visible.text), employer) && includesPhrase(foldText(visible.text), location));
  if (!expiry && !page.hasPostingApply) return [];
  const description = posting?.descriptionText || '';
  if ([description, scoped ? visible.text : ''].some((value) => CLOSED.test(value) || OPPOSITION.test(value))) return [];
  const organization = posting?.hiringOrganization;
  const structured = [...list(posting?.applicationContact), ...list(organization?.contactPoint),
    ...(hasType(organization, 'Person') ? [organization] : [])].flatMap((contact) => {
    const person = contact;
    if (!person || (person.worksFor && companyCore(person.worksFor.name) !== employer)
      || (person.affiliation && companyCore(person.affiliation.name) !== employer)) return [];
    const role = person.jobTitle || contact.contactType;
    return typeof role === 'string' ? [{ name: person.name, role }] : [];
  });
  const candidates = [...structured, ...contactLines(description), ...contactLines(scoped ? visible.text : '')];
  if (!candidates.length) observe(description || scoped ? 'no_names_in_candidate_block' : 'unknown');
  const people = candidates
    .filter(({ name, role }) => typeof name === 'string' && NAME.test(name) && !PLACEHOLDER.test(foldText(name))
      && !carriesContactDetails(role) && !/[{}<>@]/.test(role)
      && (!INTERMEDIARY.test(role) || INTERMEDIARY.test(employer))
      && pageNamesPerson({ text: `${name}, ${role}`, name, role, company: order.companyName, scopedAttribution: true }).ok)
    .map(({ name, role }) => ({ name, role, sourceUrl, sourceTitle: order.jobTitle, sourceType: 'posting' }));
  return people;
}
