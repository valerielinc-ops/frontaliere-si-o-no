import { NASPI_AMOUNTS_BY_YEAR, naspiAmountsText } from '../../services/naspiParameters';
import { formatInteger } from '../../services/seo/simulationFaq';
import {
  comparisonHeading,
  comparisonParagraph,
  isComparisonPath,
  renderComparisonSources,
  renderComparisonTable,
  type ComparisonLocale,
  type ComparisonSource,
} from './comparisonTable';

export const UNEMPLOYMENT_COMPARISON_PATH = '/guida-frontaliere/disoccupazione-transfrontaliera';
const YEAR = 2026;

/**
 * Retribuzione media mensile da cui la NASpI arriva al massimale: la formula di
 * legge (75% fino alla retribuzione di riferimento, 25% oltre) risolta sul tetto.
 */
export function naspiCapWageEUR(year: keyof typeof NASPI_AMOUNTS_BY_YEAR = YEAR): number {
  const { referenceWageEUR, maxMonthlyEUR } = NASPI_AMOUNTS_BY_YEAR[year];
  return referenceWageEUR + (maxMonthlyEUR - 0.75 * referenceWageEUR) / 0.25;
}

interface Amounts {
  readonly max: string;
  readonly reference: string;
  readonly capWage: string;
}

interface Copy {
  readonly heading: string;
  readonly verdict: (a: Amounts) => string;
  /** What someone living in Italy does after losing the Swiss job, in order. */
  readonly stepsIntro: string;
  readonly steps: readonly string[];
  readonly caption: string;
  readonly columns: readonly [string, string, string];
  readonly rows: (a: Amounts) => readonly (readonly [string, string, string])[];
  readonly residentHeading: string;
  readonly resident: string;
  readonly reformHeading: string;
  readonly reform: string;
  readonly sources: readonly ComparisonSource[];
}

const INPS_NASPI = 'https://www.inps.it/it/it/dettaglio-scheda.it.schede-servizio-strumento.schede-servizi.50593.naspi-indennit-mensile-di-disoccupazione.html';
const INPS_FRONTIER = 'https://www.inps.it/it/it/dettaglio-scheda.it.schede-servizio-strumento.schede-servizi.50188.Indennit--di-disoccupazione-lavoratori-frontalieri-e-diversi-dai-frontalieri,-prevista-dai-Regolamenti-UE-di-sicurezza-sociale.html';
const INPS_CIRCULAR = 'https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15147/Allegati/16539_Circolare-numero-4-del-28-01-2026.pdf';

const COPY: Record<ComparisonLocale, Copy> = {
  it: {
    heading: 'NASpI o cassa di disoccupazione svizzera: chi paga e quanto',
    verdict: ({ max, capWage }) =>
      `<strong>Se il contratto svizzero è finito paga l’Italia: NASpI, al massimo ${max} € lordi al mese nel ${YEAR}.</strong> Il tetto si raggiunge già con una retribuzione media di circa ${capWage} € al mese. <strong>Se il contratto continua a orario ridotto paga la cassa svizzera: l’80% del guadagno perso.</strong>`,
    stepsIntro: 'Se hai perso il lavoro in Svizzera e abiti in Italia, i passi sono quattro:',
    steps: [
      '<strong>Chiedi il PD U1</strong> per iscritto a una cassa di disoccupazione svizzera appena sai quando finisce il contratto.',
      '<strong>Presenta la domanda di NASpI</strong> online all’INPS entro 68 giorni dalla cessazione. Se la presenti entro l’ottavo giorno, l’indennità parte dall’ottavo giorno.',
      '<strong>Allega i documenti</strong>: PD U1, contratto e buste paga svizzere. Se il PD U1 non è ancora arrivato presenta comunque la domanda: l’INPS chiede i dati all’istituzione svizzera.',
      '<strong>Vai al centro per l’impiego</strong> entro 15 giorni dalla domanda per firmare il patto di servizio.',
    ],
    caption: `NASpI e indennità svizzera per lavoro ridotto a confronto, regole e importi ${YEAR}`,
    columns: ['Voce', 'Disoccupazione totale: NASpI', 'Lavoro ridotto: cassa svizzera'],
    rows: ({ max, reference }) => [
      ['Quando si applica', 'Il rapporto di lavoro in Svizzera è cessato', 'Il contratto resta in vigore e l’azienda riduce o sospende il lavoro per un periodo'],
      ['Chi paga', 'INPS, lo Stato di residenza', 'La cassa di disoccupazione svizzera; il datore versa l’indennità nel giorno di paga'],
      ['Requisiti', 'Perdita involontaria del lavoro e almeno 13 settimane di contributi negli ultimi 4 anni; valgono i periodi svizzeri', 'Nessun periodo minimo di contribuzione; contratto non disdetto e non a termine; ore perse pari ad almeno il 10% di quelle dell’azienda'],
      ['Importo', `75% della retribuzione media fino a ${reference} € e 25% sulla parte oltre, massimo ${max} € lordi al mese; meno 3% al mese dal sesto mese (dall’ottavo se hai compiuto 55 anni)`, '80% della perdita di guadagno computabile, dopo il periodo di attesa'],
      ['Da quando si paga', 'Dall’ottavo giorno dopo la cessazione se presenti la domanda entro l’ottavo giorno; se la presenti dopo, dal giorno successivo alla domanda', 'Un giorno di attesa per ogni mese di lavoro ridotto; l’indennità di quel giorno è a carico del datore'],
      ['Durata', 'Metà delle settimane di contributi degli ultimi 4 anni: al massimo 24 mesi', '12 mesi per ogni termine quadro di due anni, portati a 24 fino al 31 gennaio 2027'],
      ['Domanda', 'La presenti tu online all’INPS entro 68 giorni dalla cessazione', 'La presenta il datore: preannuncio al Cantone di regola 10 giorni prima, conteggio alla cassa entro 3 mesi'],
      ['PD U1', 'Va allegato: lo chiedi per iscritto a una cassa di disoccupazione svizzera. Se manca, l’INPS chiede i dati all’istituzione estera', 'Non serve: la pratica resta in Svizzera'],
    ],
    residentHeading: 'Disoccupazione totale in Svizzera: vale per chi ci abita',
    resident: 'Se hai perso il lavoro e abiti in Italia, queste regole non ti riguardano: chiedi la NASpI. Chi abita in Svizzera si annuncia per il collocamento al più tardi il primo giorno per cui chiede l’indennità, e la fa valere presso la cassa entro tre mesi dalla fine del mese a cui si riferisce. <strong>L’attesa è di regola di 5 giorni</strong>; senza figli minori di 25 anni a carico sale a 10, 15 o 20 giorni se il guadagno assicurato supera 60’000, 90’000 o 125’000 franchi all’anno. <strong>La durata massima è di 520 indennità giornaliere</strong>, cinque per settimana, con almeno 22 mesi di contributi e 55 anni compiuti, oppure con una rendita per un’invalidità di almeno il 40%. Di regola sono 400 con 18 mesi di contributi e 260 con 12; al massimo 200 sotto i 25 anni senza figli a carico.',
    reformHeading: 'Riforma UE: cosa cambia per chi lavora in Svizzera',
    reform: 'Il regolamento (UE) 2026/2359 sposta il pagamento sullo Stato dell’ultimo impiego dopo almeno 22 settimane consecutive di lavoro. Nell’UE questa regola si applica dal 2 novembre 2028. <strong>Per la Svizzera non vale ancora:</strong> serve il suo consenso nel Comitato misto e, secondo la SECO, finora non è stata presentata alcuna domanda di recepimento. Fino ad allora chi resta senza lavoro chiede la NASpI.',
    sources: [
      { label: 'INPS, NASpI', url: INPS_NASPI },
      { label: 'INPS, disoccupazione dei frontalieri', url: INPS_FRONTIER },
      { label: 'INPS, circolare 4/2026', url: INPS_CIRCULAR },
      { label: 'SECO, indennità per lavoro ridotto', url: 'https://www.arbeit.swiss/it/datori-di-lavoro/indennita-per-lavoro-ridotto-ilr' },
      { label: 'Fedlex, LADI art. 17-27 e 31-38', url: 'https://www.fedlex.admin.ch/eli/cc/1982/2184_2184_2184/it' },
      { label: 'SECO, regolamento 883/2004', url: 'https://www.arbeit.swiss/it/centro-dinformazione/regolamento-8832004-ue' },
    ],
  },
  en: {
    heading: 'NASpI or Swiss unemployment fund: who pays and how much',
    verdict: ({ max, capWage }) =>
      `<strong>If your Swiss contract has ended, Italy pays: NASpI, up to €${max} gross per month in ${YEAR}.</strong> An average wage of about €${capWage} per month is enough to reach the cap. <strong>If the contract continues on reduced hours, the Swiss fund pays 80% of the earnings you lose.</strong>`,
    stepsIntro: 'If you have lost your job in Switzerland and live in Italy, there are four steps:',
    steps: [
      '<strong>Request the PD U1</strong> in writing from a Swiss unemployment fund as soon as you know when the contract ends.',
      '<strong>Apply for NASpI</strong> online to INPS within 68 days of the end of the job. If you apply by the eighth day, the benefit starts on the eighth day.',
      '<strong>Attach the documents</strong>: PD U1, contract and Swiss payslips. If the PD U1 has not arrived yet, apply anyway: INPS asks the Swiss institution for the data.',
      '<strong>Go to the Italian job centre</strong> (centro per l’impiego) within 15 days of the application to sign the service agreement.',
    ],
    caption: `NASpI and Swiss short-time work compensation compared, ${YEAR} rules and amounts`,
    columns: ['Item', 'Full unemployment: NASpI', 'Short-time work: Swiss fund'],
    rows: ({ max, reference }) => [
      ['When it applies', 'Your employment in Switzerland has ended', 'The contract stays in force and the company cuts or suspends work for a time'],
      ['Who pays', 'INPS, the country of residence', 'The Swiss unemployment fund; the employer pays the compensation on the usual payday'],
      ['Requirements', 'Involuntary job loss and at least 13 weeks of contributions in the last 4 years; Swiss periods count', 'No minimum contribution period; contract neither terminated nor fixed-term; lost hours equal to at least 10% of the company’s hours'],
      ['Amount', `75% of the average wage up to €${reference} plus 25% of the part above it, capped at €${max} gross per month; 3% less each month from the sixth month (the eighth if you are 55 or older)`, '80% of the eligible loss of earnings, after the waiting period'],
      ['Paid from', 'The eighth day after the job ends if you apply by the eighth day; if you apply later, the day after your application', 'One waiting day for each month of short-time work; the employer bears the compensation for that day'],
      ['Duration', 'Half the contribution weeks of the last 4 years: 24 months at most', '12 months in each two-year framework period, raised to 24 until 31 January 2027'],
      ['Application', 'You apply online to INPS within 68 days of the end of the job', 'The employer applies: notice to the canton normally 10 days ahead, claim to the fund within 3 months'],
      ['PD U1', 'Attach it: request it in writing from a Swiss unemployment fund. If it is missing, INPS asks the foreign institution for the data', 'Not needed: the case stays in Switzerland'],
    ],
    residentHeading: 'Full unemployment in Switzerland: for people who live there',
    resident: 'If you have lost your job and live in Italy, these rules do not apply to you: claim NASpI. People living in Switzerland register for job placement no later than the first day for which they claim benefits, and submit the claim to the fund within three months of the end of the month concerned. <strong>The waiting period is normally 5 days</strong>; without dependent children under 25 it rises to 10, 15 or 20 days if insured earnings exceed CHF 60,000, 90,000 or 125,000 a year. <strong>The maximum duration is 520 daily allowances</strong>, five per week, with at least 22 months of contributions and age 55 or over, or with a pension for a disability of at least 40%. As a rule it is 400 with 18 months of contributions and 260 with 12; at most 200 for people under 25 without dependent children.',
    reformHeading: 'EU reform: what changes for people working in Switzerland',
    reform: 'Regulation (EU) 2026/2359 moves payment to the country of last employment after at least 22 consecutive weeks of work. Within the EU this rule applies from 2 November 2028. <strong>It does not yet apply to Switzerland:</strong> Swiss consent in the Joint Committee is required and, according to SECO, no request to adopt it has been made so far. Until then, cross-border workers who lose their job claim NASpI.',
    sources: [
      { label: 'INPS, NASpI (Italian)', url: INPS_NASPI },
      { label: 'INPS, unemployment of cross-border workers (Italian)', url: INPS_FRONTIER },
      { label: 'INPS, circular 4/2026 (Italian)', url: INPS_CIRCULAR },
      { label: 'SECO, short-time working compensation', url: 'https://www.arbeit.swiss/en/short-time-working-compensation' },
      { label: 'Fedlex, AVIG art. 17-27 and 31-38 (German)', url: 'https://www.fedlex.admin.ch/eli/cc/1982/2184_2184_2184/de' },
      { label: 'SECO, Regulation 883/2004', url: 'https://www.arbeit.swiss/en/regulation-ec-no-8832004' },
    ],
  },
  de: {
    heading: 'NASpI oder Schweizer Arbeitslosenkasse: wer zahlt und wie viel',
    verdict: ({ max, capWage }) =>
      `<strong>Ist der Schweizer Arbeitsvertrag beendet, zahlt Italien: NASpI, ${YEAR} höchstens ${max} € brutto im Monat.</strong> Der Höchstbetrag ist schon bei einem Durchschnittslohn von rund ${capWage} € im Monat erreicht. <strong>Läuft der Vertrag mit Kurzarbeit weiter, zahlt die Schweizer Kasse 80 % des Verdienstausfalls.</strong>`,
    stepsIntro: 'Haben Sie Ihre Stelle in der Schweiz verloren und wohnen in Italien, sind es vier Schritte:',
    steps: [
      '<strong>Verlangen Sie das PD U1</strong> schriftlich bei einer Schweizer Arbeitslosenkasse, sobald Sie wissen, wann der Vertrag endet.',
      '<strong>Stellen Sie den NASpI-Antrag</strong> online bei der INPS innert 68 Tagen nach Ende der Stelle. Stellen Sie ihn bis zum achten Tag, beginnt die Leistung am achten Tag.',
      '<strong>Legen Sie die Unterlagen bei</strong>: PD U1, Vertrag und Schweizer Lohnabrechnungen. Ist das PD U1 noch nicht da, stellen Sie den Antrag trotzdem: Die INPS holt die Angaben beim Schweizer Träger ein.',
      '<strong>Gehen Sie zum italienischen Arbeitsamt</strong> (centro per l’impiego), innert 15 Tagen nach dem Antrag, um die Eingliederungsvereinbarung zu unterschreiben.',
    ],
    caption: `NASpI und Schweizer Kurzarbeitsentschädigung im Vergleich, Regeln und Beträge ${YEAR}`,
    columns: ['Punkt', 'Vollarbeitslosigkeit: NASpI', 'Kurzarbeit: Schweizer Kasse'],
    rows: ({ max, reference }) => [
      ['Wann gilt es', 'Das Arbeitsverhältnis in der Schweiz ist beendet', 'Der Vertrag bleibt bestehen und der Betrieb kürzt oder unterbricht die Arbeit vorübergehend'],
      ['Wer zahlt', 'INPS, der Wohnsitzstaat', 'Die Schweizer Arbeitslosenkasse; der Arbeitgeber zahlt die Entschädigung am üblichen Zahltag aus'],
      ['Voraussetzungen', 'Unfreiwilliger Verlust der Stelle und mindestens 13 Beitragswochen in den letzten 4 Jahren; Schweizer Zeiten zählen', 'Keine Mindestbeitragszeit; Vertrag weder gekündigt noch befristet; Ausfall von mindestens 10 % der Arbeitsstunden des Betriebs'],
      ['Betrag', `75 % des Durchschnittslohns bis ${reference} € und 25 % des Teils darüber, höchstens ${max} € brutto im Monat; ab dem sechsten Monat 3 % weniger pro Monat (ab dem achten, wenn Sie 55 oder älter sind)`, '80 % des anrechenbaren Verdienstausfalls, nach der Wartezeit'],
      ['Zahlung ab', 'Ab dem achten Tag nach Ende der Stelle, wenn Sie den Antrag bis zum achten Tag stellen; bei späterem Antrag ab dem Tag danach', 'Ein Wartetag pro Monat Kurzarbeit; die Entschädigung für diesen Tag trägt der Arbeitgeber'],
      ['Dauer', 'Die Hälfte der Beitragswochen der letzten 4 Jahre: höchstens 24 Monate', '12 Monate pro zweijährige Rahmenfrist, bis 31. Januar 2027 auf 24 erhöht'],
      ['Antrag', 'Sie stellen ihn online bei der INPS innert 68 Tagen nach Ende der Stelle', 'Der Arbeitgeber stellt ihn: Voranmeldung beim Kanton in der Regel 10 Tage vorher, Abrechnung mit der Kasse innert 3 Monaten'],
      ['PD U1', 'Beilegen: schriftlich bei einer Schweizer Arbeitslosenkasse verlangen. Fehlt es, holt die INPS die Angaben beim ausländischen Träger ein', 'Nicht nötig: Das Verfahren bleibt in der Schweiz'],
    ],
    residentHeading: 'Vollarbeitslosigkeit in der Schweiz: für Personen, die dort wohnen',
    resident: 'Haben Sie Ihre Stelle verloren und wohnen in Italien, gelten diese Regeln nicht für Sie: Beantragen Sie die NASpI. Wer in der Schweiz wohnt, meldet sich spätestens am ersten Tag, für den er Arbeitslosenentschädigung beansprucht, zur Arbeitsvermittlung an und macht den Anspruch innert drei Monaten nach Ende des betreffenden Monats bei der Kasse geltend. <strong>Die Wartezeit beträgt in der Regel 5 Tage</strong>; ohne Unterhaltspflicht für Kinder unter 25 Jahren sind es 10, 15 oder 20 Tage, wenn der versicherte Verdienst 60’000, 90’000 oder 125’000 Franken im Jahr übersteigt. <strong>Die Höchstdauer beträgt 520 Taggelder</strong>, fünf pro Woche, mit mindestens 22 Beitragsmonaten und ab 55 Jahren oder mit einer Rente bei einem Invaliditätsgrad von mindestens 40 %. In der Regel sind es 400 mit 18 und 260 mit 12 Beitragsmonaten; höchstens 200 unter 25 Jahren ohne Unterhaltspflicht für Kinder.',
    reformHeading: 'EU-Reform: was sich für Beschäftigte in der Schweiz ändert',
    reform: 'Die Verordnung (EU) 2026/2359 überträgt die Zahlung nach mindestens 22 zusammenhängenden Arbeitswochen dem Staat der letzten Beschäftigung. In der EU gilt diese Regel ab 2. November 2028. <strong>Für die Schweiz gilt sie noch nicht:</strong> Nötig ist ihre Zustimmung im Gemischten Ausschuss, und laut SECO wurde bisher kein Antrag auf Übernahme gestellt. Bis dahin beantragen Grenzgänger nach dem Verlust der Stelle die NASpI.',
    sources: [
      { label: 'INPS, NASpI (Italienisch)', url: INPS_NASPI },
      { label: 'INPS, Arbeitslosigkeit von Grenzgängern (Italienisch)', url: INPS_FRONTIER },
      { label: 'INPS, Rundschreiben 4/2026 (Italienisch)', url: INPS_CIRCULAR },
      { label: 'SECO, Kurzarbeitsentschädigung', url: 'https://www.arbeit.swiss/de/kurzarbeitsentschaedigung-kae' },
      { label: 'Fedlex, AVIG Art. 17-27 und 31-38', url: 'https://www.fedlex.admin.ch/eli/cc/1982/2184_2184_2184/de' },
      { label: 'SECO, Verordnung 883/2004', url: 'https://www.arbeit.swiss/de/eu-verordnung-8832004' },
    ],
  },
  fr: {
    heading: 'NASpI ou caisse de chômage suisse : qui paie et combien',
    verdict: ({ max, capWage }) =>
      `<strong>Si le contrat suisse a pris fin, c’est l’Italie qui paie : la NASpI, au maximum ${max} € bruts par mois en ${YEAR}.</strong> Un salaire moyen d’environ ${capWage} € par mois suffit pour atteindre ce plafond. <strong>Si le contrat continue avec un horaire réduit, la caisse suisse paie 80 % du gain perdu.</strong>`,
    stepsIntro: 'Si vous avez perdu votre emploi en Suisse et habitez en Italie, il y a quatre étapes :',
    steps: [
      '<strong>Demandez le PD U1</strong> par écrit à une caisse de chômage suisse dès que vous savez quand le contrat prend fin.',
      '<strong>Déposez la demande de NASpI</strong> en ligne auprès de l’INPS dans les 68 jours suivant la fin de l’emploi. Si vous la déposez au plus tard le huitième jour, l’indemnité commence le huitième jour.',
      '<strong>Joignez les documents</strong> : PD U1, contrat et fiches de paie suisses. Si le PD U1 n’est pas encore arrivé, déposez quand même la demande : l’INPS demande les données à l’institution suisse.',
      '<strong>Allez au centre pour l’emploi italien</strong> (centro per l’impiego) dans les 15 jours suivant la demande pour signer le pacte de service.',
    ],
    caption: `NASpI et indemnité suisse en cas de réduction de l’horaire de travail, règles et montants ${YEAR}`,
    columns: ['Élément', 'Chômage complet : NASpI', 'Horaire réduit : caisse suisse'],
    rows: ({ max, reference }) => [
      ['Quand elle s’applique', 'L’emploi en Suisse a pris fin', 'Le contrat reste en vigueur et l’entreprise réduit ou suspend le travail pendant un temps'],
      ['Qui paie', 'L’INPS, l’État de résidence', 'La caisse de chômage suisse ; l’employeur verse l’indemnité le jour de paie habituel'],
      ['Conditions', 'Perte involontaire de l’emploi et au moins 13 semaines de cotisations au cours des 4 dernières années ; les périodes suisses comptent', 'Aucune période minimale de cotisation ; contrat ni résilié ni à durée déterminée ; heures perdues égales à au moins 10 % de celles de l’entreprise'],
      ['Montant', `75 % du salaire moyen jusqu’à ${reference} € et 25 % de la part au-delà, au maximum ${max} € bruts par mois ; 3 % de moins par mois dès le sixième mois (dès le huitième si vous avez 55 ans ou plus)`, '80 % de la perte de gain prise en considération, après le délai d’attente'],
      ['Versée dès', 'Le huitième jour après la fin de l’emploi si vous déposez la demande au plus tard le huitième jour ; si vous la déposez plus tard, le lendemain de la demande', 'Un jour d’attente par mois de travail réduit ; l’indemnité de ce jour est à la charge de l’employeur'],
      ['Durée', 'La moitié des semaines cotisées des 4 dernières années : 24 mois au maximum', '12 mois par délai-cadre de deux ans, portés à 24 jusqu’au 31 janvier 2027'],
      ['Demande', 'Vous la déposez en ligne auprès de l’INPS dans les 68 jours suivant la fin de l’emploi', 'L’employeur la dépose : préavis au canton en règle générale 10 jours avant, décompte à la caisse dans les 3 mois'],
      ['PD U1', 'À joindre : demandez-le par écrit à une caisse de chômage suisse. S’il manque, l’INPS demande les données à l’institution étrangère', 'Pas nécessaire : le dossier reste en Suisse'],
    ],
    residentHeading: 'Chômage complet en Suisse : pour les personnes qui y habitent',
    resident: 'Si vous avez perdu votre emploi et habitez en Italie, ces règles ne vous concernent pas : demandez la NASpI. Les personnes qui habitent en Suisse s’annoncent en vue du placement au plus tard le premier jour pour lequel elles demandent l’indemnité, et la font valoir auprès de la caisse dans les trois mois suivant la fin du mois concerné. <strong>Le délai d’attente est en règle générale de 5 jours</strong> ; sans enfant à charge de moins de 25 ans, il passe à 10, 15 ou 20 jours si le gain assuré dépasse 60’000, 90’000 ou 125’000 francs par an. <strong>La durée maximale est de 520 indemnités journalières</strong>, cinq par semaine, avec au moins 22 mois de cotisation et 55 ans révolus, ou avec une rente pour une invalidité d’au moins 40 %. En règle générale, elle est de 400 avec 18 mois de cotisation et de 260 avec 12 ; au maximum 200 avant 25 ans sans enfant à charge.',
    reformHeading: 'Réforme de l’UE : ce qui change pour les personnes travaillant en Suisse',
    reform: 'Le règlement (UE) 2026/2359 confie le paiement à l’État du dernier emploi après au moins 22 semaines de travail consécutives. Dans l’UE, cette règle s’applique dès le 2 novembre 2028. <strong>Elle ne vaut pas encore pour la Suisse :</strong> son accord au sein du Comité mixte est nécessaire et, selon le SECO, aucune demande de reprise n’a été présentée à ce jour. D’ici là, les frontaliers qui perdent leur emploi demandent la NASpI.',
    sources: [
      { label: 'INPS, NASpI (en italien)', url: INPS_NASPI },
      { label: 'INPS, chômage des frontaliers (en italien)', url: INPS_FRONTIER },
      { label: 'INPS, circulaire 4/2026 (en italien)', url: INPS_CIRCULAR },
      { label: 'SECO, réduction de l’horaire de travail', url: 'https://www.arbeit.swiss/fr/indemnite-en-cas-de-reduction-de-lhoraire-de-travail' },
      { label: 'Fedlex, LACI art. 17-27 et 31-38', url: 'https://www.fedlex.admin.ch/eli/cc/1982/2184_2184_2184/fr' },
      { label: 'SECO, règlement 883/2004', url: 'https://www.arbeit.swiss/fr/reglement-n-8832004-ue' },
    ],
  },
};

/** Confronto NASpI / cassa svizzera, in testa alla guida sulla disoccupazione; null sulle altre pagine. */
export function renderUnemploymentComparison(italianPath: string, locale: ComparisonLocale): string[] | null {
  if (!isComparisonPath(italianPath, UNEMPLOYMENT_COMPARISON_PATH)) return null;
  const copy = COPY[locale];
  const { referenceWage, maxMonthly } = naspiAmountsText(locale, YEAR);
  const amounts: Amounts = { max: maxMonthly, reference: referenceWage, capWage: formatInteger(naspiCapWageEUR(), locale) };
  return [
    comparisonHeading(copy.heading),
    comparisonParagraph(copy.verdict(amounts)),
    `${comparisonParagraph(copy.stepsIntro)}<ol class="list-decimal space-y-2 pl-6">${copy.steps.map((step) => `<li>${step}</li>`).join('')}</ol>`,
    renderComparisonTable({ id: 'unemployment-comparison', caption: copy.caption, columns: copy.columns, rows: copy.rows(amounts) }),
    comparisonHeading(copy.residentHeading),
    comparisonParagraph(copy.resident),
    comparisonHeading(copy.reformHeading),
    comparisonParagraph(copy.reform),
    renderComparisonSources(locale, copy.sources),
  ];
}
