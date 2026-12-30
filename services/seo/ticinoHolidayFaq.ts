import { buildTicinoHolidaysEditorial } from '../../build-plugins/shared/ticinoHolidaysEditorial';
import { holidayFocusYear } from '../../build-plugins/shared/ticinoHolidaysCatalog.mjs';

type Locale = 'it' | 'en' | 'de' | 'fr';

// Existing answers on pay and holiday work are kept verbatim.
export function buildTicinoHolidayFaq(locale: Locale, now = new Date(), year = holidayFocusYear(now)) {
  const { rows, dateLabel, nationalDay, weekendSummary, bridgeSummary, decemberQuestion, decemberAnswer } =
    buildTicinoHolidaysEditorial(year, locale);
  const today = now.toISOString().slice(0, 10);
  const upcoming = rows.filter((row) => row.iso >= today).slice(0, 4)
    .map((row) => `${row.label} (${dateLabel(row)})`).join('; ');
  const questions: Record<Locale, [string, string][]> = {
    it: [
      [`Quanti giorni festivi ci sono in Canton Ticino nel ${year}?`, "Il Canton Ticino ha 15 giorni festivi ufficiali (legge del 15 dicembre 2009, RL 843.200): Capodanno, Epifania, San Giuseppe, Lunedì di Pasqua, Primo maggio, Ascensione, Lunedì di Pentecoste, Corpus Domini, SS. Pietro e Paolo, 1° agosto, Assunzione, Ognissanti, Immacolata, Natale e Santo Stefano. Il Venerdì Santo non è un festivo ufficiale."],
      [`Il 1° agosto ${year} è festivo in Ticino?`, `Sì. Il 1° agosto è festivo in tutta la Svizzera e per legge federale è pagato (Costituzione federale, art. 110 cpv. 3). ${nationalDay}.`],
      ["Cosa succede se un festivo cade di sabato o domenica in Svizzera?", `La legge non dà diritto a un giorno libero sostitutivo: se il contratto collettivo o individuale ne prevede uno, vale quello. ${weekendSummary}`],
      ["In che cosa il calendario festivo del Ticino è diverso dagli altri cantoni?", "Ogni cantone stabilisce i propri giorni festivi; di federale c'è il 1° agosto. Il Ticino ne ha 15 ed è, alla pari con Svitto, il cantone che ne ha di più. Se cambi cantone di lavoro, controlla il calendario del nuovo cantone."],
      ["Le festività italiane (25 aprile, 2 giugno) valgono per il frontaliere?", "No. Chi lavora in Ticino segue il calendario del luogo di lavoro. Il 25 aprile, il 2 giugno e il santo patrono italiano non sono festivi in Ticino: per non andare al lavoro servono ferie o un permesso concordato con il datore di lavoro."],
      ["Come viene pagato il frontaliere nei giorni festivi in Ticino?", "Per legge è pagato solo il 1° agosto; per gli altri festivi conta il contratto (individuale, collettivo o normale). La legge sul lavoro parifica alla domenica il 1° agosto e al massimo altri otto festivi scelti dal Cantone (art. 20a): in quei giorni il lavoro domenicale temporaneo dà diritto a un supplemento del 50% (art. 19). Altre maggiorazioni le decide il contratto collettivo."],
      [`Quali sono i ponti migliori per frontalieri nel ${year}?`, bridgeSummary],
      ["Quanti giorni di ferie ha un frontaliere in Svizzera?", "Il minimo legale è di quattro settimane all'anno, cinque fino ai 20 anni compiuti (art. 329a del Codice delle obbligazioni). Il contratto collettivo o individuale può prevederne di più."],
      ["Qual è la festa del Canton Ticino più sentita?", "Non esiste una classifica ufficiale. Il 1° agosto, Festa nazionale, è l'unico festivo comune a tutta la Svizzera; il calendario ticinese comprende anche ricorrenze religiose come l'Epifania, San Giuseppe, il Corpus Domini e l'Assunzione."],
      [`Quali sono i prossimi festivi in Ticino ${year}?`, upcoming ? `${upcoming}.` : "Vedi il calendario dei giorni festivi in Ticino."],
      ["I festivi in Ticino sono uguali a quelli della Svizzera italiana?", "Non necessariamente. L'elenco di questa pagina è quello della legge del Canton Ticino. Le valli italofone dei Grigioni si trovano in un altro cantone: per loro valgono le regole grigionesi, da verificare presso il comune in cui si lavora."],
    ],
    de: [
      [`Wie viele Feiertage gibt es im Kanton Tessin im Jahr ${year}?`, "Der Kanton Tessin hat 15 offizielle Feiertage (Gesetz vom 15. Dezember 2009, RL 843.200): Neujahr, Dreikönigstag, Josefstag, Ostermontag, 1. Mai, Auffahrt, Pfingstmontag, Fronleichnam, Peter und Paul, 1. August, Mariä Himmelfahrt, Allerheiligen, Mariä Empfängnis, Weihnachten und Stephanstag. Der Karfreitag ist kein offizieller Feiertag."],
      [`Ist der 1. August ${year} ein Feiertag im Tessin?`, `Ja. Der 1. August ist in der ganzen Schweiz Feiertag und von Bundesrechts wegen bezahlt (Bundesverfassung, Art. 110 Abs. 3). ${nationalDay}.`],
      ["Was passiert, wenn ein Feiertag in der Schweiz auf einen Samstag oder Sonntag fällt?", `Das Gesetz gibt keinen Anspruch auf einen Ersatztag: Sieht der Gesamt- oder Einzelarbeitsvertrag einen vor, gilt der Vertrag. ${weekendSummary}`],
      ["Worin unterscheidet sich der Tessiner Feiertagskalender von dem anderer Kantone?", "Jeder Kanton legt seine Feiertage selbst fest; bundesweit gilt der 1. August. Das Tessin hat 15 und damit zusammen mit Schwyz die meisten aller Kantone. Wer den Arbeitskanton wechselt, prüft den Kalender des neuen Kantons."],
      ["Gelten italienische Feiertage (25. April, 2. Juni) auch für Grenzgänger?", "Nein. Wer im Tessin arbeitet, richtet sich nach dem Kalender des Arbeitsorts. Der 25. April, der 2. Juni und italienische Patronatsfeste sind im Tessin keine Feiertage: Dafür braucht es Ferien oder eine mit dem Arbeitgeber vereinbarte Freistellung."],
      ["Wie wird ein Grenzgänger im Tessin an Feiertagen bezahlt?", "Von Gesetzes wegen bezahlt ist nur der 1. August; bei den übrigen Feiertagen gilt der Vertrag (Einzel-, Gesamt- oder Normalarbeitsvertrag). Das Arbeitsgesetz stellt den 1. August und höchstens acht weitere vom Kanton bestimmte Feiertage den Sonntagen gleich (Art. 20a): An diesen Tagen ist für vorübergehende Sonntagsarbeit ein Zuschlag von 50 % geschuldet (Art. 19). Weitere Zuschläge regelt der Gesamtarbeitsvertrag."],
      [`Was sind die besten Brückentage für Grenzgänger ${year}?`, bridgeSummary],
      ["Wie viele Ferientage hat ein Grenzgänger in der Schweiz?", "Der gesetzliche Mindestanspruch beträgt vier Wochen pro Jahr, bis zum vollendeten 20. Altersjahr fünf Wochen (Art. 329a OR). Gesamt- oder Einzelarbeitsverträge können mehr vorsehen."],
      ["Welcher ist der bedeutendste Feiertag im Kanton Tessin?", "Eine offizielle Rangliste gibt es nicht. Der 1. August, der Nationalfeiertag, gilt in der ganzen Schweiz; der Tessiner Kalender enthält zudem kirchliche Feste wie Dreikönig, Josefstag, Fronleichnam und Mariä Himmelfahrt."],
      [`Welche sind die nächsten Feiertage im Tessin ${year}?`, upcoming ? `${upcoming}.` : "Siehe den Feiertagskalender für das Tessin."],
      ["Sind die Feiertage im Tessin gleich wie in der italienischen Schweiz?", "Nicht unbedingt. Die Liste auf dieser Seite stammt aus dem Gesetz des Kantons Tessin. Die italienischsprachigen Täler Graubündens gehören zu einem anderen Kanton: Dort gelten die Bündner Regeln, die man bei der Gemeinde des Arbeitsorts prüfen sollte."],
    ],
    en: [
      [`How many public holidays are there in Canton Ticino in ${year}?`, "Canton Ticino has 15 official public holidays (law of 15 December 2009, RL 843.200): New Year, Epiphany, St Joseph's Day, Easter Monday, 1 May, Ascension, Whit Monday, Corpus Christi, Saints Peter and Paul, 1 August, Assumption, All Saints, Immaculate Conception, Christmas and St Stephen's Day. Good Friday is not an official holiday."],
      [`Is August 1st ${year} a public holiday in Ticino?`, `Yes. 1 August is a public holiday throughout Switzerland and is paid by federal law (Federal Constitution, art. 110 para. 3). ${nationalDay}.`],
      ["What happens if a public holiday falls on a Saturday or Sunday in Switzerland?", `The law gives no substitute day off: if your collective or individual contract provides one, the contract applies. ${weekendSummary}`],
      ["How does the Ticino holiday calendar differ from other cantons?", "Each canton sets its own public holidays; 1 August is the federal one. Ticino has 15 and, together with Schwyz, has more than any other canton. If you change the canton you work in, check that canton's calendar."],
      ["Do Italian public holidays (April 25th, June 2nd) apply to cross-border workers?", "No. If you work in Ticino you follow the calendar of your place of work. 25 April, 2 June and Italian patron saint days are not holidays in Ticino: to stay home you need annual leave or time off agreed with your employer."],
      ["How is a cross-border worker paid on public holidays in Ticino?", "By law only 1 August is paid; for the other holidays it depends on your contract (individual, collective or standard). The Employment Act treats 1 August and at most eight other holidays chosen by the canton like Sundays (art. 20a): on those days temporary Sunday work earns a 50% supplement (art. 19). Any other surcharge is decided by the collective agreement."],
      [`What are the best long weekends for cross-border workers in ${year}?`, bridgeSummary],
      ["How many vacation days does a cross-border worker have in Switzerland?", "The legal minimum is four weeks a year, and five weeks up to the age of 20 (art. 329a Code of Obligations). A collective or individual contract may give more."],
      ["What is the most celebrated public holiday in Canton Ticino?", "There is no official ranking. 1 August, the National Day, is the holiday shared by the whole of Switzerland; the Ticino calendar also includes religious feasts such as Epiphany, St Joseph's Day, Corpus Christi and the Assumption."],
      [`Which are the upcoming public holidays in Ticino ${year}?`, upcoming ? `${upcoming}.` : "See the Ticino public holiday calendar."],
      ["Are public holidays in Ticino the same as in Italian-speaking Switzerland?", "Not necessarily. The list on this page comes from the law of Canton Ticino. The Italian-speaking valleys of Graubünden belong to another canton: the Graubünden rules apply there, so check with the municipality where you work."],
    ],
    fr: [
      [`Combien de jours fériés y a-t-il au Tessin en ${year} ?`, "Le Tessin compte 15 jours fériés officiels (loi du 15 décembre 2009, RL 843.200) : Nouvel An, Épiphanie, Saint-Joseph, lundi de Pâques, 1er mai, Ascension, lundi de Pentecôte, Fête-Dieu, Saints Pierre et Paul, 1er août, Assomption, Toussaint, Immaculée Conception, Noël et Saint-Étienne. Le Vendredi saint n'est pas un jour férié officiel."],
      [`Le 1er août ${year} est-il férié au Tessin ?`, `Oui. Le 1er août est férié dans toute la Suisse et il est payé de par le droit fédéral (Constitution fédérale, art. 110, al. 3). ${nationalDay}.`],
      ["Que se passe-t-il si un jour férié tombe un samedi ou un dimanche en Suisse ?", `La loi ne donne pas droit à un jour de remplacement : si le contrat collectif ou individuel en prévoit un, c'est le contrat qui s'applique. ${weekendSummary}`],
      ["En quoi le calendrier des jours fériés du Tessin diffère-t-il des autres cantons ?", "Chaque canton fixe ses jours fériés ; le 1er août vaut pour toute la Suisse. Le Tessin en compte 15 et, à égalité avec Schwytz, c'est le canton qui en a le plus. Si vous changez de canton de travail, vérifiez le calendrier du nouveau canton."],
      ["Les jours fériés italiens (25 avril, 2 juin) s'appliquent-ils au frontalier ?", "Non. Au Tessin, on suit le calendrier du lieu de travail. Le 25 avril, le 2 juin et les fêtes patronales italiennes ne sont pas fériés au Tessin : pour s'absenter, il faut des vacances ou un congé convenu avec l'employeur."],
      ["Comment le frontalier est-il payé les jours fériés au Tessin ?", "De par la loi, seul le 1er août est payé ; pour les autres jours fériés, c'est le contrat qui compte (individuel, collectif ou contrat-type). La loi sur le travail assimile au dimanche le 1er août et au plus huit autres jours fériés choisis par le canton (art. 20a) : ces jours-là, le travail dominical temporaire donne droit à un supplément de 50 % (art. 19). Les autres majorations relèvent de la convention collective."],
      [`Quels sont les meilleurs ponts pour les frontaliers en ${year} ?`, bridgeSummary],
      ["Combien de jours de vacances a un frontalier en Suisse ?", "Le minimum légal est de quatre semaines par an, cinq jusqu'à 20 ans révolus (art. 329a du Code des obligations). Une convention collective ou un contrat individuel peut en prévoir davantage."],
      ["Quelle est la fête la plus célébrée au canton du Tessin ?", "Il n'existe pas de classement officiel. Le 1er août, Fête nationale, est le jour férié commun à toute la Suisse ; le calendrier tessinois comprend aussi des fêtes religieuses comme l'Épiphanie, la Saint-Joseph, la Fête-Dieu et l'Assomption."],
      [`Quels sont les prochains jours fériés au Tessin en ${year} ?`, upcoming ? `${upcoming}.` : "Voir le calendrier des jours fériés au Tessin."],
      ["Les jours fériés au Tessin sont-ils identiques à ceux de la Suisse italophone ?", "Pas forcément. La liste de cette page vient de la loi du canton du Tessin. Les vallées italophones des Grisons relèvent d'un autre canton : les règles grisonnes s'y appliquent, à vérifier auprès de la commune où l'on travaille."],
    ],
  };
  return [...questions[locale], [decemberQuestion, decemberAnswer]].map(([q, a]) => ({ q, a }));
}
