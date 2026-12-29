/**
 * Prose of the weekly «companies hiring in Ticino» pages: the index and the
 * town pages. (Company-in-a-town pages: ./companyCityCopy.ts.)
 *
 * The count is a number of ads. It does not say why a company advertises, when
 * the best moment to apply is or how many people it will hire, so the text
 * does not either; travel times are left to the timetable and the live map.
 */
import { BORDER_WAIT_LOCALE_PREFIX, BORDER_WAIT_MAP_SECTION } from '../borderWaitData';

export type WeeklyEmployersCopyLocale = 'it' | 'en' | 'de' | 'fr';

export interface WeeklyEmployersContext {
  readonly h: string;
  /** HTML paragraphs. */
  readonly p1: string;
  readonly p2: string;
}

export interface WeeklyEmployersProse {
  /** Index page: what the count is. */
  readonly indexMethodology: string;
  /** Index page: how to choose a town. */
  readonly indexUse: string;
  /** Town page: who the list is for; `place` already carries its preposition. */
  readonly editorial: (place: string) => string;
  /** Town page: how the list is built. */
  readonly methodology: string;
  readonly context: (args: { city: string; isRegional: boolean; jobsCount: number; companiesCount: number }) => WeeklyEmployersContext;
}

const mapHref = (locale: WeeklyEmployersCopyLocale): string => `${BORDER_WAIT_LOCALE_PREFIX[locale]}/${BORDER_WAIT_MAP_SECTION[locale]}/`;

export const WEEKLY_EMPLOYERS_PROSE: Record<WeeklyEmployersCopyLocale, WeeklyEmployersProse> = {
  it: {
    indexMethodology: 'Come funziona. Contiamo gli annunci attivi in Ticino per azienda e per città e li confrontiamo con la rilevazione della settimana precedente: un numero positivo vuol dire che ci sono più annunci di prima, uno negativo che ce ne sono meno. Lugano, Mendrisio, Chiasso, Stabio, Bellinzona e Locarno hanno una pagina ciascuna, più una pagina per tutto il Ticino. Un aumento dice che l\'azienda pubblica più annunci, non quante persone assumerà.',
    indexUse: 'Come scegliere la città. Chiasso, Stabio e Mendrisio sono le più vicine al confine con l\'Italia; Lugano, Bellinzona e Locarno sono più lontane. Prima di candidarti calcola il tragitto da casa tua: in treno con l\'orario ufficiale delle ferrovie, in auto contando le code ai valichi nelle ore di punta. Nella pagina della città trovi le aziende con più annunci; se un\'azienda cerca personale in più città, puoi confrontare le sedi prima di aprire l\'annuncio.',
    editorial: (place) => `L'elenco mostra quali aziende hanno più annunci aperti ${place} e come cambia il numero da una settimana all'altra. Serve a chi cerca il primo lavoro in Svizzera, a chi lavora già in Ticino e vuole cambiare, e a chi vuole tenere d'occhio un'azienda precisa. Per una candidatura spontanea guarda prima se l'azienda le accetta nella sezione carriere del suo sito.`,
    methodology: 'Come è fatto l\'elenco: contiamo gli annunci attivi per azienda e li confrontiamo con la rilevazione della settimana precedente. Un\'azienda che non compariva in nessuna rilevazione precedente sta in un elenco a parte. I ruoli più richiesti sono raggruppati per le prime tre parole del titolo dell\'annuncio, quindi due modi di scrivere lo stesso mestiere possono restare separati.',
    context: ({ city, isRegional, jobsCount, companiesCount }) => {
      const where = isRegional ? '' : ` a ${city}`;
      const target = isRegional ? 'al posto di lavoro' : `a ${city}`;
      return {
        h: `Come leggere la rilevazione settimanale${where} da frontaliere`,
        p1: `Qui sopra ci sono ${jobsCount} posizioni aperte${where} in ${companiesCount} aziende. La differenza rispetto alla settimana scorsa dice solo se gli annunci sono aumentati o diminuiti: può dipendere da nuove ricerche, da posti coperti o da annunci ripubblicati. Usala per capire quali aziende guardare per prime, poi leggi gli annunci.`,
        p2: `Prima di candidarti fai tre cose. Calcola il netto dello stipendio indicato nel <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a>. Prova il tragitto fino ${target} e guarda le code sulla <a class="s-IjpSYt" href="${mapHref('it')}">mappa live dei valichi</a>. Se la professione è regolamentata, chiedi presto il riconoscimento del titolo italiano all'ente competente: può richiedere mesi.`,
      };
    },
  },
  en: {
    indexMethodology: 'How it works. We count the active ads in Ticino by company and by town and compare them with the previous weekly count: a positive number means there are more ads than before, a negative one that there are fewer. Lugano, Mendrisio, Chiasso, Stabio, Bellinzona and Locarno each have a page, plus one for the whole of Ticino. An increase tells you that the company is publishing more ads, not how many people it will hire.',
    indexUse: 'How to choose a town. Chiasso, Stabio and Mendrisio are the closest to the Italian border; Lugano, Bellinzona and Locarno are further away. Before you apply, work out the journey from your home: by train with the official railway timetable, by car allowing for rush-hour queues at the border. The town page lists the companies with the most ads; if a company is hiring in several towns, you can compare the locations before opening the ad.',
    editorial: (place) => `The list shows which companies have the most open ads ${place} and how the number changes from week to week. It is for people looking for a first job in Switzerland, for those who already work in Ticino and want a change, and for anyone keeping an eye on a specific company. Before you send a speculative application, check in the careers section of the company’s website whether it accepts them.`,
    methodology: 'How the list is built: we count the active ads by company and compare them with the previous weekly count. A company that did not appear in any previous count is listed separately. The most requested roles are grouped by the first three words of the ad title, so two spellings of the same job may stay separate.',
    context: ({ city, isRegional, jobsCount, companiesCount }) => {
      const where = isRegional ? '' : ` in ${city}`;
      const target = isRegional ? 'to the workplace' : `to ${city}`;
      return {
        h: `How to read the weekly figures${where} as a cross-border worker`,
        p1: `The list above has ${jobsCount} open positions${where} at ${companiesCount} companies. The difference from last week only says whether there are more or fewer ads: the reason can be new searches, filled positions or republished ads. Use it to decide which companies to look at first, then read the ads.`,
        p2: `Do three things before you apply. Work out the net of the salary quoted in the <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a>. Try the journey ${target} and check the queues on the <a class="s-IjpSYt" href="${mapHref('en')}">live crossings map</a>. If the profession is regulated, apply early to the competent body to have your Italian qualification recognised: it can take months.`,
      };
    },
  },
  de: {
    indexMethodology: 'So funktioniert es. Wir zählen die aktiven Inserate im Tessin nach Unternehmen und Ort und vergleichen sie mit der Zählung der Vorwoche: Eine positive Zahl bedeutet mehr Inserate als zuvor, eine negative weniger. Lugano, Mendrisio, Chiasso, Stabio, Bellinzona und Locarno haben je eine eigene Seite, dazu kommt eine für das ganze Tessin. Ein Anstieg sagt, dass das Unternehmen mehr Inserate veröffentlicht, nicht wie viele Personen es einstellt.',
    indexUse: 'So wählen Sie den Ort. Chiasso, Stabio und Mendrisio liegen am nächsten an der italienischen Grenze; Lugano, Bellinzona und Locarno sind weiter entfernt. Berechnen Sie vor der Bewerbung den Weg von Ihrem Wohnort aus: mit dem offiziellen Fahrplan der Bahn oder im Auto mit den Staus an der Grenze zu Stosszeiten. Auf der Ortsseite stehen die Unternehmen mit den meisten Inseraten. Sucht ein Unternehmen an mehreren Orten, können Sie die Standorte vergleichen, bevor Sie das Inserat öffnen.',
    editorial: (place) => `Die Liste zeigt, welche Unternehmen ${place} die meisten offenen Inserate haben und wie sich die Zahl von Woche zu Woche ändert. Sie hilft allen, die eine erste Stelle in der Schweiz suchen, bereits im Tessin arbeiten und wechseln möchten oder ein bestimmtes Unternehmen im Auge behalten. Prüfen Sie vor einer Initiativbewerbung im Karrierebereich der Website, ob das Unternehmen solche Bewerbungen annimmt.`,
    methodology: 'So entsteht die Liste: Wir zählen die aktiven Inserate pro Unternehmen und vergleichen sie mit der Zählung der Vorwoche. Ein Unternehmen, das in keiner früheren Zählung vorkam, steht in einer eigenen Liste. Die gefragtesten Funktionen sind nach den ersten drei Wörtern des Stellentitels gruppiert, zwei Schreibweisen desselben Berufs können also getrennt bleiben.',
    context: ({ city, isRegional, jobsCount, companiesCount }) => {
      const where = isRegional ? '' : ` in ${city}`;
      const target = isRegional ? 'zum Arbeitsort' : `nach ${city}`;
      return {
        h: `So lesen Grenzgänger die Wochenzahlen${where}`,
        p1: `Oben stehen ${jobsCount} offene Stellen${where} bei ${companiesCount} Unternehmen. Der Unterschied zur Vorwoche sagt nur, ob es mehr oder weniger Inserate gibt: Gründe können neue Suchen, besetzte Stellen oder neu aufgeschaltete Inserate sein. Nutzen Sie ihn, um zu entscheiden, welche Unternehmen Sie zuerst ansehen, und lesen Sie dann die Inserate.`,
        p2: `Drei Schritte vor der Bewerbung: Berechnen Sie das Netto des angegebenen Lohns im <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a>. Testen Sie den Weg ${target} und prüfen Sie die Staus auf der <a class="s-IjpSYt" href="${mapHref('de')}">Live-Karte der Grenzübergänge</a>. Ist der Beruf reglementiert, beantragen Sie die Anerkennung Ihres italienischen Abschlusses früh bei der zuständigen Stelle: Das kann Monate dauern.`,
      };
    },
  },
  fr: {
    indexMethodology: 'Comment ça marche. Nous comptons les annonces actives au Tessin par entreprise et par ville et les comparons au relevé de la semaine précédente : un nombre positif signifie qu’il y a plus d’annonces qu’avant, un nombre négatif qu’il y en a moins. Lugano, Mendrisio, Chiasso, Stabio, Bellinzona et Locarno ont chacune une page, et une autre couvre tout le Tessin. Une hausse indique que l’entreprise publie plus d’annonces, pas combien de personnes elle engagera.',
    indexUse: 'Comment choisir la ville. Chiasso, Stabio et Mendrisio sont les plus proches de la frontière italienne ; Lugano, Bellinzona et Locarno sont plus éloignées. Avant de postuler, calculez le trajet depuis chez vous : en train avec l’horaire officiel, en voiture en comptant les files à la frontière aux heures de pointe. La page de la ville liste les entreprises qui ont le plus d’annonces ; si une entreprise recrute dans plusieurs villes, vous pouvez comparer les sites avant d’ouvrir l’annonce.',
    editorial: (place) => `La liste montre quelles entreprises ont le plus d’annonces ouvertes ${place} et comment le nombre change d’une semaine à l’autre. Elle sert à ceux qui cherchent un premier emploi en Suisse, à ceux qui travaillent déjà au Tessin et veulent changer, et à ceux qui suivent une entreprise précise. Avant une candidature spontanée, vérifiez dans la rubrique carrières de son site si l’entreprise les accepte.`,
    methodology: 'Comment la liste est faite : nous comptons les annonces actives par entreprise et les comparons au relevé de la semaine précédente. Une entreprise qui ne figurait dans aucun relevé précédent est présentée dans une liste à part. Les fonctions les plus demandées sont regroupées selon les trois premiers mots du titre de l’annonce : deux façons d’écrire le même métier peuvent donc rester séparées.',
    context: ({ city, isRegional, jobsCount, companiesCount }) => {
      const where = isRegional ? '' : ` à ${city}`;
      const target = isRegional ? 'jusqu’au lieu de travail' : `jusqu’à ${city}`;
      return {
        h: `Comment lire le relevé de la semaine${where} quand on est frontalier`,
        p1: `La liste ci-dessus compte ${jobsCount} postes ouverts${where} dans ${companiesCount} entreprises. La différence avec la semaine dernière dit seulement s’il y a plus ou moins d’annonces : cela peut venir de nouvelles recherches, de postes pourvus ou d’annonces republiées. Servez-vous-en pour choisir quelles entreprises regarder d’abord, puis lisez les annonces.`,
        p2: `Trois choses à faire avant de postuler. Calculez le net du salaire indiqué dans le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a>. Essayez le trajet ${target} et regardez les files sur la <a class="s-IjpSYt" href="${mapHref('fr')}">carte en direct des passages frontaliers</a>. Si la profession est réglementée, demandez tôt la reconnaissance de votre diplôme italien à l’organisme compétent : cela peut prendre des mois.`,
      };
    },
  },
};
