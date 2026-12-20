import { carriesContactDetails, foldText, isHrRole, usableSourceUrl } from './applicationContactsCore.js';
import { postingOpposesContact } from './applicationContactsPosting.js';

const NAVIGATION = /\b(?:team|equipe|kontakt|contatti|contacts?|jobs|karriere|carriere|lavora con noi|organigramm[ae]?|direzione|direction|geschaftsleitung)\b/;
const MANAGER = /\b(?:head|manager|responsabile|direttrice|direttore|leiter\w*|leitung|directeur|directrice|chef)\b/;
const COMMERCIAL = /\b(?:sales|commercial\w*|vendit\w*|vertrieb|kunden\w*|customer\w*|client\w*)\b/;
const NAME = /^\p{Lu}[\p{L}\p{M}'’-]+(?: +(?:\p{Lu}[\p{L}\p{M}'’-]+|de|di|van|von|du)){1,4}$/u;
const GENERIC = new Set(['assistant', 'senior', 'junior', 'manager', 'responsabile', 'head', 'coordinator', 'tecnico', 'tecnica']);

const words = (text) => foldText(text).split(' ').filter((word) => word.length > 3 && !GENERIC.has(word));
const contains = (text, phrase) => Boolean(phrase && ` ${foldText(text)} `.includes(` ${phrase} `));

export function officialUrl(value, domain) {
  const url = usableSourceUrl(value);
  if (!url || !domain) return '';
  const { hostname, port } = new URL(url);
  return !port && (hostname === domain || hostname.endsWith(`.${domain}`)) ? url : '';
}

export function officialLinks(page, domain, title) {
  return (page?.links || []).flatMap(({ href, label }) => {
    try {
      const url = new URL(href, page.finalUrl);
      const hint = foldText(`${label} ${url.pathname}`);
      if (!NAVIGATION.test(hint) && !words(title).some((word) => contains(hint, word))) return [];
      if (/\b(?:login|sign in|anmelden|accedi|connexion)\b/.test(hint)) return [];
      return [officialUrl(url.href, domain)].filter(Boolean);
    } catch {
      return [];
    }
  });
}

export function contactsFromOfficialPage(page, { order, employerDomain, nowMs, isRecent, ownsSite, observe = () => {} }) {
  const sourceUrl = officialUrl(page?.finalUrl, employerDomain);
  const location = foldText(order.location);
  if (!sourceUrl || !location || !ownsSite(page, order.companyName) || postingOpposesContact(page.text)
    || page.publicationDates?.some((date) => !isRecent(date, nowMs))) {
    if (page?.text) observe('unknown');
    return [];
  }
  const units = page.contactUnits;
  if (!Array.isArray(units)) observe('unknown');
  else if (!units.some(([name]) => NAME.test(name) && !MANAGER.test(foldText(name)) && !isHrRole(name))) {
    observe('no_names_in_candidate_block');
  }
  const people = (units || []).flatMap(([name, role, site, organization]) => {
    const eligible = isHrRole(role) || (MANAGER.test(foldText(role)) && words(order.jobTitle).some((word) => contains(role, word)));
    if (!NAME.test(name) || MANAGER.test(foldText(name)) || isHrRole(name) || !eligible
      || carriesContactDetails(role) || COMMERCIAL.test(foldText(role)) || foldText(site) !== location
      || (organization && foldText(organization) !== foldText(order.companyName))) return [];
    return [{ name, role, sourceUrl, sourceTitle: page.title, sourceType: 'official_page' }];
  });
  if (units?.length && !people.length && units.some(([name]) => NAME.test(name))) observe('unknown');
  return people.filter((person) => !people.some((other) => foldText(other.name) === foldText(person.name) && foldText(other.role) !== foldText(person.role)));
}
