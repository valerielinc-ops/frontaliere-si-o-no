/**
 * training-pay.mjs — annual pay bands for apprenticeships and internships.
 *
 * Sources, all read on 2026-12-23:
 *
 * - ch: "Lohn in der Lehre — Liste der Lehrlingslöhne", state 2026. The pay the
 *   professional associations recommend per year of apprenticeship, collected
 *   by the Swiss service centre for vocational education (SDBB | CSFO).
 *   https://www.berufsberatung.ch/de/lohn-in-der-lehre
 *   https://media.sdbb.ch/asset/57a6ae1c-4229-40bf-bc92-416adcbd5cea/Lohn-in-der-Lehre.pdf
 * - ti: "Salari minimi e orari settimanali massimi applicabili agli apprendisti
 *   del Cantone Ticino", Divisione della formazione professionale, 16.10.2026.
 *   https://www4.ti.ch/fileadmin/DECS/DFP/sportello/Salari_minimi_e_orari_settimanali_massimi_applicabili_agli_apprendisti_del_Cantone_Ticino.pdf
 * - Student and graduate internships: the monthly rates of the Confederation,
 *   https://www.seco.admin.ch/de/hochschulpraktika
 * - Internships before higher education: Kaufmännischer Verband,
 *   recommendations 2027, thirteen monthly salaries,
 *   https://www.kfmv.ch/fileadmin/documents/Medienarbeit/MM_PDF/MM_2026/2027_kfmv_Grundbildung_DE_KV-Detailhandel_Lohnempfehlungen_2027.pdf
 *
 * To update: replace the amounts from the new edition of each list, then
 * align TRAINING_FALLBACK_BAND in training-role.mjs (the test says how).
 */

import { classifyTrainingRole, normalizeTrainingTitle } from './training-role.mjs';

/**
 * [key, pattern on the normalized title, monthly CHF per year of training].
 * "800-900" is a recommended range, "x13" the number of monthly salaries the
 * canton prescribes and "x12-13" its "da versare 12/13 volte all'anno". The
 * Swiss list never states a thirteenth salary, and neither does Ticino where it
 * only says "salario mensile costante": those rows count twelve. Yearly and
 * hourly Ticino amounts are converted to months. The first match wins, so the
 * specific trade comes before the general one. The comment gives the official names.
 */
const APPRENTICESHIP_PAY = [
  // Impiegato del commercio al dettaglio AFC (panetteria-confetteria) · Assistente del commercio al dettaglio CFP (panetteria-confetteria)
  ['retail-bakery', /(?:detailhandel|commerce de detail|commercio al dettaglio).*(?:backerei|konditorei|boulangerie|panetteria)/, { ti: { EFZ: '850 | 1050 | 1400 x13', EBA: '850 | 950 x13' } }],
  // Detailhandelsfachmann/-frau EFZ · Detailhandelsassistent/in EBA · Impiegato del commercio al dettaglio AFC · Assistente del commercio al dettaglio CFP
  ['retail', /detailhandel|commerce de detail|commercio al dettaglio|\bdans la vente\b|\bverkauf\b|\bvendit\w*|\bretail\b/, { ch: { EFZ: '835 | 1050 | 1520', EBA: '835 | 1050' }, ti: { EFZ: '650 | 845 | 1100 x13', EBA: '650 | 845 x13' } }],
  // Strassentransportfachmann/frau EFZ · Strassentransportpraktiker/in EBA · Autista di veicoli pesanti AFC · Autista di veicoli leggeri CFP
  ['heavy-vehicle-driver', /strassentransport|vehicules lourds|veicoli pesanti|lastwagenfahr/, { ch: { EFZ: '650 | 850 | 1200', EBA: '650 | 850' }, ti: { EFZ: '735 | 935 | 1235 x13', EBA: '735 | 935 x13' } }],
  // Logistiker/in EFZ · Logistiker/in EBA · Impiegato in logistica AFC · Addetto alla logistica CFP
  ['logistics', /logisti/, { ch: { EFZ: '800-900 | 1000-1150 | 1300-1450', EBA: '800-900 | 1000-1100' }, ti: { EFZ: '800-900 | 1000-1150 | 1300-1450 x12-13', EBA: '800-900 | 1000-1100 x12-13' } }],
  // Gebäudetechnikplaner/in Sanitär EFZ · Progettista nella tecnica della costruzione impianti sanitari AFC
  ['building-services-planner', /gebaudetechnikplan|projeteur\w* en technique du batiment|progettista nella tecnica/, { ch: { EFZ: '850 | 1200 | 1400 | 1600' }, ti: { EFZ: '650 | 850 | 1050 | 1350 x13' } }],
  // Gebäudeinformatiker/in EFZ · Informatico degli edifici AFC
  ['building-automation', /gebaudeinformat|informaticien\w*(?: ne)? du batiment|informatico degli edifici/, { ch: { EFZ: '850 | 1200 | 1400 | 1600' }, ti: { EFZ: '550 | 750 | 950 | 1200 x13' } }],
  // Heizungsinstallateur/in EFZ · Heizungspraktiker/in EBA · Installatore di riscaldamenti AFC · Addetto agli impianti di riscaldamento CFP
  ['heating', /heizung|chauffag|riscaldament/, { ch: { EFZ: '850 | 1200 | 1400 | 1600', EBA: '700 | 900' }, ti: { EFZ: '650 | 850 | 1050 | 1350 x13', EBA: '650 | 850 x13' } }],
  // Sanitärinstallateur/in EFZ · Sanitärpraktiker/in EBA · Installatore di impianti sanitari AFC · Addetto agli impianti sanitari CFP
  ['plumbing', /sanitar(?:install|prakt)|installat\w*(?: \w+)?(?: en)? sanitair|impianti sanitari/, { ch: { EFZ: '850 | 1200 | 1400 | 1600', EBA: '700 | 900' }, ti: { EFZ: '650 | 850 | 1050 | 1350 x13', EBA: '650 | 850 x13' } }],
  // Lüftungsanlagenbauer/in EFZ · Lüftungsanlagenpraktiker/in EBA · Costruttore di impianti di ventilazione AFC · Addetto agli impianti di ventilazione CFP
  ['ventilation', /luftungs|ventilation|ventilazione/, { ch: { EFZ: '850 | 1200 | 1400', EBA: '700 | 900' }, ti: { EFZ: '650 | 850 | 1050 x13', EBA: '650 | 850 x13' } }],
  // Kältesystem-Monteur/in EFZ · Kältemontage-Praktiker/in EBA · Installatore di sistemi di refrigerazione AFC · Addetto installatore di sistemi di refrigerazione CFP
  ['refrigeration', /kalte(?:system|montage)|frigoris|refrigerazione/, { ch: { EFZ: '850 | 1200 | 1400 | 1600', EBA: '700 | 900' }, ti: { EFZ: '700 | 900 | 1150 | 1500 x13', EBA: '700 | 900 x13' } }],
  // Elettricista di montaggio AFC
  ['electrical-fitter', /montage ?elektriker|electricien\w*(?: ne)? de montage|elettricista di montaggio/, { ti: { EFZ: '550 | 750 | 950 x13' } }],
  // Elettricista per reti di distribuzione AFC
  ['grid-electrician', /netzelektriker|electricien\w*(?: ne)? de reseau|reti di distribuzione/, { ti: { EFZ: '800 | 1000 | 1300 x12-13' } }],
  // Pianificatore elettricista AFC
  ['electrical-planner', /elektroplan|planificat\w*(?: \w+)? electri|pianificatore elettric/, { ti: { EFZ: '545.67 | 786.75 | 1139.92 | 1492.92 x12' } }],
  // Installatore elettricista AFC
  ['electrician', /elektroinstallat|elektro installat|installat\w*(?: trice)? electric|installatore elettric|electricien|elettricist/, { ti: { EFZ: '550 | 750 | 950 | 1200 x13' } }],
  // Küchenangestellter/in EBA · Addetto di cucina CFP
  ['kitchen-assistant', /kuchenangestell|employe\w*(?: e)? en cuisine|addett\w* di cucina/, { ch: { EBA: '1020 | 1300' }, ti: { EBA: '1020 | 1300 x12' } }],
  // Koch/Köchin EFZ · Cuoco AFC
  ['cook', /\bkoch\b|\bkochin\b|\bkoche\b|cuisini|\bcuoc\w+/, { ch: { EFZ: '1020 | 1300 | 1550' }, ti: { EFZ: '1020 | 1300 | 1550 x12' } }],
  // Systemgastronomiefachmann/-frau EFZ · Systemgastronomiepraktiker/in EBA · Impiegato di gastronomia standardizzata AFC · Addetto di gastronomia standardizzata CFP
  ['fast-service-restaurant', /systemgastro|restauration de systeme|gastronomia standardizzata/, { ch: { EFZ: '1020 | 1300 | 1550', EBA: '1020 | 1300' }, ti: { EFZ: '1020 | 1300 | 1550 x12', EBA: '1020 | 1300 x12' } }],
  // Restaurantfachmann/-frau EFZ · Restauratangestellte/r EBA · Impiegato di ristorazione AFC · Addetto di ristorazione CFP
  ['restaurant', /restaurationsfach|restaurantfach|restaurantangest|(?:specialiste|employe\w*) en restauration|ristorazione/, { ch: { EFZ: '1020 | 1300 | 1550', EBA: '1020 | 1300' }, ti: { EFZ: '1020 | 1300 | 1550 x12', EBA: '1020 | 1300 x12' } }],
  // Hotel-Kommunkationsfachmann/-frau EFZ · Impiegato in comunicazione alberghiera AFC
  ['hotel-communication', /hotel kommunikation|communication hoteliere|comunicazione alberghiera/, { ch: { EFZ: '1020 | 1300 | 1550' }, ti: { EFZ: '1020 | 1300 | 1550 x12' } }],
  // Fachmann/-frau Hotellerie-Hauswirtschaft EFZ · Praktiker/in Hotellerie-Hauswirtschaft EBA · Impiegato del settore alberghiero-economia domestica AFC · Addetto del settore alberghiero-economia domestica CFP
  ['housekeeping', /hauswirtschaft|hotellerie|intendance|economia domestica/, { ch: { EFZ: '1020 | 1300 | 1550', EBA: '1020 | 1300' }, ti: { EFZ: '1020 | 1300 | 1550 x12-13', EBA: '1020 | 1300 x12-13' } }],
  // Assistent/in Gesundheit und Soziales EBA · Addetto alle cure sociosanitarie CFP (formazione per minorenni)
  ['health-social-assistant', /gesundheit und soziales|\bags\b|aide en soins|cure sociosanitarie/, { ch: { EBA: '740.95 | 987.80' }, ti: { EBA: '800 | 800 x12' } }],
  // Fachmann/frau Bewegungs- und Gesundheitsförderung EFZ · Operatore per la promozione dell'attività fisica e della salute AFC
  ['fitness-health', /bewegungs|activite physique|attivita fisica/, { ch: { EFZ: '700 | 900 | 1250' }, ti: { EFZ: '600 | 800 | 1125 x13' } }],
  // Fachmann/frau Gesundheit EFZ · Operatore sociosanitario AFC
  ['health-care', /\bassc\b|\bgesundheit\b|\bfage\b|\bsante\b|sociosanitari|\boss\b|\bpflege\b/, { ch: { EFZ: '740.95 | 987.80 | 1255.85' }, ti: { EFZ: '1372 | 1472 | 1572 x12' } }],
  // Fachmann/frau Betreuung EFZ · Operatore socioassistenziale AFC
  ['social-care', /\base\b|betreuung|\bfabe\b|socio ?educati|socioassistenzial/, { ch: { EFZ: '835 | 1045 | 1400' }, ti: { EFZ: '1372 | 1472 | 1572 x12' } }],
  // Fachmann/frau Betriebsunterhalt EFZ · Unterhaltspraktiker/in EBA · Operatore di edifici e infrastrutture AFC · Addetto operatore di edifici e infrastrutture CFP
  ['facility-maintenance', /betriebsunterhalt|unterhaltsprakt|\bd exploitation\b|operatore di edifici|hausdienst|werkdienst/, { ch: { EFZ: '650-750 | 850-950 | 1100-1300', EBA: '650 | 850' }, ti: { EFZ: '800 | 1000 | 1400 x12-13', EBA: '750 | 950 x12-13' } }],
  // Milchtechnologe/-login EFZ · Milchpraktiker/in EBA · Tecnologo del latte AFC · Addetto alla trasformazione lattiero-casearia CFP
  ['dairy', /milchtechnolog|milchprakt|\bdu lait\b|lattiero|del latte/, { ch: { EFZ: '800 | 1000 | 1300', EBA: '800 | 1000' }, ti: { EFZ: '800 | 1000 | 1300 x12-13', EBA: '800 | 1000 x12-13' } }],
  // Anlagenführer/in EFZ
  ['plant-operator', /anlagen?f(?:u|ue)hr|(?:conduct|operat)\w*(?: \w+)? de machines/, { ch: { EFZ: '500-700 | 700-900 | 900-1100' } }],
  // Anlagen- und Apparatebauer/in EFZ · Costruttore d'impianti e apparecchi AFC
  ['apparatus-builder', /apparatebau|constructeur\w*(?: trice)? d appareils|impianti e apparecchi/, { ch: { EFZ: '570-615 | 750-815 | 985-1065 | 1170-1265' }, ti: { EFZ: '750 | 1000 | 1200 | 1500 x13' } }],
  // Polymechaniker/in EFZ · Polimeccanico AFC
  ['polymechanic', /polymechanik|polymecanic|polimeccanic/, { ch: { EFZ: '570-615 | 750-815 | 985-1065 | 1170-1265' }, ti: { EFZ: '370-400 | 500-540 | 660-750 | 830-950 x12-13' } }],
  // Produktionsmechaniker/in EFZ · Meccanico di produzione AFC
  ['production-mechanic', /produktionsmechanik|mecanicien\w*(?: ne)? de production|meccanico di produzione/, { ch: { EFZ: '570-615 | 750-815 | 985-1065' }, ti: { EFZ: '370-400 | 500-540 | 660-750 x12-13' } }],
  // Mechanikpraktiker/in EBA · Aiuto meccanico CFP
  ['mechanic-assistant', /mechanikprakt|praticien\w*(?: ne)? en mecanique|aide mecanicien|aiuto meccanico/, { ch: { EBA: '570-615 | 750-815' }, ti: { EBA: '370-400 | 500-540 x12-13' } }],
  // Automatikmonteur EFZ · Montatore in automazione AFC
  ['automation-fitter', /automatik ?monteur|(?:monteur|monteuse)\w* automaticien|montatore in automazione/, { ch: { EFZ: '570-615 | 750-815 | 985-1065' }, ti: { EFZ: '370-400 | 500-540 | 660-750 x12-13' } }],
  // Automatiker/in EFZ · Operatore in automazione AFC
  ['automation', /\bautomatiker|automaticien|operatore in automazione/, { ch: { EFZ: '570-615 | 750-815 | 985-1065 | 1170-1265' }, ti: { EFZ: '370-400 | 500-540 | 660-750 | 830-950 x12-13' } }],
  // Elektroniker/in EFZ · Elettronico AFC
  ['electronics', /\belektroniker|electronicien|\belettronico\b/, { ch: { EFZ: '570-615 | 750-815 | 985-1065 | 1170-1265' }, ti: { EFZ: '370-400 | 500-540 | 660-750 | 830-950 x12-13' } }],
  // Konstrukteur/in EFZ · Progettista meccanico AFC
  ['design-engineer', /\bkonstrukteur|dessinat\w*(?: trice)? constructeur|progettista meccanico/, { ch: { EFZ: '570-615 | 750-815 | 985-1065 | 1170-1265' }, ti: { EFZ: '370-400 | 500-540 | 660-750 | 830-950 x12-13' } }],
  // Uhrenarbeiter/in EBA · Operatore in orologeria CFP
  ['watch-operator', /uhrenarbeit|en horlogerie|operatore in orologeria/, { ch: { EBA: '596-894 | 894-1192' }, ti: { EBA: '596-894 | 894-1192 x13' } }],
  // Uhrmacher/in EFZ · Orologiaio AFC
  ['watchmaker', /uhrmacher|\bhorlog|orologiai/, { ch: { EFZ: '596-894 | 894-1192 | 1192-1490 | 1490-1788' }, ti: { EFZ: '596-894 | 894-1192 | 1192-1490 | 1490-1788 x13' } }],
  // Polisseur/-euse EBA
  ['polisher', /polisseu/, { ch: { EBA: '596-894 | 894-1192' } }],
  // Laborant/in EFZ · Laboratorista AFC
  ['laboratory', /laborant|laborator/, { ch: { EFZ: '835 | 1050 | 1520' }, ti: { EFZ: '700 | 1100 | 1400 x12-13' } }],
  // Chemie- und Pharmatechnologe/-login EFZ · Chemie- und Pharmapraktiker/in EBA · Tecnologo di chimica e chimica farmaceutica AFC · Addetto di chimica e chimica farmaceutica CFP
  ['chemical-pharma', /chemie (?:und )?pharma|chimie et pharma|chimie pharma|chimica farmaceutica/, { ch: { EFZ: '750-850 | 900-1050 | 1200-1400', EBA: '650-750 | 800-850' }, ti: { EFZ: '700 | 1300 | 1500 x12-13', EBA: '700 | 1100 x12-13' } }],
  // Lebensmitteltechnologe/-login EFZ · Lebensmittelpraktiker/in EBA · Tecnico alimentarista AFC · Addetto alimentarista CFP
  ['food-technology', /lebensmittel(?:technolog|prakt)|getranketechnolog|brassage|birrificazione|denrees alimentaires|alimentarist/, { ch: { EFZ: '800 | 1010 | 1340', EBA: '790 | 1000' }, ti: { EFZ: '800 | 1010 | 1340 x13', EBA: '790 | 1000 x13' } }],
  // Fachmann/-frau Apotheke EFZ · Assistente di farmacia AFC
  ['pharmacy', /apothek|en pharmacie|farmacia/, { ch: { EFZ: '750 | 950 | 1200' }, ti: { EFZ: '647 | 804 | 958 x13' } }],
  // Drogist/in EFZ · Droghiere AFC
  ['drugstore', /drogist|droguist|droghier/, { ch: { EFZ: '700 | 900 | 1100 | 1300' }, ti: { EFZ: '500 | 700 | 900 x13' } }],
  // Tiermedizinische/r Praxisassistent/in EFZ · Assistente di studio veterinario AFC
  ['veterinary-assistant', /tiermedizin|veterinair|veterinari/, { ch: { EFZ: '680 | 1045 | 1470' }, ti: { EFZ: '680 | 1045 | 1470 x12' } }],
  // Medizinische/r Praxisassistent/in EFZ · Assistente di studio medico AFC
  ['medical-assistant', /praxisassisten|\bmpa\b|assistant\w*(?: e)? medical|studio medico/, { ch: { EFZ: '400-700 | 900-1045 | 1200-1485' }, ti: { EFZ: '550 | 850 | 1250 x13' } }],
  // Dentalassistent/in EFZ · Assistente dentale AFC
  ['dental-assistant', /dentalassistent|assistant\w*(?: e)? dentaire|assistente dentale/, { ch: { EFZ: '650 | 900 | 1300' }, ti: { EFZ: '650 | 900 | 1300 x13' } }],
  // Zahntechniker/in EFZ · Odontotecnico AFC
  ['dental-technician', /zahntechn|technicien\w*(?: ne)? dentiste|odontotecn/, { ch: { EFZ: '500 | 800 | 1000 | 1200' }, ti: { EFZ: '500 | 800 | 1000 | 1200 x12-13' } }],
  // Carrosseriespengler/in EFZ · Carrozziere lattoniere AFC · Assistente verniciatore CFP
  ['bodywork', /carrosser|carrozzier/, { ch: { EFZ: '750-850 | 900-1000 | 1150-1300 | 1300-1600' }, ti: { EFZ: '750 | 900 | 1100 | 1300 x13', EBA: '750 | 900 x13' } }],
  // Landmaschinenmechaniker/in EFZ · Meccanico di macchine agricole AFC
  ['agricultural-machinery', /landmaschin|machines agricoles|macchine agricole/, { ch: { EFZ: '700 | 900 | 1100 | 1300' }, ti: { EFZ: '700 | 900 | 1100 | 1300 x13' } }],
  // Baumaschienenmechaniker/in EFZ · Meccanico di macchine edili AFC
  ['construction-machinery', /baumaschin|machines de chantier|macchine edili/, { ch: { EFZ: '700 | 900 | 1100 | 1300' }, ti: { EFZ: '700 | 900 | 1100 | 1300 x13' } }],
  // Automobil-Fachmann/frau EFZ · Automobil-Assistent/in EBA · Meccanico di manutenzione per automobili AFC · Assistente di manutenzione per automobili CFP
  ['car-maintenance', /automobil fach|manutenzione d auto|maintenance d automobiles|manutenzione per automobili/, { ch: { EFZ: '650 | 800 | 1100', EBA: '600 | 750' }, ti: { EFZ: '650 | 854 | 1132 x13', EBA: '650 | 854 x13' } }],
  // Automobil-Mechatroniker/in EFZ · Automobil-Assistent/in EBA · Meccatronico d'automobili AFC · Assistente di manutenzione per automobili CFP
  ['car-mechatronics', /automobil|mecatronicien|meccatronico d automobili|mechatronik/, { ch: { EFZ: '700 | 850 | 1050 | 1300', EBA: '600 | 750' }, ti: { EFZ: '650 | 854 | 1132 | 1446 x13', EBA: '650 | 854 x13' } }],
  // Entwickler/in digitales Business EFZ · Sviluppatore business digitale AFC
  ['digital-business', /digitales business|business numerique|business digitale/, { ch: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500' }, ti: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500 x13' } }],
  // ICT Fachmann/frau EFZ · Operatore informatico AFC
  ['ict-operator', /ict fach|operat\w*(?: \w+)? en informatique|operatore informatico/, { ch: { EFZ: '550-750 | 800-1000 | 1050-1250' }, ti: { EFZ: '550-750 | 800-1000 | 1050-1250 x13' } }],
  // Mediamatiker/in EFZ · Mediamatico AFC
  ['mediamatics', /mediamati/, { ch: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500' }, ti: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500 x13' } }],
  // Informatiker/in EFZ · Informatico AFC
  ['information-technology', /\ben informatique\b|\bit lehre\b|apprendistato it\b|computer scientist|informatik|informatic|applikationsentwickl|plattformentwickl/, { ch: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500' }, ti: { EFZ: '550-700 | 750-900 | 950-1200 | 1250-1500 x13' } }],
  // Interactive Media Designer EFZ · Interactive media designer AFC
  ['interactive-media', /interactive media/, { ch: { EFZ: '700 | 900 | 1100 | 1500' }, ti: { EFZ: '700 | 900 | 1100 | 1500 x13' } }],
  // Kaufmann/Kauffrau EFZ · Kaufmann/Kauffrau EBA · Impiegato di commercio AFC · Impiegato di commercio CFP
  ['commercial', /\bbanklehre\b|\bbancair|\bbancari|\bbanque\b|formation commerciale|\bcommercio\b|kauffrau|kaufmann|kaufleute|kaufmannisch|\bde commerce\b|impiegat\w* (?:di|del) commercio|\bkv\b|commercial employee/, { ch: { EFZ: '835 | 1050 | 1520', EBA: '835 | 1050' }, ti: { EFZ: '650 | 845 | 1100 x13', EBA: '650 | 845 x13' } }],
  // Strassenbauer/in EFZ · Strassenbaupraktiker/in EBA · Costruttore stradale AFC · Addetto alla costruzione stradale CFP
  ['road-builder', /strassenbau|constructeur\w*(?: trice)? de routes|costruttore stradale/, { ch: { EFZ: '800-1200 | 1300-2000 | 1800-2750', EBA: '800-1200 | 1300-2000' }, ti: { EFZ: '1749 | 2332 | 2915 x13', EBA: '1686.30 | 2248.40 x13' } }],
  // Gleisbauer/in EFZ · Gleisbaupraktiker/in EBA · Costruttore di binari AFC · Addetto alla costruzione di binari CFP
  ['track-builder', /gleisbau|voies ferrees|costruttore di binari/, { ch: { EFZ: '900-1100 | 1000-1400 | 1200-1700', EBA: '900-1100 | 1000-1400' }, ti: { EFZ: '1745.40 | 2327.20 | 2909 x12', EBA: '1683 | 2244 x12' } }],
  // Maurer/in EFZ · Maurer/in EBA · Muratore AFC · Muratore CFP
  // Ticino pays CHF 6.60 / 9.95 / 13.25 an hour (CFP 4.80 / 8.00) in thirteen salaries. A year has
  // 42 x 52 = 2'184 hours, 42 being the mean of 37.5 in winter and 46.5 in summer: 168 a salary.
  ['bricklayer', /\bmaurer|\bmacon|muratore/, { ch: { EFZ: '950 | 1320 | 1860', EBA: '840 | 1200' }, ti: { EFZ: '1108.80 | 1671.60 | 2226 x13', EBA: '806.40 | 1344 x13' } }],
  // Gipser/in-Trockenbauer/in EFZ · Gipserpraktiker EBA · Gessatore-costruttore a secco AFC · Aiuto gessatore CFP
  ['plasterer', /gipser|platrier|gessator/, { ch: { EFZ: '900-950 | 1025-1225 | 1635-1835', EBA: '900-950 | 1025-1225' }, ti: { EFZ: '975 | 1355 | 1940 x13', EBA: '700 | 1000 x13' } }],
  // Maler/in EFZ · Malerpraktiker/in EBA · Pittore AFC · Aiuto pittore CFP
  ['painter', /\bmaler|\bpeintre|pittore/, { ch: { EFZ: '700-750 | 820-1020 | 1530-1730', EBA: '700-750 | 820-1020' }, ti: { EFZ: '870 | 1040 | 1585 x13', EBA: '700 | 900 x13' } }],
  // Schreiner/in EFZ · Schreinerpraktiker/in EBA · Falegname AFC · Falegname CFP
  ['joiner', /schreiner|menuisier|ebenist|falegname/, { ch: { EFZ: '700 | 1000 | 1350 | 1650', EBA: '600 | 800' }, ti: { EFZ: '400 | 800 | 1200 | 1700 x13', EBA: '400 | 800 x13' } }],
  // The Swiss list prints two rows for the EFZ and two for the EBA; the first of each is also Ticino's.
  // Zimmermann/Zimmerin EFZ · Holzbearbeiter/in EBA · Carpentiere AFC · Addetto alla lavorazione del legno CFP
  ['carpenter', /zimmermann|zimmerin|zimmerleute|charpentier|carpentier/, { ch: { EFZ: '814 | 1061 | 1440 | 1838', EBA: '758 | 974' }, ti: { EFZ: '814 | 1061 | 1440 | 1838 x13', EBA: '758 | 974 x13' } }],
  // Metallbauer/in EFZ · Metallbaupraktiker/in EBA · Metalcostruttore AFC · Aiuto metalcostruttore CFP
  ['metal-builder', /metallbau|construct\w*(?: trice)? metallique|metalcostruttor/, { ch: { EFZ: '750 | 1000 | 1200 | 1500', EBA: '600 | 800' }, ti: { EFZ: '750 | 1000 | 1200 | 1500 x13', EBA: '600 | 800 x13' } }],
  // Gerüstbauer/in EFZ · Gerüstbaupraktiker/in EBA · Costruttore di ponteggi AFC · Addetto alla costruzione di ponteggi CFP
  ['scaffolding', /gerustbau|echafaudag|ponteggi/, { ch: { EFZ: '1000 | 1200 | 1400', EBA: '900 | 1100' }, ti: { EFZ: '950 | 1300 | 1800 x13', EBA: '950 | 1300 x13' } }],
  // Solarinstallateur EFZ · Solarmonteur EBA · Installatore di impianti solari AFC · Montatore di impianti solari CFP
  ['solar', /solarinstall|solarmont|installat\w*(?: trice)? solaire|impianti solari/, { ch: { EFZ: '1000 | 1200 | 1400', EBA: '900 | 1100' }, ti: { EFZ: '900 | 1100 | 1300 x13', EBA: '900 | 1100 x13' } }],
  // Dachdecker/in EFZ · Dachdeckerpraktiker/in EBA · Copritetto AFC · Addetto alle impermeabilizzazioni CFP
  ['building-envelope', /dachdeck|abdicht|fassadenbau|couvreur|etancheur|copritetto|impermeabilizz/, { ch: { EFZ: '1000 | 1200 | 1400', EBA: '900 | 1100' }, ti: { EFZ: '1000 | 1200 | 1400 x13', EBA: '900 | 1100 x13' } }],
  // Fachmann/-frau Sonnenschutz und Storentechnik EFZ · Montagepraktiker/in Sonnenschutz und Storentechnik EBA · Professionista delle schermature solari AFC · Addetto al montaggio delle schermature solari CFP
  ['sun-protection', /sonnenschutz|storen|\bstores\b|schermature solari/, { ch: { EFZ: '1000 | 1200 | 1400', EBA: '900 | 1100' }, ti: { EFZ: '800 | 1000 | 1200 x13', EBA: '700 | 900 x13' } }],
  // Spengler/in EFZ · Spenglerpraktiker/in EBA · Lattoniere AFC · Addetto ai lavori di lattoneria CFP
  ['sheet-metal', /\bspengler|ferblanti|lattonier/, { ch: { EFZ: '850 | 1200 | 1400 | 1600', EBA: '700 | 900' }, ti: { EFZ: '650 | 850 | 1050 | 1350 x13', EBA: '650 | 850 x13' } }],
  // Plattenleger/in EFZ · Plattenlegerpraktiker/in EBA · Piastrellista AFC · Aiuto piastrellista CFP
  ['tiler', /plattenleg|carreleu|piastrellist/, { ch: { EFZ: '750 | 900 | 1200', EBA: '620 | 750' }, ti: { EFZ: '765 | 1116 | 1705 x13', EBA: '700 | 800 x13' } }],
  // Boden-Parkettleger/in EFZ · Posatore di pavimenti-parquet AFC
  ['floor-layer', /parkettleg|bodenleg|poseu\w* de sol|pavimenti parquet/, { ch: { EFZ: '850 | 1050 | 1300 | 3000' }, ti: { EFZ: '855 | 1180 | 1715 x13' } }],
  // Gärtner/in EFZ · Gärtner/in EBA · Giardiniere AFC · Giardiniere CFP
  ['gardener', /\bgartner|\bgarten|horticult|paysagis|jardinier|giardinier/, { ch: { EFZ: '750 | 950 | 1300', EBA: '750 | 950' }, ti: { EFZ: '750 | 950 | 1300 x12', EBA: '750 | 950 x12' } }],
  // Florist/in EFZ · Florist/in EBA · Fiorista AFC · Fiorista CFP
  ['florist', /florist|fleurist|fiorist/, { ch: { EFZ: '660 | 810 | 1010', EBA: '530 | 710 | 1115' }, ti: { EFZ: '660 | 810 | 1010 x12', EBA: '530 | 710 x12' } }],
  // Forstwart/in EFZ · Forstpraktiker/in EBA · Selvicoltore AFC · Addetto selvicoltore CFP
  ['forester', /forstwart|forestier|selvicolt/, { ch: { EFZ: '1000 | 1300 | 1600', EBA: '1000 | 1300' }, ti: { EFZ: '650 | 866.67 | 1191.67 x12', EBA: '650 | 866.67 x12' } }],
  // Landwirt EFZ · Agrarpraktiker/in EBA · Agricoltore AFC · Addetto alle attività agricole CFP (agricoltura)
  ['farmer', /landwirt|agricult|agrarprakt/, { ch: { EFZ: '1200-1500 | 1400-1600 | 1250-1750', EBA: '1200-1500 | 1400-1700' }, ti: { EFZ: '1066.67 | 1150 | 1236 x12', EBA: '1066.67 | 1150 x12' } }],
  // Bäcker-Konditor-Confiseur/in EFZ · Bäcker-Konditor-Confiseur/in EBA · Panettiere-pasticciere-confettiere AFC · Panettiere-pasticciere-confettiere CFP
  ['baker', /\bbacker|konditor|confis|boulang|patissi|panettier|pasticci/, { ch: { EFZ: '850 | 1050 | 1400', EBA: '850 | 950' }, ti: { EFZ: '850 | 1050 | 1400 x13', EBA: '850 | 950 x13' } }],
  // Fleischfachmann/-frau EFZ · Fleischfachassistent/in EBA · Macellaio-salumiere AFC · Macellaio-salumiere CFP
  ['butcher', /fleischfach|metzger|boucher|macellai/, { ch: { EFZ: '1000 | 1300 | 1600', EBA: '900 | 1100' }, ti: { EFZ: '750 | 950 | 1150 x13', EBA: '690 | 890 x13' } }],
  // Parrucchiere AFC · Parrucchiere CFP
  ['hairdresser', /coiff|parrucchier/, { ti: { EFZ: '400 | 550 | 750 x12', EBA: '400 | 550 x12' } }],
  // Kosmetiker/in EFZ · Estetista AFC
  ['beautician', /kosmetik|estheti|estetist/, { ch: { EFZ: '700 | 900 | 1200' }, ti: { EFZ: '500 | 600 | 850 x12' } }],
  // Augenoptiker/in EFZ · Ottico AFC
  ['optician', /augenoptik|opticien|\bottico\b/, { ch: { EFZ: '700 | 1000 | 1400' }, ti: { EFZ: '700 | 1000 | 1400 x12' } }],
  // Hörsystemakustiker/in EFZ · Tecnologo per sistemi uditivi AFC
  ['hearing-care', /horsystem|audioprothes|sistemi uditivi/, { ch: { EFZ: '700 | 1000 | 1400' }, ti: { EFZ: '700 | 1000 | 1400 x13' } }],
  // Zeichner/in EFZ · Disegnatore AFC
  ['draughtsperson', /\bzeichner|\bdessinat|disegnator/, { ch: { EFZ: '630 | 790 | 1000 | 1320' }, ti: { EFZ: '545.67 | 786.75 | 1139.92 | 1492.92 x12' } }],
  // Geomatico AFC
  ['geomatics', /geomati/, { ti: { EFZ: '400 | 700 | 950 | 1200 x12' } }],
  // Motorradmechaniker/in EFZ · Meccanico di motoveicoli AFC
  ['motorcycle', /motorrad|motocycl|motoveicol/, { ch: { EFZ: '650 | 850 | 1050 | 1250' }, ti: { EFZ: '650 | 850 | 1050 | 1250 x13' } }],
  // Fahrradmechaniker/in EFZ · Meccanico di biciclette AFC
  ['bicycle', /fahrrad|\bcycles\b|biciclett/, { ch: { EFZ: '650 | 850 | 1050' }, ti: { EFZ: '650 | 850 | 1050 x13' } }],
  // Fachmann/-frau Reinigungstechnik EFZ · Operatore tecnico di pulizia AFC · Addetto tecnico di pulizia CFP
  ['cleaning', /reinigung|nettoyage|pulizia/, { ch: { EFZ: '900 | 1245 | 1660' }, ti: { EFZ: '775 | 1050 | 1350 x13', EBA: '775 | 1050 x13' } }],
  // Recyclist/in EFZ · Riciclatore AFC
  ['recycling', /recycl|riciclator/, { ch: { EFZ: '700-800 | 900-950 | 1250-1300' }, ti: { EFZ: '800 | 950 | 1300 x12' } }],
  // Fachmann/frau Kundendialog EFZ · Operatore per la comunicazione con la clientela AFC
  ['customer-dialogue', /kundendialog|relations? client\w*|comunicazione con la clientela/, { ch: { EFZ: '700-900 | 900-1100 | 1100-1400' }, ti: { EFZ: '650 | 900 | 1150 x13' } }],
  // Agente dei trasporti pubblici AFC
  ['public-transport', /offentlich\w* verkehr|transports publics|trasporti pubblici/, { ti: { EFZ: '790 | 990 | 1480 x13' } }],
  // Fachmann/frau Bahntransport EFZ
  ['rail-transport', /bahntransport|transport ferroviaire/, { ch: { EFZ: '750 | 1010 | 1310' } }],
  // Seilbahn-Mechatroniker/in EFZ · Seilbahner/in EBA · Meccatronico degli impianti di trasporto a fune AFC · Addetto agli impianti di trasporto a fune CFP
  ['cableway', /seilbahn|remontees mecaniques|trasporto a fune/, { ch: { EFZ: '450-750 | 550-1000 | 700-1250 | 900-1450', EBA: '450-730 | 550-940' }, ti: { EFZ: '500 | 600 | 700 | 900 x12-13', EBA: '500 | 600 x12-13' } }],
  // Kunststofftechnologe/-in EFZ · Kunststoffpraktiker/in EBA · Agente tecnico di materie sintetiche AFC · Addetto alla lavorazione di materie sintetiche CFP
  ['plastics', /kunsts?toff|matieres synthetiques|materie sintetiche/, { ch: { EFZ: '650 | 830 | 1100 | 1330', EBA: '650 | 840' }, ti: { EFZ: '684 | 860 | 1112 | 1353 x12-13', EBA: '706.45 | 891.50 x12-13' } }],
  // Medientechnologe/login EFZ · Printmedienpraktiker/in EBA · Tecnologo dei media AFC · Assistente alla stampa e all'allestimento CFP
  ['media-technology', /medientechnolog|technologue\w* en media|tecnologo dei media/, { ch: { EFZ: '600-750 | 750-900 | 900-1100 | 1050-1500', EBA: '700 | 900' }, ti: { EFZ: '700 | 900 | 1100 | 1500 x13', EBA: '700 | 900 x13' } }],
  // Polygraf/in EFZ · Poligrafo AFC
  ['prepress', /polygraf|polygraph|poligraf/, { ch: { EFZ: '700 | 900 | 1100 | 1500' }, ti: { EFZ: '700 | 900 | 1100 | 1500 x13' } }],
  // Grafiker/in EFZ · Grafico AFC
  ['graphic-design', /\bgrafiker|graphist|\bgrafic[oa]\b/, { ch: { EFZ: '400 | 700 | 1000 | 1200' }, ti: { EFZ: '400 | 700 | 1000 | 1200 x12' } }],
  // Veranstaltungsfachmann/-frau EFZ · Operatore di palcoscenico AFC
  ['event-technology', /veranstaltungsfach|techniscenist|palcoscenico/, { ch: { EFZ: '500-1020 | 700-1200 | 860-1500 | 1200-1700' }, ti: { EFZ: '680 | 880 | 1140 | 1440 x13' } }],
  // Fachmann/frau Information und Dokumentation EFZ · Gestore dell'informazione e della documentazione AFC
  ['information-documentation', /dokumentation|documentaire|documentazione/, { ch: { EFZ: '750 | 960 | 1340' }, ti: { EFZ: '500 | 690 | 945 x13' } }],
  // Medizinproduktetechnologe/login EFZ · Tecnologo per dispositivi medici AFC
  ['medical-devices', /medizinprodukte|dispositifs medicaux|dispositivi medici/, { ch: { EFZ: '840 | 1050 | 1470' }, ti: { EFZ: '800 | 1000 | 1400 x13' } }],
  // Tierpfleger/in EFZ · Guardiano di animali AFC (animali da compagnia)
  ['animal-care', /tierpfleg|gardien\w*(?: ne)? d animaux|guardiano di animali/, { ch: { EFZ: '496-813 | 645-967 | 817-1267' }, ti: { EFZ: '496 | 645 | 817 x12' } }],
  // Mikromechaniker/in EFZ
  ['micromechanics', /micromecani|mikromechani|microtechnique|mikrotechnik/, { ch: { EFZ: '596-894 | 894-1192 | 1192-1490 | 1490-1788' } }],
  // Industrielackierer/in EFZ · Verniciatore industriale AFC
  ['industrial-painter', /industrielackier|verniss\w*(?: euse)? industriel|verniciatore industriale/, { ch: { EFZ: '750-850 | 900-1000 | 1100-1300' }, ti: { EFZ: '750-850 | 900-1000 | 1100-1300 x13' } }],
  // Müller/in EFZ
  ['miller', /\bmuller|\bmeunier/, { ch: { EFZ: '900 | 1150 | 1450' } }],
  // Entwässerungstechnologe/-login EFZ · Entwässerungspraktiker/in EBA · Tecnologo per lo smaltimento delle acque AFC · Addetto per lo smaltimento delle acque CFP
  ['wastewater', /entwasserung|smaltimento delle acque/, { ch: { EFZ: '750 | 1000 | 1500', EBA: '700 | 950' }, ti: { EFZ: '750 | 1000 | 1500 x12', EBA: '700 | 950 x12' } }],
  // Libraio AFC
  ['bookseller', /buchhandel|buchhandler|librair|librai/, { ti: { EFZ: '750 | 950 | 1150 x13' } }],
  // Reifenpraktiker/in EBA · Addetto del pneumatico CFP
  ['tyre-fitter', /reifenprakt|pneumatico/, { ch: { EBA: '600-800 | 700-1000' }, ti: { EBA: '600-800 | 700-1000 x12-13' } }],
  // Oberflächenbeschichter/in EFZ · Oberflächenpraktiker/in EBA
  ['coating', /oberflachenbeschicht|electroplaste/, { ch: { EFZ: '650 | 790 | 1100', EBA: '550 | 700' } }],
  // Feinwerkoptiker/in EFZ
  ['optics', /feinwerkopti/, { ch: { EFZ: '450-700 | 730-900 | 930-1100 | 940-1400' } }],
  // Spazzacamino AFC
  ['chimney-sweep', /kaminfeg|ramoneur|spazzacamino/, { ti: { EFZ: '500 | 750 | 1000 x13' } }],
  // Polydesigner/in 3D EFZ · Polydesigner 3d AFC
  ['display-design', /polydesign/, { ch: { EFZ: '800 | 1000 | 1200 | 1450' }, ti: { EFZ: '500-900 | 550-1100 | 800-1300 | 1100-1500 x12-13' } }],
];

const MONTHS_UNSTATED = [12];

/** "800-900 | 1000-1150 x12-13" -> monthly bounds per year and annual months. */
function parsePay(value) {
  const [amounts, monthsText] = value.split(' x');
  return {
    years: amounts.split(' | ').map((year) => {
      const bounds = year.split('-').map(Number);
      return [bounds[0], bounds[bounds.length - 1]];
    }),
    months: monthsText ? monthsText.split('-').map(Number) : MONTHS_UNSTATED,
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const middleOf = ([low, high]) => (low + high) / 2;
const toHundred = (value) => Math.round(value / 100) * 100;

function annualBand(first, last, months) {
  return { min: toHundred(first * months[0]), max: toHundred(last * months[months.length - 1]) };
}

/** Median yearly pay of the first and of the final year, over the trades listed for the region. */
function medianBand(region) {
  const trades = APPRENTICESHIP_PAY
    .map(([, , pay]) => pay[region]?.EFZ)
    .filter(Boolean)
    .map(parsePay);
  return {
    min: toHundred(median(trades.map(({ years, months }) => middleOf(years[0]) * months[0]))),
    max: toHundred(median(trades.map(({ years, months }) => middleOf(years[years.length - 1]) * months[months.length - 1]))),
  };
}

const MEDIAN_BANDS = { ch: medianBand('ch'), ti: medianBand('ti') };

/** Two-year certificate (EBA/AFP/CFP) or three-to-four-year diploma (EFZ/CFC/AFC). */
function qualificationsNamed(text) {
  return {
    eba: /\b(?:eba|afp|cfp)\b/.test(text),
    efz: /\b(?:efz|cfc|afc)\b/.test(text),
  };
}

function payBand(pay, { eba, efz }) {
  // The diploma covers both paths when the title names both or neither.
  const parsed = parsePay((eba && !efz ? pay.EBA : pay.EFZ) ?? pay.EFZ ?? pay.EBA);
  const years = eba && !efz ? parsed.years.slice(0, 2) : parsed.years;
  const first = Math.min(...years.map(([low]) => low));
  const last = Math.max(...years.map(([, high]) => high));
  return annualBand(first, last, parsed.months);
}

function apprenticeshipBand(text, canton) {
  const region = canton === 'TI' ? 'ti' : 'ch';
  const row = APPRENTICESHIP_PAY.find(([, pattern]) => pattern.test(text));
  const pay = row?.[2]?.[region];
  if (!pay) return { ...MEDIAN_BANDS[region], profession: null };
  return { ...payBand(pay, qualificationsNamed(text)), profession: row[0] };
}

/** Confederation, monthly in twelfths: HS1 during, HS2 after the bachelor, HS3 after the master. */
export const FEDERAL_INTERNSHIP_MONTHLY = Object.freeze({ duringBachelor: 2875, afterBachelor: 4020, afterMaster: 4500 });
/** Kaufmännischer Verband, thirteen a year: during commercial school, after the baccalaureate. */
export const PRE_DEGREE_INTERNSHIP_MONTHLY = Object.freeze({ duringSchool: 1930, afterBaccalaureate: 2100 });
/** Ticino, thirteen a year: the minimum for the 52-week placement of the commercial baccalaureate, same list as "ti". */
export const TICINO_52_WEEKS_MONTHLY = 1300;

const GRADUATE_RE = /\bmaster\b|\brechtspraktik|\bjuristisch|\blegal\b|\bphd\b|\bpostgrad/;
const STUDENT_JOB_RE = /\bwerkstudent|\bworking student/;
const TICINO_52_WEEKS_RE = /\b52 settimane\b|\bmaturita professionale commerciale\b/;
const DEGREE_RE = /hochschul|universit|\bbachelor\b|\bstudierende\b/;
const PRE_DEGREE_RE = new RegExp([
  String.raw`\bvorpraktik`, String.raw`\bpraktik\w* vor\b`, String.raw`\bpre (?:he[gs]|hes|supsi|fh)\b`,
  String.raw`\bbem\b`, String.raw`\bmatura\b`, String.raw`\bmaturite\b`, String.raw`\b[hw]ms\b`, String.raw`\bmpe\w*\b`, String.raw`\b3 1\b`,
  String.raw`\bkaufmannisch`, String.raw`\bpflege`, String.raw`betreuung\b`, String.raw`\bkinder`, String.raw`\bkita\b`, String.raw`\bcreche\b`,
  String.raw`\bverkauf\b`, String.raw`\bdetailhandel`, String.raw`\bkuche\b`, String.raw`\brestaurant\b`, String.raw`\barztsekretariat\b`,
  String.raw`\boberstufe\b`, String.raw`\bberufsfeld\b`,
].join('|'));

// PRE_DEGREE_RE also covers care, childcare, sales and catering. No official figure was found for a
// placement there before the studies, and the commercial one is closer than the student rates.
function internshipBand(text, canton) {
  const { duringBachelor, afterBachelor, afterMaster } = FEDERAL_INTERNSHIP_MONTHLY;
  if (GRADUATE_RE.test(text)) return annualBand(afterBachelor, afterMaster, [12]);
  if (STUDENT_JOB_RE.test(text)) return annualBand(duringBachelor, afterBachelor, [12]);
  if (canton === 'TI' && TICINO_52_WEEKS_RE.test(text)) {
    return annualBand(TICINO_52_WEEKS_MONTHLY, PRE_DEGREE_INTERNSHIP_MONTHLY.duringSchool, [13]);
  }
  if (!DEGREE_RE.test(text) && PRE_DEGREE_RE.test(text)) {
    const { duringSchool, afterBaccalaureate } = PRE_DEGREE_INTERNSHIP_MONTHLY;
    return annualBand(duringSchool, afterBaccalaureate, [13]);
  }
  return annualBand(duringBachelor, afterMaster, [12]);
}

/**
 * Annual gross band of a training role, first to final year of training for an
 * apprenticeship. Null when the title is not a training role.
 *
 * A trial placement ("Schnupperlehre") lasts a few days and is unpaid as a rule
 * (https://www.berufsberatung.ch/de/einen-betrieb-fuer-die-schnupperlehre-kontaktieren),
 * so it carries the pay of the apprenticeship it introduces and the page says so.
 *
 * @param {string | null | undefined} title Original job title.
 * @param {string | null | undefined} canton Two-letter canton code.
 * @returns {{ min: number, max: number, kind: import('./training-role.mjs').TrainingKind, profession: string | null } | null}
 */
export function trainingPayBand(title, canton) {
  const kind = classifyTrainingRole(title);
  if (!kind) return null;
  const text = normalizeTrainingTitle(title);
  const region = String(canton ?? '').toUpperCase();
  if (kind === 'internship') return { ...internshipBand(text, region), kind, profession: null };
  return { ...apprenticeshipBand(text, region), kind };
}

let trainingBands = null;

/** Every [min, max] pair this module can produce. */
export function allTrainingBands() {
  if (trainingBands) return trainingBands;
  const apprenticeships = APPRENTICESHIP_PAY.flatMap(([, , pay]) => Object.values(pay))
    .flatMap((pay) => [payBand(pay, { eba: true, efz: false }), payBand(pay, { eba: false, efz: true })]);
  // One title per branch of internshipBand().
  const internships = ['', 'master', 'werkstudent', 'vorpraktikum', '52 settimane'].map((text) => internshipBand(text, 'TI'));
  trainingBands = [...Object.values(MEDIAN_BANDS), ...apprenticeships, ...internships].map(({ min, max }) => [min, max]);
  return trainingBands;
}

export { APPRENTICESHIP_PAY, MEDIAN_BANDS };
