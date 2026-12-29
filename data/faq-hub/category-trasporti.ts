import type { FaqHubEntry } from './types';
import { BORDER_WAIT_CADENCE } from '../../scripts/lib/border-wait-cadence.mjs';
import {
  ARCOBALENO_ANNUAL_FROM_COMO_CHF as FROM_COMO,
  ARCOBALENO_ANNUAL_SOURCE_URL,
  ARCOBALENO_ANNUAL_ZONES_CHF as ZONES,
  ARCOBALENO_COMPANY_PASS as COMPANY,
  ARCOBALENO_COMPANY_SOURCE_URL,
  ARCOBALENO_FARES_VALID_FROM,
  ARCOBALENO_LUGANO_COMO,
  ARCOBALENO_ZONES_SOURCE_URL,
} from '../../services/arcobalenoFares';
import { formatInteger, type SimulationFaqLocale } from '../../services/seo/simulationFaq';

const FARES_FROM = ARCOBALENO_FARES_VALID_FROM.split('-').reverse().join('.');

/** Cifre del listino Arcobaleno nel formato della lingua. */
const fares = (locale: SimulationFaqLocale) => ({
  oneZone: formatInteger(ZONES.adult.one, locale),
  twoZones: formatInteger(ZONES.adult.two, locale),
  network: formatInteger(ZONES.adult.allFromEight, locale),
  youthOneZone: formatInteger(ZONES.youth.one, locale),
  youthNetwork: formatInteger(ZONES.youth.allFromEight, locale),
  comoChiasso: formatInteger(FROM_COMO.chiassoOrMendrisio, locale),
  comoLugano: formatInteger(ARCOBALENO_LUGANO_COMO.annualCHF, locale),
});
const FARES = { it: fares('it'), en: fares('en'), de: fares('de'), fr: fares('fr') };

/**
 * FAQ hub — category "trasporti" (AE-5, 10/100).
 *
 * Scope: auto (bollo, dogana, targa CH), treno (GA, abbonamenti),
 * assicurazione auto, carpooling, pendolarismo.
 */
export const FAQ_trasporti: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'trasporti-auto-italiana-lavoro-ch',
    category: 'trasporti',
    question: {
      it: 'Posso usare la mia auto italiana per andare a lavoro in Svizzera?',
      en: 'Can I use my Italian-plated car to commute to work in Switzerland?',
      de: 'Darf ich mein Auto mit italienischem Kennzeichen zur Arbeit in der Schweiz benutzen?',
      fr: 'Puis-je utiliser ma voiture immatriculée en Italie pour me rendre au travail en Suisse ?',
    },
    titleShort: {
      de: 'Darf ich mit italienischem Kennzeichen in die Schweiz pendeln?',
      fr: 'Voiture immatriculée en Italie : puis-je travailler en Suisse ?',
    },
    answer: {
      it:
        "Sì. Con il permesso G l'auto resta immatricolata in Italia e puoi usarla per andare al lavoro. La dogana svizzera guarda all'uso complessivo: fino a sei mesi in totale nell'anno non servono formalità. Oltre, per esempio per lavoro, l'UDSC chiede l'autorizzazione per un veicolo non sdoganato, il modulo 15.30, che si ottiene a un ufficio doganale presidiato [fonte: UDSC, veicoli non sdoganati]. L'UDSC non spiega come si contano i rientri quotidiani dei frontalieri: chiedi alla dogana per il tuo caso. La polizza RC italiana vale anche in Svizzera e la Carta Verde non è necessaria [fonte: Ufficio centrale italiano, UCI]. Sulle autostrade e semiautostrade svizzere soggette alla tassa serve una vignetta valida, adesiva oppure elettronica, al prezzo di CHF 40. Se compri un'auto in Svizzera e la porti in Italia per usarla lì, devi importarla e immatricolarla in Italia.",
      en:
        "Yes. With a G permit the car stays registered in Italy and you can use it to get to work. Swiss customs looks at total use: up to six months in total over a year, no formalities are needed. Beyond that, for example for work, customs requires an authorisation for an uncleared vehicle, form 15.30, issued at a staffed customs office [source: FOCBS, uncleared vehicles]. Customs does not explain how the daily trips of cross-border workers are counted, so ask about your own case. The Italian liability policy is also valid in Switzerland and no Green Card is needed [source: Italian Central Bureau, UCI]. Swiss motorways and expressways subject to the charge require a valid vignette, either a sticker or an e-vignette, for CHF 40. If you buy a car in Switzerland and take it to Italy to use it there, you must import it and register it in Italy.",
      de:
        "Ja. Mit dem Ausweis G bleibt das Auto in Italien zugelassen, und Sie dürfen damit zur Arbeit fahren. Der Schweizer Zoll schaut auf die gesamte Benutzung: Bis insgesamt sechs Monate im Jahr sind keine Formalitäten nötig. Darüber hinaus, zum Beispiel für die Arbeit, verlangt das BAZG eine Bewilligung für ein unverzolltes Fahrzeug, das Formular 15.30, das eine besetzte Zollstelle ausstellt [Quelle: BAZG, unverzollte Fahrzeuge]. Wie die täglichen Fahrten von Grenzgängern gezählt werden, erklärt das BAZG nicht: Fragen Sie beim Zoll für Ihren Fall nach. Die italienische Haftpflichtversicherung gilt auch in der Schweiz, eine Grüne Karte ist nicht nötig [Quelle: Italienisches Büro der Grünen Karte, UCI]. Für abgabepflichtige Schweizer Autobahnen und Autostrassen braucht es eine gültige Klebe- oder E-Vignette für CHF 40. Wer ein Auto in der Schweiz kauft und es in Italien benutzen will, muss es einführen und in Italien zulassen.",
      fr:
        "Oui. Avec le permis G, la voiture reste immatriculée en Italie et vous pouvez l'utiliser pour aller au travail. La douane suisse regarde l'utilisation totale : jusqu'à six mois au total sur une année, aucune formalité n'est nécessaire. Au-delà, par exemple pour le travail, l'OFDF exige une autorisation pour véhicule non dédouané, le formulaire 15.30, délivré par un bureau de douane occupé [source : OFDF, véhicules non dédouanés]. L'OFDF n'explique pas comment se comptent les trajets quotidiens des frontaliers : posez la question à la douane pour votre cas. L'assurance RC italienne est valable aussi en Suisse et la Carte Verte n'est pas nécessaire [source : Bureau central italien, UCI]. Sur les autoroutes et semi-autoroutes suisses soumises à la redevance, une vignette valide est obligatoire, au prix de CHF 40, en version autocollante ou électronique. Si vous achetez une voiture en Suisse pour l'utiliser en Italie, vous devez l'importer et l'immatriculer en Italie.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/trasferire-auto-svizzera/',
          en: '/en/cross-border-guide/transfer-car-to-switzerland/',
          de: '/de/grenzgaenger-ratgeber/auto-in-schweiz-ummelden/',
          fr: '/fr/guide-frontalier/transferer-voiture-suisse/',
        },
        label: {
          it: 'Trasferimento auto CH-IT',
          en: 'CH-IT car transfer',
          de: 'Auto-Transfer CH-IT',
          fr: 'Transfert voiture CH-IT',
        },
      },
    ],
    sourcesCheckedAt: '2026-12-29',
    sources: [
      'https://www.bazg.admin.ch/it/utilizzo-veicoli-non-sdoganati-svizzera',
      'https://ucimi.it/carta-verde/',
      'https://www.bazg.admin.ch/it/contrassegno-autostrade-svizzere-due-tipi',
    ],
  },
  {
    id: 'trasporti-vignetta-autostradale',
    category: 'trasporti',
    question: {
      it: 'La vignetta autostradale svizzera è obbligatoria per i frontalieri?',
      en: 'Is the Swiss motorway vignette mandatory for cross-border workers?',
      de: 'Ist die Schweizer Autobahnvignette für Grenzgänger obligatorisch?',
      fr: 'La vignette autoroutière suisse est-elle obligatoire pour les frontaliers ?',
    },
    titleShort: {
      it: 'Vignetta autostradale svizzera obbligatoria per i frontalieri?',
      fr: 'Vignette autoroutière suisse obligatoire pour les frontaliers ?',
    },
    answer: {
      it:
        "Sì, per circolare sulle autostrade e semi-autostrade svizzere (rete nazionale) serve la vignetta (art. 1 LVA, RS 741.71) [fonte: Fedlex LVA]. La vignetta 2027 costa CHF 40 e copre il periodo dal 1° dicembre 2026 al 31 gennaio 2028. La vignetta 2026 vale fino al 31 gennaio 2027 incluso. Dal 1° febbraio 2027 la vignetta 2026 non è più valida sulle strade soggette alla tassa. Si sceglie tra la versione adesiva, legata al veicolo, e quella elettronica, legata alla targa. La versione elettronica è valida dall'acquisto sul portale ufficiale Via. La mancata vignetta comporta multa di CHF 200 + obbligo di acquisto. Non esiste tariffa ridotta per frontalieri. Se si evita l'autostrada (es. via Chiasso superficie) non serve. Il rimborso della vignetta da parte del datore di lavoro è esentasse se legato a spostamenti per servizio.",
      en:
        "Yes, to use Swiss motorways and semi-motorways (national network) the vignette is required (LVA art. 1, RS 741.71) [source: Fedlex LVA]. The 2027 vignette costs CHF 40 and covers the period from 1 December 2026 through 31 January 2028. The 2026 vignette remains valid through 31 January 2027. From 1 February 2027, the 2026 vignette is no longer valid on roads subject to the charge. Choose either a sticker linked to the vehicle or an e-vignette linked to the licence plate. The e-vignette is valid from purchase on the official Via portal. Missing vignette: CHF 200 fine + compulsory purchase. No reduced rate for cross-border workers. Surface routes (e.g. via Chiasso-Mendrisio) are exempt. Vignette reimbursement by the employer for business trips is tax-free.",
      de:
        "Ja, für Schweizer Autobahnen und Halbautobahnen ist die Vignette erforderlich (NSAG Art. 1, SR 741.71) [Quelle: Fedlex NSAG]. Die Vignette 2027 kostet CHF 40 und gilt für den Zeitraum vom 1. Dezember 2026 bis zum 31. Januar 2028. Die Vignette 2026 gilt bis einschliesslich 31. Januar 2027. Ab dem 1. Februar 2027 ist die Vignette 2026 auf abgabepflichtigen Strassen nicht mehr gültig. Zur Wahl stehen die fahrzeuggebundene Klebevignette und die an das Kontrollschild gebundene E-Vignette. Die E-Vignette gilt ab dem Kauf im offiziellen Via-Portal. Fehlende Vignette: CHF 200 Busse + Kaufpflicht. Keine Grenzgängerermässigung. Ohne Autobahn (z. B. oberirdisch Chiasso-Mendrisio) keine Pflicht. Vignetten-Rückerstattung durch Arbeitgeber für Geschäftsfahrten steuerfrei.",
      fr:
        "Oui, pour circuler sur les autoroutes et semi-autoroutes suisses la vignette est requise (LVA art. 1, RS 741.71) [source : Fedlex LVA]. La vignette 2027 coûte CHF 40 et couvre la période du 1er décembre 2026 au 31 janvier 2028. La vignette 2026 reste valable jusqu'au 31 janvier 2027 inclus. Dès le 1er février 2027, la vignette 2026 n'est plus valable sur les routes soumises à la redevance. Il existe deux formats au choix, la vignette autocollante liée au véhicule et la vignette électronique liée à la plaque. La vignette électronique est valable dès son achat sur le portail officiel Via. Absence : CHF 200 d'amende + achat obligatoire. Aucun tarif réduit. Trajets sur route ordinaire (Chiasso-Mendrisio) exemptés. Remboursement par l'employeur pour déplacement professionnel : non imposable.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2011/577/it',
      'https://www.bazg.admin.ch/it/newnsb/h0U0OwM51lug',
      'https://www.via.admin.ch/',
    ],
  },
  {
    id: 'trasporti-abbonamento-ga-generale',
    category: 'trasporti',
    question: {
      it: 'Conviene l\'abbonamento generale FFS per un frontaliere?',
      en: 'Is the SBB GA travelcard worthwhile for a cross-border worker?',
      de: 'Lohnt sich das SBB-Generalabonnement für einen Grenzgänger?',
      fr: 'L\'abonnement général CFF vaut-il la peine pour un frontalier ?',
    },
    answer: {
      it:
        "L'AG (Generalabonnement, abbonamento generale) per adulti in 2ª classe costa CHF 4.095 all'anno con pagamento annuale, prezzi validi dal 13 dicembre 2026 (vale su FFS, treni regionali, battelli, autopostali) [fonte: FFS, sbb.ch, letto il 24 dicembre 2026]. Chi fa solo la tratta di lavoro confronti prima il prezzo con l'abbonamento di percorso (Punto-a-Punto) o multitratta («Step») per il proprio tragitto. L'abbonamento metà-prezzo (CHF 195 al primo acquisto, CHF 175 al rinnovo senza interruzione, per chi ha almeno 25 anni) dimezza i biglietti singoli e conviene per viaggi occasionali. Per frontalieri italiani esiste il biglietto Ticino Ticket gratuito solo per turisti in albergo. Il datore di lavoro può rimborsare parzialmente l'abbonamento come indennità trasporto (esentasse se non supera il costo documentato).",
      en:
        "The GA (Generalabonnement) costs CHF 4,095 per year in 2nd class for adults with annual payment, prices valid from 13 December 2026 (SBB, regional trains, boats, PostBus) [source: SBB, sbb.ch, read on 24 December 2026]. If you only travel your commute, first compare it with a point-to-point or Step multi-route pass for your own route. The half-fare card (CHF 195 on first purchase, CHF 175 on uninterrupted renewal, age 25 and over) halves single tickets — good for occasional travel. The free Ticino Ticket is for hotel tourists only. The employer may partially reimburse the pass as a transport allowance (tax-free if documented).",
      de:
        "Das GA (Generalabonnement) kostet für Erwachsene in der 2. Klasse CHF 4'095 pro Jahr bei jährlicher Zahlung, Preise gültig ab 13. Dezember 2026 (SBB, Regionalbahnen, Schiffe, Postauto) [Quelle: SBB, sbb.ch, gelesen am 24. Dezember 2026]. Wer nur den Arbeitsweg fährt, vergleicht zuerst mit dem Streckenabonnement (Punto-a-Punto) oder Step für die eigene Strecke. Das Halbtax (CHF 195 beim ersten Kauf, CHF 175 bei Erneuerung ohne Unterbruch, ab 25 Jahren) halbiert Einzelbillette — gut für Gelegenheitsreisen. Das kostenlose Ticino Ticket ist nur für Hotelgäste. Der Arbeitgeber kann Teil erstatten (steuerfrei wenn belegt).",
      fr:
        "L'AG (abonnement général) coûte CHF 4 095 par an en 2e classe pour les adultes avec paiement annuel, prix valables dès le 13 décembre 2026 (CFF, trains régionaux, bateaux, CarPostal) [source : CFF, sbb.ch, consulté le 24 décembre 2026]. Pour le seul trajet domicile-travail, comparez d'abord avec l'abonnement de parcours (Punto-a-Punto) ou Step pour votre propre trajet. L'abonnement demi-tarif (CHF 195 au premier achat, CHF 175 au renouvellement sans interruption, dès 25 ans) divise par deux les billets simples. Le Ticino Ticket gratuit est réservé aux touristes hôtels. L'employeur peut rembourser en partie (hors taxe si justifié).",
    },
    sources: [
      'https://www.sbb.ch/en/offers/ga-travelcard-adults',
      'https://www.sbb.ch/en/offers/half-fare-travelcard',
    ],
  },
  {
    id: 'trasporti-carpooling-parcheggi',
    category: 'trasporti',
    question: {
      it: 'Esistono parcheggi scambiatori e carpooling per frontalieri?',
      en: 'Are there park-and-ride and carpooling options for cross-border workers?',
      de: 'Gibt es Park-&-Ride und Carpooling-Angebote für Grenzgänger?',
      fr: 'Y a-t-il des parkings relais et du covoiturage pour frontaliers ?',
    },
    titleShort: {
      en: 'Park-and-ride and carpooling options for cross-border workers?',
    },
    answer: {
      it:
        `Sì. La Rete dei parcheggi scambiatori (park&rail/park&ride) del Canton Ticino offre 12 strutture principali a Mendrisio, Chiasso, Balerna, Bellinzona, Lugano [fonte: TI.ch, mobilità]. Abbonamento annuale CHF 480 a Mendrisio FFS, CHF 720 a Lugano Cornaredo. Per carpooling la piattaforma ufficiale è Hitchhiker.ch (gratuita) e BlaBlaCar usata da frontalieri su tratte Como-Lugano, Varese-Lugano. Il datore di lavoro può organizzare navette aziendali (es. CSCS Manno, AlpTransit Bodio) e beneficiare di incentivi fiscali cantonali per la «mobilità aziendale». Per il trasporto pubblico esiste l'abbonamento Arcobaleno aziendale: se l'azienda ne ordina almeno ${COMPANY.minPasses} all'anno e paga almeno il ${COMPANY.employerMinPercent}% del prezzo, la comunità tariffale aggiunge un altro ${COMPANY.networkPercent}%.`,
      en:
        `Yes. The Ticino cantonal park-and-ride network offers 12 main hubs in Mendrisio, Chiasso, Balerna, Bellinzona and Lugano [source: TI.ch, mobility]. Annual subscription CHF 480 at Mendrisio SBB, CHF 720 at Lugano Cornaredo. Official carpooling platform: Hitchhiker.ch (free) and BlaBlaCar on Como-Lugano and Varese-Lugano. The employer may run shuttles (e.g. CSCS Manno, AlpTransit Bodio) and benefit from cantonal tax incentives for corporate mobility. For public transport there is the Arcobaleno company pass: if the company orders at least ${COMPANY.minPasses} a year and pays at least ${COMPANY.employerMinPercent}% of the price, the fare network adds another ${COMPANY.networkPercent}%.`,
      de:
        `Ja. Das Tessiner P&R-Netz bietet 12 Hauptstandorte in Mendrisio, Chiasso, Balerna, Bellinzona und Lugano [Quelle: TI.ch Mobilität]. Jahresabo CHF 480 in Mendrisio SBB, CHF 720 in Lugano Cornaredo. Offizielle Fahrgemeinschaftsplattform: Hitchhiker.ch (gratis) und BlaBlaCar auf Como-Lugano und Varese-Lugano. Arbeitgeber können Pendelbusse einsetzen (CSCS Manno, AlpTransit Bodio) und kantonale Steueranreize nutzen. Für den öffentlichen Verkehr gibt es das Arcobaleno-Firmenabo: Bestellt der Betrieb mindestens ${COMPANY.minPasses} Abos im Jahr und zahlt mindestens ${COMPANY.employerMinPercent} % des Preises, übernimmt der Tarifverbund weitere ${COMPANY.networkPercent} %.`,
      fr:
        `Oui. Le réseau tessinois de parcs-relais offre 12 sites principaux à Mendrisio, Chiasso, Balerna, Bellinzone et Lugano [source : TI.ch mobilité]. Abonnement annuel CHF 480 à Mendrisio CFF, CHF 720 à Lugano Cornaredo. Plateforme officielle de covoiturage : Hitchhiker.ch (gratuit) et BlaBlaCar sur Como-Lugano et Varese-Lugano. L'employeur peut organiser des navettes (CSCS Manno, AlpTransit Bodio) et bénéficier d'incitations fiscales cantonales. Pour les transports publics, il existe l'abonnement Arcobaleno d'entreprise : si l'entreprise en commande au moins ${COMPANY.minPasses} par an et paie au moins ${COMPANY.employerMinPercent} % du prix, la communauté tarifaire ajoute ${COMPANY.networkPercent} %.`,
    },
    sources: [
      'https://www4.ti.ch/dt/dstm/divisione',
      ARCOBALENO_COMPANY_SOURCE_URL,
    ],
  },
  {
    id: 'trasporti-bollo-auto-italia',
    category: 'trasporti',
    question: {
      it: 'Devo pagare il bollo auto italiano se lavoro in Svizzera?',
      en: 'Do I pay Italian car tax if I work in Switzerland?',
      de: 'Muss ich die italienische Kfz-Steuer zahlen, wenn ich in der Schweiz arbeite?',
      fr: 'Dois-je payer la taxe auto italienne si je travaille en Suisse ?',
    },
    titleShort: {
      de: 'Muss ich als Grenzgänger die italienische Kfz-Steuer zahlen?',
    },
    answer: {
      it:
        "Sì. Il bollo lo paga chi risulta proprietario dell'auto al Pubblico registro automobilistico quando scade il termine di pagamento, e di regola lo gestisce la Regione [fonte: Agenzia delle Entrate]. Lavorare in Svizzera non cambia nulla: non c'è un'esenzione per i frontalieri. L'auto aziendale svizzera è invece intestata al datore di lavoro. Se la usi anche in privato, il certificato di salario riporta di regola lo 0,9 % del prezzo d'acquisto al mese, almeno CHF 150 [fonte: AFC, guida al certificato di salario 2026]. In Italia puoi guidarla per il tragitto casa-lavoro e per i compiti previsti dal contratto: altri usi privati, come il fine settimana, non rientrano nell'esenzione doganale [fonte: Reg. UE 2015/2446, art. 215]. L'Agenzia delle dogane chiede di presentare prima un'istanza all'ufficio di Como, Varese o Tirano. Se ne disponi per più di 30 giorni nell'anno, va registrata anche nell'elenco dei veicoli esteri, il REVE [fonte: Codice della strada, art. 93-bis].",
      en:
        "Yes. Italian car tax is paid by whoever is listed as the owner in the public vehicle register when the payment deadline expires, and it is normally run by the region [source: Agenzia delle Entrate]. Working in Switzerland changes nothing: there is no exemption for cross-border workers. A Swiss company car is registered to the employer instead. If you also use it privately, the salary certificate normally shows 0.9% of the purchase price per month, at least CHF 150 [source: ESTV, 2026 salary certificate guide]. In Italy you may drive it between home and work and for the duties set out in your contract: other private use, such as weekends, is not covered by the customs exemption [source: EU Reg. 2015/2446, art. 215]. The Italian customs agency asks you to apply first to its office in Como, Varese or Tirano. If the car is at your disposal for more than 30 days in a year, it must also be entered in the register of foreign vehicles, REVE [source: Italian highway code, art. 93-bis].",
      de:
        "Ja. Die italienische Kfz-Steuer zahlt, wer bei Ablauf der Zahlungsfrist im öffentlichen Fahrzeugregister als Eigentümer steht; zuständig ist in der Regel die Region [Quelle: Agenzia delle Entrate]. Die Arbeit in der Schweiz ändert daran nichts: Eine Befreiung für Grenzgänger gibt es nicht. Ein Schweizer Firmenwagen ist dagegen auf den Arbeitgeber zugelassen. Nutzen Sie ihn auch privat, stehen im Lohnausweis in der Regel 0,9 % des Kaufpreises pro Monat, mindestens CHF 150 [Quelle: ESTV, Wegleitung zum Lohnausweis 2026]. In Italien dürfen Sie ihn für den Arbeitsweg und für die im Vertrag vorgesehenen Aufgaben fahren: Andere private Fahrten, etwa am Wochenende, sind von der Zollbefreiung nicht gedeckt [Quelle: EU-VO 2015/2446, Art. 215]. Die italienische Zollagentur verlangt vorher einen Antrag beim Amt in Como, Varese oder Tirano. Steht Ihnen das Auto mehr als 30 Tage im Jahr zur Verfügung, gehört es auch ins Verzeichnis ausländischer Fahrzeuge, REVE [Quelle: italienische Strassenverkehrsordnung, Art. 93-bis].",
      fr:
        "Oui. La taxe automobile italienne est due par la personne inscrite comme propriétaire au registre public automobile à l'échéance du délai de paiement ; elle est en règle générale gérée par la région [source : Agenzia delle Entrate]. Travailler en Suisse n'y change rien : il n'existe pas d'exonération pour les frontaliers. La voiture suisse de l'entreprise est en revanche immatriculée au nom de l'employeur. Si vous l'utilisez aussi à titre privé, le certificat de salaire indique en règle générale 0,9 % du prix d'achat par mois, au moins CHF 150 [source : AFC, guide du certificat de salaire 2026]. En Italie, vous pouvez la conduire entre le domicile et le travail et pour les tâches prévues par le contrat : les autres trajets privés, comme le week-end, ne sont pas couverts par l'exonération douanière [source : Règl. UE 2015/2446, art. 215]. L'agence italienne des douanes demande de déposer d'abord une demande à son bureau de Côme, Varèse ou Tirano. Si vous en disposez plus de 30 jours dans l'année, elle doit aussi être inscrite au registre des véhicules étrangers, le REVE [source : code de la route italien, art. 93-bis].",
    },
    sourcesCheckedAt: '2026-12-29',
    sources: [
      'https://www.agenziaentrate.gov.it/portale/schede/pagamenti/bollo-auto/scheda-info-bollo-auto-2010-cittadini',
      'https://www.estv.admin.ch/dam/de/sd-web/afP1GDFr8gE3/dbst-form-lohna-wegleitung-2026-de.pdf',
      'https://eur-lex.europa.eu/eli/reg_del/2015/2446/oj',
      'https://www.adm.gov.it/portale/carta-doganale-viaggiatore',
      'https://aci.gov.it/codice-della-strada/art-93-bis/',
    ],
  },
  {
    id: 'trasporti-assicurazione-auto-frontaliere',
    category: 'trasporti',
    question: {
      it: 'Conviene assicurare l\'auto in Italia o in Svizzera?',
      en: 'Is it cheaper to insure the car in Italy or in Switzerland?',
      de: 'Lohnt sich die Autoversicherung in Italien oder in der Schweiz?',
      fr: 'Est-il plus avantageux d\'assurer la voiture en Italie ou en Suisse ?',
    },
    titleShort: {
      fr: 'Vaut-il mieux assurer la voiture en Italie ou en Suisse ?',
    },
    answer: {
      it:
        "Non si sceglie: l'assicurazione segue la targa. Un'auto con targa italiana si assicura in Italia (art. 122 del Codice delle assicurazioni, dlgs 209/2005) [fonte: Normattiva, dlgs 209/2005], una con targa svizzera in Svizzera. La polizza di responsabilità civile italiana copre anche la Svizzera e la Carta Verde non è necessaria [fonte: Ufficio centrale italiano, UCI]. Quando chiedi il preventivo dichiara che usi l'auto per lavorare in Svizzera: il premio e le condizioni li decide la compagnia, quindi confronta più offerte. In Svizzera la copertura minima della responsabilità civile è di CHF 5 milioni per sinistro [fonte: Fedlex, Ordinanza sull'assicurazione dei veicoli, art. 3]. Per l'auto aziendale svizzera la polizza la stipula il datore di lavoro.",
      en:
        "You do not get to choose: insurance follows the plates. A car with Italian plates is insured in Italy (Insurance Code, dlgs 209/2005, art. 122) [source: Normattiva, dlgs 209/2005], one with Swiss plates in Switzerland. The Italian liability policy also covers Switzerland and no Green Card is needed [source: Italian Central Bureau, UCI]. When you ask for a quote, state that you use the car to work in Switzerland: the insurer sets the premium and the terms, so compare several offers. In Switzerland the minimum liability cover is CHF 5 million per accident [source: Fedlex, motor insurance ordinance, art. 3]. For a Swiss company car, the employer takes out the policy.",
      de:
        "Man kann es sich nicht aussuchen: Die Versicherung folgt dem Kennzeichen. Ein Auto mit italienischem Kennzeichen wird in Italien versichert (italienischer Versicherungskodex, GD 209/2005, Art. 122) [Quelle: Normattiva, GD 209/2005], eines mit Schweizer Kennzeichen in der Schweiz. Die italienische Haftpflichtversicherung gilt auch in der Schweiz, eine Grüne Karte ist nicht nötig [Quelle: Italienisches Büro der Grünen Karte, UCI]. Geben Sie bei der Offerte an, dass Sie mit dem Auto zur Arbeit in die Schweiz fahren: Prämie und Bedingungen legt die Versicherung fest, vergleichen Sie also mehrere Angebote. In der Schweiz beträgt die Mindestdeckung der Haftpflicht CHF 5 Millionen pro Unfall [Quelle: Fedlex, Verkehrsversicherungsverordnung, Art. 3]. Beim Schweizer Firmenwagen schliesst der Arbeitgeber die Versicherung ab.",
      fr:
        "On ne choisit pas : l'assurance suit la plaque. Une voiture à plaques italiennes s'assure en Italie (code des assurances, décret 209/2005, art. 122) [source : Normattiva, décret 209/2005], une voiture à plaques suisses en Suisse. L'assurance RC italienne couvre aussi la Suisse et la Carte Verte n'est pas nécessaire [source : Bureau central italien, UCI]. En demandant un devis, déclarez que vous utilisez la voiture pour travailler en Suisse : la compagnie fixe la prime et les conditions, comparez donc plusieurs offres. En Suisse, la couverture minimale de la responsabilité civile est de CHF 5 millions par accident [source : Fedlex, ordonnance sur l'assurance des véhicules, art. 3]. Pour la voiture suisse de l'entreprise, c'est l'employeur qui conclut l'assurance.",
    },
    sourcesCheckedAt: '2026-12-29',
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-07;209',
      'https://ucimi.it/carta-verde/',
      'https://www.fedlex.admin.ch/eli/cc/1959/1271_1321_1317/it#art_3',
    ],
  },
  {
    id: 'trasporti-arcobaleno-abbonamento-ticino',
    category: 'trasporti',
    question: {
      it: 'Che cos\'è l\'abbonamento Arcobaleno e dove vale?',
      en: 'What is the Arcobaleno pass and where is it valid?',
      de: 'Was ist das Arcobaleno-Abonnement und wo gilt es?',
      fr: 'Qu\'est-ce que l\'abonnement Arcobaleno et où est-il valable ?',
    },
    answer: {
      it:
        `Arcobaleno è la comunità tariffale del Ticino e del Moesano: un solo abbonamento vale su tutti i mezzi che ne fanno parte, nelle zone che scegli [fonte: arcobaleno.ch, listino valido dal ${FARES_FROM}]. L'abbonamento annuale per adulti in 2a classe costa CHF ${FARES.it.oneZone} per 1 zona, CHF ${FARES.it.twoZones} per 2 zone e CHF ${FARES.it.network} da 8 zone in su, cioè per tutta la rete. Dai 6 ai 25 anni non compiuti costa CHF ${FARES.it.youthOneZone} per 1 zona e CHF ${FARES.it.youthNetwork} per tutta la rete. Questi prezzi valgono solo per la parte svizzera. Chi parte dall'Italia può prendere l'abbonamento transfrontaliero, valido anche sui treni regionali e suburbani di Trenord: da Como via Chiasso, per adulti in 2a classe, costa CHF ${FARES.it.comoChiasso} all'anno fino a Chiasso o Mendrisio e CHF ${FARES.it.comoLugano} fino a Lugano. Se la tua azienda aderisce all'abbonamento aziendale, paga almeno il ${COMPANY.employerMinPercent}% e la comunità tariffale aggiunge un altro ${COMPANY.networkPercent}%.`,
      en:
        `Arcobaleno is the fare network of Ticino and Moesano: a single pass covers all the services that belong to it, in the zones you choose [source: arcobaleno.ch, fares valid from ${FARES_FROM}]. The annual adult pass in 2nd class costs CHF ${FARES.en.oneZone} for 1 zone, CHF ${FARES.en.twoZones} for 2 zones and CHF ${FARES.en.network} from 8 zones up, which means the whole network. From age 6 until your 25th birthday it costs CHF ${FARES.en.youthOneZone} for 1 zone and CHF ${FARES.en.youthNetwork} for the whole network. These prices cover the Swiss part only. If you travel from Italy you can buy the cross-border pass, also valid on Trenord regional and suburban trains: from Como via Chiasso, for adults in 2nd class, it costs CHF ${FARES.en.comoChiasso} a year to Chiasso or Mendrisio and CHF ${FARES.en.comoLugano} to Lugano. If your company has joined the company pass scheme, it pays at least ${COMPANY.employerMinPercent}% and the fare network adds another ${COMPANY.networkPercent}%.`,
      de:
        `Arcobaleno ist der Tarifverbund des Tessins und des Moesano: Ein einziges Abo gilt in allen angeschlossenen Verkehrsmitteln in den gewählten Zonen [Quelle: arcobaleno.ch, Tarife gültig ab ${FARES_FROM}]. Das Jahresabo für Erwachsene in der 2. Klasse kostet CHF ${FARES.de.oneZone} für 1 Zone, CHF ${FARES.de.twoZones} für 2 Zonen und CHF ${FARES.de.network} ab 8 Zonen, also für das ganze Netz. Ab 6 Jahren und bis zum 25. Geburtstag kostet es CHF ${FARES.de.youthOneZone} für 1 Zone und CHF ${FARES.de.youthNetwork} für das ganze Netz. Diese Preise gelten nur für die Schweizer Strecke. Wer aus Italien anreist, kann das grenzüberschreitende Abo nehmen, das auch in den Regional- und S-Bahn-Zügen von Trenord gilt: Ab Como über Chiasso kostet es für Erwachsene in der 2. Klasse CHF ${FARES.de.comoChiasso} im Jahr bis Chiasso oder Mendrisio und CHF ${FARES.de.comoLugano} bis Lugano. Macht Ihr Betrieb beim Firmenabo mit, zahlt er mindestens ${COMPANY.employerMinPercent} % und der Tarifverbund weitere ${COMPANY.networkPercent} %.`,
      fr:
        `Arcobaleno est la communauté tarifaire du Tessin et du Moesano : un seul abonnement est valable dans tous les transports qui en font partie, dans les zones choisies [source : arcobaleno.ch, tarifs valables dès le ${FARES_FROM}]. L'abonnement annuel adulte en 2e classe coûte CHF ${FARES.fr.oneZone} pour 1 zone, CHF ${FARES.fr.twoZones} pour 2 zones et CHF ${FARES.fr.network} dès 8 zones, c'est-à-dire pour tout le réseau. De 6 ans jusqu'à la veille des 25 ans, il coûte CHF ${FARES.fr.youthOneZone} pour 1 zone et CHF ${FARES.fr.youthNetwork} pour tout le réseau. Ces prix ne couvrent que la partie suisse. Au départ de l'Italie, il existe l'abonnement transfrontalier, valable aussi dans les trains régionaux et suburbains de Trenord : de Côme via Chiasso, pour un adulte en 2e classe, il coûte CHF ${FARES.fr.comoChiasso} par an jusqu'à Chiasso ou Mendrisio et CHF ${FARES.fr.comoLugano} jusqu'à Lugano. Si votre entreprise a adhéré à l'abonnement d'entreprise, elle paie au moins ${COMPANY.employerMinPercent} % et la communauté tarifaire ajoute ${COMPANY.networkPercent} %.`,
    },
    sourcesCheckedAt: '2026-12-24',
    sources: [
      ARCOBALENO_ZONES_SOURCE_URL,
      ARCOBALENO_ANNUAL_SOURCE_URL,
      ARCOBALENO_COMPANY_SOURCE_URL,
    ],
  },
  {
    id: 'trasporti-dogana-acquisto-auto-ch',
    category: 'trasporti',
    question: {
      it: 'Se compro un\'auto in Svizzera posso portarla in Italia?',
      en: 'If I buy a car in Switzerland can I bring it to Italy?',
      de: 'Wenn ich ein Auto in der Schweiz kaufe, kann ich es nach Italien bringen?',
      fr: 'Si j\'achète une voiture en Suisse, puis-je la ramener en Italie ?',
    },
    titleShort: {
      de: 'Kann ich ein in der Schweiz gekauftes Auto nach Italien bringen?',
    },
    answer: {
      it:
        "Sì, ma devi importarla, perché la Svizzera non fa parte dell'Unione doganale europea. In Italia si pagano l'IVA al 22 % e il dazio, che per le automobili è di regola del 10 % [fonte: Agenzia delle dogane]. Chiedi all'Agenzia se l'origine dell'auto dà diritto a un dazio ridotto. Poi servono l'immatricolazione e le targhe italiane. Se invece trasferisci la residenza dalla Svizzera all'Italia, l'auto può entrare senza dazio come bene personale: devi averla usata per almeno sei mesi prima del trasloco, aver vissuto fuori dall'Unione europea per almeno dodici mesi di fila e dichiararla entro dodici mesi dall'arrivo. Deve restare per il tuo uso: per dodici mesi non puoi venderla o prestarla senza avvisare la dogana [fonte: Reg. CE 1186/2009, art. 3-8]. Per l'IVA chiedi conferma alla dogana. Chi si trasferisce in Italia con un'auto estera di proprietà deve immatricolarla entro tre mesi [fonte: Codice della strada, art. 93-bis].",
      en:
        "Yes, but you have to import it, because Switzerland is not part of the EU customs union. In Italy you pay 22% VAT and customs duty, normally 10% for cars [source: Agenzia Dogane]. Ask the agency whether the origin of the car entitles you to a lower duty. You then need Italian registration and plates. If instead you move your residence from Switzerland to Italy, the car can enter free of duty as personal property: you must have used it for at least six months before the move, have lived outside the European Union for at least twelve consecutive months and declare it within twelve months of arriving. It must stay for your own use: for twelve months you cannot sell or lend it without telling customs [source: EC Reg. 1186/2009, art. 3-8]. Ask customs to confirm the VAT treatment. Anyone moving to Italy with a foreign car they own must register it within three months [source: Italian highway code, art. 93-bis].",
      de:
        "Ja, aber Sie müssen es einführen, denn die Schweiz gehört nicht zur Zollunion der EU. In Italien fallen 22 % MwSt. und Zoll an, für Autos in der Regel 10 % [Quelle: Agenzia Dogane]. Fragen Sie dort nach, ob der Ursprung des Autos einen tieferen Zollsatz erlaubt. Danach braucht es die italienische Zulassung und italienische Kennzeichen. Verlegen Sie dagegen den Wohnsitz von der Schweiz nach Italien, kann das Auto als persönliches Gut zollfrei eingeführt werden: Sie müssen es vor dem Umzug mindestens sechs Monate benutzt, mindestens zwölf Monate ununterbrochen ausserhalb der EU gewohnt haben und es innert zwölf Monaten nach der Ankunft anmelden. Es muss für Ihren eigenen Gebrauch bleiben: Während zwölf Monaten dürfen Sie es nicht verkaufen oder ausleihen, ohne den Zoll zu informieren [Quelle: EG-VO 1186/2009, Art. 3-8]. Lassen Sie sich die Behandlung der MwSt. vom Zoll bestätigen. Wer mit einem eigenen ausländischen Auto nach Italien zieht, muss es innert drei Monaten zulassen [Quelle: italienische Strassenverkehrsordnung, Art. 93-bis].",
      fr:
        "Oui, mais vous devez l'importer, car la Suisse ne fait pas partie de l'union douanière européenne. En Italie, vous payez la TVA de 22 % et le droit de douane, en règle générale de 10 % pour les voitures [source : Agenzia Dogane]. Demandez-lui si l'origine de la voiture donne droit à un taux réduit. Il faut ensuite l'immatriculation et les plaques italiennes. Si vous transférez votre domicile de Suisse en Italie, la voiture peut entrer sans droit de douane comme bien personnel : vous devez l'avoir utilisée au moins six mois avant le déménagement, avoir vécu hors de l'Union européenne au moins douze mois consécutifs et la déclarer dans les douze mois suivant votre arrivée. Elle doit rester à votre usage : pendant douze mois, vous ne pouvez ni la vendre ni la prêter sans avertir la douane [source : Règl. CE 1186/2009, art. 3-8]. Pour la TVA, demandez confirmation à la douane. Celui qui s'installe en Italie avec une voiture étrangère lui appartenant doit l'immatriculer dans les trois mois [source : code de la route italien, art. 93-bis].",
    },
    sourcesCheckedAt: '2026-12-29',
    sources: [
      'https://www.adm.gov.it/portale/carta-doganale-viaggiatore',
      'https://eur-lex.europa.eu/eli/reg/2009/1186/oj',
      'https://aci.gov.it/codice-della-strada/art-93-bis/',
    ],
  },
  {
    id: 'trasporti-valichi-attese-tempi',
    category: 'trasporti',
    question: {
      it: 'Quanto tempo si perde ai valichi di confine nel pendolarismo frontaliere?',
      en: 'How much time do you lose at border crossings in cross-border commuting?',
      de: 'Wie viel Zeit verliert man an den Grenzübergängen im Grenzgängerverkehr?',
      fr: 'Combien de temps perd-on aux passages frontaliers en tant que frontalier ?',
    },
    titleShort: {
      it: 'Quanto tempo si perde ai valichi di confine da frontaliere?',
      en: 'How much time do cross-border commuters lose at border crossings?',
      de: 'Wie viel Zeit verlieren Grenzgänger an den Grenzübergängen?',
      fr: 'Combien de temps perd-on aux passages frontaliers ?',
    },
    answer: {
      it:
        `Dipende dal valico e dall’ora: non c’è un valore che valga sempre. Al mattino il traffico dei pendolari va verso il Ticino, nel tardo pomeriggio torna verso l’Italia; i valichi più trafficati sono Chiasso-Brogeda (autostrada), Chiasso Strada, Stabio-Gaggiolo e Ponte Tresa. ${BORDER_WAIT_CADENCE.it} Prima di partire guarda l’ultima misura e la sua ora nella pagina delle attese ai valichi, poi confrontala con quella di un valico vicino.`,
      en:
        `It depends on the crossing and the hour: no single figure always holds. Commuter traffic heads into Ticino in the morning and back to Italy in the late afternoon; the busiest crossings are Chiasso-Brogeda (motorway), Chiasso Strada, Stabio-Gaggiolo and Ponte Tresa. ${BORDER_WAIT_CADENCE.en} Before leaving, check the latest reading and its time on the border-wait page, then compare it with a nearby crossing.`,
      de:
        `Das hängt vom Übergang und von der Uhrzeit ab: Einen Wert, der immer gilt, gibt es nicht. Der Pendlerverkehr fliesst am Morgen ins Tessin und am späten Nachmittag zurück nach Italien; am stärksten belastet sind Chiasso-Brogeda (Autobahn), Chiasso Strada, Stabio-Gaggiolo und Ponte Tresa. ${BORDER_WAIT_CADENCE.de} Prüfen Sie vor der Abfahrt den letzten Messwert und seine Uhrzeit auf der Seite der Grenzwartezeiten und vergleichen Sie ihn mit einem Übergang in der Nähe.`,
      fr:
        `Cela dépend du passage et de l’heure : aucun chiffre ne vaut pour tous les jours. Le trafic des pendulaires va vers le Tessin le matin et repart vers l’Italie en fin d’après-midi ; les passages les plus chargés sont Chiasso-Brogeda (autoroute), Chiasso Strada, Stabio-Gaggiolo et Ponte Tresa. ${BORDER_WAIT_CADENCE.fr} Avant de partir, regardez la dernière mesure et son heure sur la page des attentes aux passages, puis comparez-la à celle d’un passage voisin.`,
    },
    relatedLinks: [
      {
        href: {
          it: '/traffico-dogane/',
          en: '/en/border-wait/',
          de: '/de/wartezeit-grenze/',
          fr: '/fr/temps-attente-douane/',
        },
        label: {
          it: 'Tempi di attesa ai valichi',
          en: 'Border crossing times',
          de: 'Wartezeiten an der Grenze',
          fr: 'Temps d\'attente aux passages',
        },
      },
    ],
    sources: [
      'https://www4.ti.ch/dt/dstm/divisione',
    ],
  },
  {
    id: 'trasporti-costi-deduzione-fiscale',
    category: 'trasporti',
    question: {
      it: 'Posso dedurre fiscalmente i costi di trasporto casa-lavoro?',
      en: 'Can I deduct commuting costs from tax?',
      de: 'Kann ich Fahrtkosten zwischen Wohnort und Arbeit steuerlich absetzen?',
      fr: 'Puis-je déduire les frais de transport domicile-travail ?',
    },
    titleShort: {
      de: 'Kann ich die Fahrtkosten für den Arbeitsweg steuerlich absetzen?',
    },
    answer: {
      it:
        "In Svizzera la deduzione è limitata: l'art. 26 LIFD consente di dedurre le spese di trasporto necessarie fino a un massimo di CHF 3.300/anno per la federale (art. 26 cpv. 1 lett. a LIFD) [fonte: Fedlex LIFD]. In Ticino il massimo cantonale è CHF 10.000 (tariffa km CHF 0,70 o abbonamento effettivo). Per i frontalieri le aliquote dell'imposta alla fonte contengono già deduzioni forfettarie: le spese effettive di trasporto non si possono aggiungere, perché l'Accordo esclude la tassazione ordinaria ulteriore e il trasporto non è tra le spese per cui il Ticino ammette il ricalcolo. In Italia le spese di trasporto casa-lavoro non sono ordinariamente deducibili per dipendenti (art. 51 TUIR le include nel salario). Conservare ricevute abbonamento e km (diario chilometrico).",
      en:
        "In Switzerland the deduction is capped: LIFD art. 26 allows necessary transport expenses up to CHF 3,300/year for federal tax (art. 26 para. 1 lit. a LIFD) [source: Fedlex LIFD]. Ticino cantonal maximum CHF 10,000 (CHF 0.70/km or actual pass). For cross-border workers the tax-at-source rates already include flat-rate deductions: actual travel costs cannot be added, because the Agreement rules out subsequent ordinary assessment and transport is not among the costs for which Ticino allows a recalculation. In Italy commuting costs are not ordinarily deductible for employees (TUIR art. 51 includes them in salary). Keep pass receipts and mileage log.",
      de:
        "In der Schweiz Abzug begrenzt: DBG Art. 26 Abs. 1 Bst. a erlaubt notwendige Fahrtkosten bis CHF 3'300/Jahr für die direkte Bundessteuer [Quelle: Fedlex DBG]. Tessin kantonal max. CHF 10'000 (CHF 0,70/km oder effektives Abo). Bei Grenzgängern enthalten die Quellensteuersätze bereits Pauschalabzüge: Die effektiven Fahrtkosten lassen sich nicht zusätzlich abziehen, weil das Abkommen die nachträgliche ordentliche Veranlagung ausschliesst und das Tessin für Fahrtkosten keine Neuberechnung zulässt. In Italien sind Fahrtkosten nicht abziehbar (TUIR Art. 51). Belege aufbewahren.",
      fr:
        "En Suisse la déduction est plafonnée : LIFD art. 26 al. 1 let. a admet les frais de transport nécessaires jusqu'à CHF 3 300/an pour l'IFD [source : Fedlex LIFD]. Maximum cantonal tessinois CHF 10 000 (CHF 0,70/km ou abo effectif). Pour les frontaliers, les taux de l'impôt à la source comprennent déjà des déductions forfaitaires : les frais de transport effectifs ne peuvent pas s'y ajouter, car l'Accord exclut la taxation ordinaire ultérieure et le Tessin n'admet pas de nouveau calcul pour ces frais. En Italie les frais domicile-travail ne sont pas déductibles (TUIR art. 51). Conserver justificatifs d'abonnement et km.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1991/1184_1184_1184/it',
    ],
  },
];
