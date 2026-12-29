/**
 * What a cross-border worker should check on the pages of one Ticino town by
 * contract type or sector. Each statement on training, pension and permit has
 * its official source; pay and contribution rates stay in the simulator, which
 * is updated every year.
 */
import { G_PERMIT_FACTS, G_PERMIT_SOURCE } from '../../services/crossBorderEmploymentFacts';
import type { JobLandingLocale, JobLandingTypeKey } from '../jobEditorialLanding';
import { escHtml } from './htmlEscape';

const LINK_CLASS = 's-U9K6Vf';
const link = (href: string, label: string) => `<a class="${LINK_CLASS}" href="${href}">${label}</a>`;

/** Fedlex, LPP/BVG: the entry threshold is a yearly salary with one employer (articles 2, 7 and 46). */
const pensionLaw = (locale: 'it' | 'de' | 'fr') => `https://www.fedlex.admin.ch/eli/cc/1983/797_797_797/${locale}`;

const TYPE_FACTS: Record<JobLandingTypeKey, Record<JobLandingLocale, string>> = {
  apprenticeship: {
    it: `La formazione professionale di base alterna azienda e scuola. Dura tre o quattro anni per l’attestato federale di capacità (AFC) e due anni per il certificato federale di formazione pratica (CFP). Nell’annuncio controlla quale titolo si ottiene, quando inizia il posto e quale scuola professionale si frequenta. Fonte: ${link('https://www.orientamento.ch/it/apprendistato-e-scuola/tutto-sullapprendistato/differenze-tra-cfp-e-afc', 'orientamento.ch')}.`,
    en: `Swiss apprenticeships alternate between a company and a vocational school. They take three or four years for the Federal Diploma of Vocational Education and Training (AFC in Italian) and two years for the Federal Certificate (CFP). In the listing, check which qualification you earn, when the position starts and which vocational school you attend. Source: ${link('https://www.orientamento.ch/it/apprendistato-e-scuola/tutto-sullapprendistato/differenze-tra-cfp-e-afc', 'orientamento.ch (in Italian)')}.`,
    de: `Die Lehre wechselt zwischen Betrieb und Berufsfachschule ab. Sie dauert drei oder vier Jahre bis zum eidgenössischen Fähigkeitszeugnis (EFZ) und zwei Jahre bis zum eidgenössischen Berufsattest (EBA). Prüfen Sie im Inserat, welcher Abschluss vorgesehen ist, wann die Lehrstelle beginnt und welche Berufsfachschule dazugehört. Quelle: ${link('https://www.berufsberatung.ch/de/lehre-und-schule/alles-ueber-die-lehre/unterschiede-zwischen-eba-und-efz', 'berufsberatung.ch')}.`,
    fr: `L’apprentissage alterne entreprise et école professionnelle. Il dure trois ou quatre ans pour le certificat fédéral de capacité (CFC) et deux ans pour l’attestation fédérale de formation professionnelle (AFP). Dans l’annonce, vérifiez quel titre est prévu, quand la place commence et quelle école professionnelle est fréquentée. Source : ${link('https://www.orientation.ch/fr/apprentissage-et-ecole/tout-sur-lapprentissage/differences-entre-lafp-et-le-cfc', 'orientation.ch')}.`,
  },
  internship: {
    it: 'Uno stage ha di solito una data di fine. Nell’annuncio controlla la durata, lo stipendio, se il posto è riservato a chi studia e se può proseguire con un contratto stabile. Prima di accettare chiedi anche chi segue lo stagista e quante ore di presenza sono previste.',
    en: 'An internship usually has an end date. In the listing, check how long it lasts, what it pays, whether it is reserved for students and whether it can lead to a permanent contract. Before accepting, also ask who supervises the intern and how many hours on site are expected.',
    de: 'Ein Praktikum ist meistens befristet. Prüfen Sie im Inserat die Dauer, den Lohn, ob die Stelle Studierenden vorbehalten ist und ob eine Festanstellung folgen kann. Fragen Sie vor der Zusage auch, wer das Praktikum betreut und wie viele Stunden vor Ort vorgesehen sind.',
    fr: 'Un stage a en général une date de fin. Dans l’annonce, vérifiez la durée, la rémunération, si la place est réservée aux étudiants et si un contrat stable peut suivre. Avant d’accepter, demandez aussi qui encadre le stage et combien d’heures de présence sont prévues.',
  },
  partTime: {
    it: `In Svizzera il tempo parziale si indica in percentuale, per esempio 50 %, 60 % o 80 %. Per la previdenza professionale (LPP) conta il salario annuo presso ogni datore di lavoro, non la percentuale: sotto la soglia di legge l’assicurazione non è obbligatoria, anche se due impieghi insieme la superano. Nell’annuncio controlla i giorni di presenza, perché ogni giorno in più è un viaggio in più. Fonte: ${link(pensionLaw('it'), 'LPP, articoli 2, 7 e 46')}.`,
    en: `In Switzerland part-time work is given as a percentage, for example 50%, 60% or 80%. For the occupational pension (LPP) what counts is the yearly salary with each employer, not the percentage: below the legal threshold the insurance is not compulsory, even if two jobs together exceed it. In the listing, check the days on site, because every extra day is an extra trip. Source: ${link(pensionLaw('it'), 'LPP, articles 2, 7 and 46 (in Italian)')}.`,
    de: `In der Schweiz wird Teilzeit als Pensum in Prozent angegeben, zum Beispiel 50 %, 60 % oder 80 %. Für die berufliche Vorsorge (BVG) zählt der Jahreslohn bei jedem Arbeitgeber, nicht das Pensum: Unter der gesetzlichen Schwelle ist die Versicherung nicht obligatorisch, auch wenn zwei Stellen zusammen darüber liegen. Prüfen Sie im Inserat die Präsenztage, denn jeder zusätzliche Tag ist eine zusätzliche Fahrt. Quelle: ${link(pensionLaw('de'), 'BVG, Artikel 2, 7 und 46')}.`,
    fr: `En Suisse, le temps partiel s’exprime en pourcentage, par exemple 50 %, 60 % ou 80 %. Pour la prévoyance professionnelle (LPP), c’est le salaire annuel auprès de chaque employeur qui compte, pas le pourcentage : sous le seuil légal, l’assurance n’est pas obligatoire, même si deux emplois réunis le dépassent. Dans l’annonce, vérifiez les jours de présence, car chaque jour de plus est un trajet de plus. Source : ${link(pensionLaw('fr'), 'LPP, articles 2, 7 et 46')}.`,
  },
};

const COPY: Record<JobLandingLocale, { audience: string; net: (place: string) => string }> = {
  it: {
    audience: 'per i frontalieri',
    net: (place) => `Se l’annuncio indica uno stipendio, controlla se è lordo e se è annuo o mensile. Il netto dipende dai contributi sociali e dall’imposta alla fonte: per i nuovi frontalieri la Svizzera trattiene l’80 % dell’imposta ordinaria e l’Italia tassa lo stesso reddito, con un credito per quanto già pagato. Calcola il netto con il ${link('/calcola-stipendio/', 'simulatore di stipendio')} e aggiungi i costi del viaggio verso ${place}: carburante, usura dell’auto e attese ai valichi.`,
  },
  en: {
    audience: 'for cross-border workers',
    net: (place) => `If the listing states a salary, check whether it is gross and whether it is yearly or monthly. Your take-home pay depends on social contributions and on tax at source: for new cross-border workers Switzerland withholds 80% of the ordinary tax and Italy taxes the same income, with a credit for what was already paid. Work out the net figure with the ${link('/en/calculate-salary/', 'salary simulator')} and add the cost of travelling to ${place}: fuel, wear on the car and queues at the border.`,
  },
  de: {
    audience: 'für Grenzgänger',
    net: (place) => `Nennt das Inserat einen Lohn, prüfen Sie, ob er brutto ist und ob er pro Jahr oder pro Monat gilt. Der Nettolohn hängt von den Sozialabgaben und der Quellensteuer ab: Bei neuen Grenzgängern behält die Schweiz 80 % der ordentlichen Steuer ein, und Italien besteuert dasselbe Einkommen unter Anrechnung der bereits bezahlten Steuer. Berechnen Sie den Nettolohn mit dem ${link('/de/gehalt-berechnen/', 'Lohnrechner')} und rechnen Sie die Fahrt nach ${place} dazu: Treibstoff, Abnutzung des Autos und Wartezeit an der Grenze.`,
  },
  fr: {
    audience: 'pour les frontaliers',
    net: (place) => `Si l’annonce indique un salaire, vérifiez s’il est brut et s’il est annuel ou mensuel. Le net dépend des cotisations sociales et de l’impôt à la source : pour les nouveaux frontaliers, la Suisse retient 80 % de l’impôt ordinaire et l’Italie impose le même revenu, avec un crédit pour l’impôt déjà payé. Calculez le net avec le ${link('/fr/calculer-salaire/', 'simulateur de salaire')} et ajoutez le coût du trajet vers ${place} : carburant, usure de la voiture et attente à la frontière.`,
  },
};

/**
 * @param offers the title of the page's own list, such as "Offerte di stage a Lugano"
 * @param typeKey set on the pages of a contract type, absent on those of a sector
 */
export function renderLocationFrontalierContext(args: {
  locale: JobLandingLocale;
  offers: string;
  location: string;
  typeKey?: JobLandingTypeKey;
}): string {
  const { locale, offers, location, typeKey } = args;
  const place = escHtml(location);
  const id = typeKey ? 'locTypeFrontalier' : 'locSectorFrontalier';
  return `<section class="s-KZc0LQ" aria-labelledby="${id}">
   <h2 class="s-iEVPhz" id="${id}">${escHtml(offers)} ${COPY[locale].audience}</h2>${typeKey ? `
   <p class="s-KwuhOL">${TYPE_FACTS[typeKey][locale]}</p>` : ''}
   <p class="s-KwuhOL">${G_PERMIT_FACTS[locale]} ${link(G_PERMIT_SOURCE, 'SPOP')}</p>
   <p class="s-E7ZJqo">${COPY[locale].net(place)}</p>
  </section>`;
}
