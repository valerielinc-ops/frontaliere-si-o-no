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
        "Sì, il frontaliere con permesso G può usare liberamente l'auto italiana per il pendolarismo quotidiano tra Italia e Svizzera, senza sdoganarla [fonte: AFD — Amministrazione federale delle dogane, scheda «Veicoli esteri»]. L'auto va però usata principalmente in Italia e non per spostamenti interni alla Svizzera (tranne il tragitto casa-lavoro). L'uso di un'auto italiana per viaggi privati prolungati in Svizzera può richiedere sdoganamento. Sulle autostrade e semiautostrade svizzere soggette alla tassa serve una vignetta valida, adesiva oppure elettronica, al prezzo di CHF 40. La responsabilità civile italiana è valida tramite Carta Verde, ma si consiglia di informare l'assicurazione dell'uso frontaliero (possibile sovrappremio del 5-10%). Se si acquista auto in Svizzera con targa CH, il frontaliere residente in Italia deve pagare IVA e immatricolarla in Italia entro 6 mesi.",
      en:
        "Yes, a G permit cross-border worker may freely use their Italian-plated car for daily commute between Italy and Switzerland, without customs clearance [source: Swiss Federal Customs Administration, «Foreign vehicles» fact sheet]. The car must be used mainly in Italy and not for internal trips in Switzerland (except the home-work route). Extended private Swiss use may require customs clearance. Swiss motorways and expressways subject to the charge require a valid vignette, either a sticker or an e-vignette, for CHF 40. Italian third-party liability is valid via Green Card, but notify the insurer of cross-border use (possible 5-10% surcharge). If you buy a CH-plated car as an Italian resident, you must pay Italian VAT and re-register it in Italy within 6 months.",
      de:
        "Ja, Grenzgänger mit G-Bewilligung dürfen ihr italienisches Auto ohne Verzollung für den täglichen Pendlerverkehr nutzen [Quelle: EZV — Eidgenössische Zollverwaltung, Merkblatt «Ausländische Fahrzeuge»]. Das Auto ist hauptsächlich in Italien zu verwenden; rein innerschweizerische Fahrten (ausser Arbeitsweg) sind eingeschränkt. Ausgedehnte Schweizer Privatfahrten können Verzollung verlangen. Für abgabepflichtige Schweizer Autobahnen und Autostrassen braucht es eine gültige Klebe- oder E-Vignette für CHF 40. Italienische Haftpflicht über Grüne Karte gültig; Versicherer über Grenznutzung informieren (5-10 % Zuschlag möglich). Beim Kauf eines CH-Fahrzeugs durch einen in Italien Wohnhaften: italienische MwSt zahlen und binnen 6 Monaten in Italien immatrikulieren.",
      fr:
        "Oui, le frontalier avec permis G peut utiliser librement sa voiture immatriculée en Italie pour les trajets quotidiens Italie-Suisse sans dédouanement [source : AFD — Administration fédérale des douanes, fiche « Véhicules étrangers »]. La voiture doit rester principalement utilisée en Italie (hors trajet domicile-travail). Un usage privé prolongé en Suisse peut imposer le dédouanement. Sur les autoroutes et semi-autoroutes suisses soumises à la redevance, une vignette valide est obligatoire, au prix de CHF 40, en version autocollante ou électronique. Responsabilité civile italienne valable via Carte Verte ; informer l'assureur de l'usage frontalier (surprime 5-10 % possible). Achat d'une voiture suisse par un résident italien : payer la TVA italienne et immatriculer en Italie sous 6 mois.",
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
    sources: [
      'https://www.bazg.admin.ch/it',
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
        "Sì. Il frontaliere residente in Italia con auto immatricolata in Italia paga normalmente il bollo alla Regione di residenza, perché l'imposta segue la residenza anagrafica (art. 5 dlgs 504/1992) [fonte: Normattiva, dlgs 504/1992]. Nessuna esenzione frontaliera. Se l'auto è intestata a una società svizzera (auto aziendale) e il frontaliere la usa come fringe benefit, il bollo è pagato in Svizzera dal datore di lavoro e l'uso privato va tassato come prestazione in natura nel Lohnausweis (0,9% del valore mensile). L'auto aziendale con targa CH può circolare liberamente in Italia solo per spostamenti professionali; uso privato prolungato rischia contestazione per violazione art. 132 CdS italiano. Se l'azienda fornisce un'auto anche per i week-end, conviene richiedere l'immatricolazione provvisoria italiana.",
      en:
        "Yes. An Italian resident with an Italian-registered car pays the tax to their region of residence, as the tax follows registration (dlgs 504/1992 art. 5) [source: Normattiva, dlgs 504/1992]. No cross-border exemption. If the car belongs to a Swiss company (company car) used as fringe benefit, tax is paid in Switzerland by the employer and private use is taxed in-kind on the Lohnausweis (0.9% of value monthly). CH-plated company cars may circulate freely in Italy only for business; extended private use risks an art. 132 Italian Road Code infringement. For weekend private use, request provisional Italian registration.",
      de:
        "Ja. Der in Italien wohnhafte Grenzgänger mit italienisch immatrikuliertem Auto zahlt die Kfz-Steuer an seine Wohnregion (GD 504/1992 Art. 5) [Quelle: Normattiva, GD 504/1992]. Keine Grenzgängerbefreiung. Ist das Fahrzeug einer Schweizer Firma zugeteilt und wird als Fringe Benefit genutzt, zahlt der Arbeitgeber die Steuer in der Schweiz; private Nutzung wird als Sachleistung (0,9 %/Monat) im Lohnausweis besteuert. CH-Firmenwagen dürfen in Italien nur dienstlich fahren; längerer Privatgebrauch riskiert Verstoss gegen Art. 132 ital. StVG. Für Wochenendgebrauch provisorische italienische Immatrikulation empfohlen.",
      fr:
        "Oui. Le frontalier résident en Italie avec voiture immatriculée en Italie paie la taxe à sa région de résidence (décret 504/1992 art. 5) [source : Normattiva, décret 504/1992]. Aucune exonération frontalière. Si la voiture appartient à une société suisse (voiture de fonction) utilisée comme avantage, l'employeur paie la taxe suisse ; usage privé imposé en nature au Lohnausweis (0,9 % du prix/mois). Voiture de société CH circule librement en Italie pour usage professionnel ; usage privé prolongé viole l'art. 132 CdS italien. Pour un usage privé le week-end, demander une immatriculation italienne provisoire.",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:1992-12-30;504',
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
        "L'auto segue l'immatricolazione: se la targa è italiana, l'assicurazione deve essere italiana (art. 122 Codice Assicurazioni, dlgs 209/2005) [fonte: Normattiva, dlgs 209/2005]. Il frontaliere non può stipulare una polizza svizzera su auto con targa italiana e viceversa. In Italia, le assicurazioni per frontalieri sono talvolta più care (15-30%) a causa della circolazione in Svizzera: conviene dichiarare l'uso frontaliero per evitare annullamento in caso di sinistro. Per le auto aziendali con targa CH l'assicurazione è svizzera (LCA 957.1). La copertura minima obbligatoria italiana è la RC ad CHF/EUR 7,5 mln, mentre in Svizzera è CHF 5 mln. La Carta Verde (IVASS) è valida per viaggi puntuali in Svizzera (fino a 90 giorni). Attenzione al furto: le auto italiane in Svizzera subiscono franchigie più alte.",
      en:
        "Insurance follows registration: with Italian plates you need Italian insurance (Insurance Code, dlgs 209/2005 art. 122) [source: Normattiva, dlgs 209/2005]. A cross-border worker cannot buy Swiss insurance on Italian-plated cars or vice versa. In Italy, cross-border policies can be 15-30% more expensive due to Swiss circulation: disclose cross-border use to avoid cancellation on claim. Company cars with Swiss plates carry Swiss insurance (LCA 957.1). Minimum mandatory liability is EUR 7.5M in Italy vs CHF 5M in Switzerland. The Green Card (IVASS) is valid for occasional trips (up to 90 days). Note: theft excess is higher for Italian cars in Switzerland.",
      de:
        "Die Versicherung folgt dem Kennzeichen: italienische Platte = italienische Versicherung (ital. Versicherungskodex, GD 209/2005 Art. 122) [Quelle: Normattiva, GD 209/2005]. Kein Grenzgänger kann eine Schweizer Versicherung auf ein italienisches Auto abschliessen und umgekehrt. In Italien sind Grenzgänger-Policen 15-30 % teurer wegen Schweiz-Fahrten: Grenzgebrauch angeben, sonst Vertragsaufhebung bei Schaden. Firmenwagen mit CH-Kennzeichen: Schweizer Versicherung (VVG 957.1). Mindestdeckung: 7,5 Mio. EUR in Italien, 5 Mio. CHF in der Schweiz. Grüne Karte (IVASS) gilt punktuell (bis 90 Tage). Diebstahl-Selbstbehalt höher für IT-Autos in CH.",
      fr:
        "L'assurance suit l'immatriculation : plaque italienne = assurance italienne (Code des assurances, décret 209/2005 art. 122) [source : Normattiva, décret 209/2005]. Aucun frontalier ne peut souscrire d'assurance suisse sur une voiture italienne et vice versa. En Italie, les polices frontaliers sont 15-30 % plus chères : déclarer l'usage frontalier pour éviter la nullité. Voitures de société à plaque CH : assurance suisse (LCA 957.1). Couverture min. : 7,5 M EUR Italie, 5 M CHF Suisse. Carte Verte (IVASS) valable 90 jours. Franchise vol plus élevée pour voitures IT en Suisse.",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-07;209',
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
        "Sì, ma con dogana. L'auto acquistata in Svizzera e trasferita in Italia è un'importazione soggetta a IVA italiana 22%, eventuale dazio 10% (Reg. UE 952/2013) e immatricolazione [fonte: Agenzia Dogane, sezione auto esteri]. Un'auto nuova (<6 mesi o <6.000 km) paga sempre IVA italiana anche se l'IVA svizzera è stata pagata. Un'auto usata UE-origine può essere esente da IVA dimostrando l'IVA già pagata. Occorre poi targa italiana (PRA), certificato di conformità (CoC), revisione, tassa di immatricolazione (IPT, regione-specifica, CHF equivalente ~EUR 150-800 a seconda della potenza). Il frontaliere può far entrare l'auto come «importazione di beni personali» con esenzione IVA se trasferisce la residenza (permesso C in Svizzera → AIRE + trasferimento in Italia).",
      en:
        "Yes, with customs. A car bought in Switzerland and moved to Italy is an import subject to 22% Italian VAT, possible 10% duty (EU Reg. 952/2013) and new registration [source: Agenzia Dogane, foreign cars section]. A new car (<6 months or <6,000 km) always pays Italian VAT even if Swiss VAT was paid. A used EU-origin car may be VAT-exempt if VAT was already paid. Italian plates (PRA), Certificate of Conformity (CoC), test, and registration tax (IPT, region-specific, ~EUR 150-800 by power) follow. A cross-border worker may bring the car as «personal-goods import» VAT-exempt on actual residence transfer (Swiss C permit → AIRE + move to Italy).",
      de:
        "Ja, mit Zoll. Ein in der Schweiz gekauftes Auto, nach Italien überführt: Einfuhr mit 22 % ital. MwSt, evtl. 10 % Zoll (EU-VO 952/2013) und Neuimmatrikulation [Quelle: Agenzia Dogane, Ausländische Fahrzeuge]. Neuwagen (<6 Mt. oder <6'000 km) zahlen in jedem Fall italienische MwSt. EU-Gebrauchtwagen MwSt-frei, sofern Belege. Italienisches Kennzeichen (PRA), Conformity-Zertifikat (CoC), TÜV, IPT-Steuer (regional, ~150-800 EUR). Grenzgänger kann als Umzugsgut mwstbefreit einführen bei echtem Wohnsitzwechsel (C-Bewilligung → AIRE + Umzug Italien).",
      fr:
        "Oui, avec douane. Voiture achetée en Suisse et ramenée en Italie : importation avec TVA italienne 22 %, éventuel droit 10 % (règl. UE 952/2013) et nouvelle immatriculation [source : Agenzia Dogane, véhicules étrangers]. Voiture neuve (<6 mois ou <6 000 km) : TVA italienne due même si TVA suisse payée. Voiture d'occasion UE : exonération TVA si TVA déjà payée. Plaque italienne (PRA), CoC, contrôle technique, taxe IPT (régionale, ~150-800 EUR). Le frontalier peut importer comme bien personnel, exonéré, s'il transfère la résidence (permis C → AIRE + déménagement).",
    },
    sources: [
      'https://www.adm.gov.it/portale/carta-doganale-viaggiatore',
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
