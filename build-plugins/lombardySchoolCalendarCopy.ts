import type { SchoolLocale } from './schoolCalendarData';

export const LOMBARDY_SCHOOL_CALENDAR_URL =
  'https://www.regione.lombardia.it/istruzione-formazione-e-lavoro/formazione-professionale/calendario-scolastico-2026-2027';

// Regional baseline from the note of 21 April 2026 confirming DGR 3318/2012.
// Carnival follows the local start of Lent. Easter dates include Easter Sunday and Monday.
export const LOMBARDY_SCHOOL_CALENDAR_2026_27 = {
  it: {
    heading: 'Calendario scolastico Lombardia 2026/27',
    dates: 'Le scuole dell’infanzia iniziano il 7 settembre 2026 e terminano il 30 giugno 2027. Per gli altri ordini di scuola e i percorsi di istruzione e formazione professionale, le lezioni vanno dal 14 settembre 2026 all’8 giugno 2027.',
    breaks: 'A Natale le scuole sono chiuse dal 23 dicembre 2026 al 6 gennaio 2027, festività comprese. La pausa pasquale va dal 25 al 30 marzo 2027. Per Carnevale il calendario regionale prevede i due giorni prima dell’inizio della Quaresima.',
    local: 'Gli istituti possono adattare il calendario regionale. Prima di organizzare ferie o custodia dei figli, controlla il calendario della scuola, anche per Carnevale e la festa del patrono.',
    source: 'Fonte ufficiale: Regione Lombardia',
  },
  en: {
    heading: 'Lombardy school calendar 2026/27',
    dates: 'Preschools start on 7 September 2026 and finish on 30 June 2027. Other school levels and vocational education and training programmes run from 14 September 2026 to 8 June 2027.',
    breaks: 'Schools close for Christmas from 23 December 2026 to 6 January 2027, including public holidays. The Easter break runs from 25 to 30 March 2027. For Carnival, the regional calendar sets aside the two days before Lent begins.',
    local: 'Schools can adapt the regional calendar. Check your school’s calendar, including Carnival and the local patron saint’s day, before arranging leave or childcare.',
    source: 'Official source: Regione Lombardia',
  },
  de: {
    heading: 'Schulkalender der Lombardei 2026/27',
    dates: 'Die Kindergärten beginnen am 7. September 2026 und enden am 30. Juni 2027. Für die übrigen Schulstufen und die beruflichen Bildungsgänge dauert der Unterricht vom 14. September 2026 bis zum 8. Juni 2027.',
    breaks: 'Die Schulen bleiben über Weihnachten vom 23. Dezember 2026 bis zum 6. Januar 2027 geschlossen, einschliesslich der Feiertage. Die Osterferien dauern vom 25. bis zum 30. März 2027. Für die Fasnacht sieht der regionale Kalender die zwei Tage vor Beginn der Fastenzeit vor.',
    local: 'Die Schulen können den regionalen Kalender anpassen. Prüfe die Termine deiner Schule, auch für die Fasnacht und das örtliche Patronatsfest, bevor du Ferien oder Kinderbetreuung organisierst.',
    source: 'Offizielle Quelle: Regione Lombardia',
  },
  fr: {
    heading: 'Calendrier scolaire de la Lombardie 2026/27',
    dates: 'Les écoles maternelles ouvrent le 7 septembre 2026 et terminent le 30 juin 2027. Pour les autres niveaux scolaires et les filières d’enseignement et de formation professionnels, les cours se déroulent du 14 septembre 2026 au 8 juin 2027.',
    breaks: 'Les écoles ferment pour Noël du 23 décembre 2026 au 6 janvier 2027, jours fériés compris. Les vacances de Pâques vont du 25 au 30 mars 2027. Pour le carnaval, le calendrier régional prévoit les deux jours qui précèdent le début du carême.',
    local: 'Les établissements peuvent adapter le calendrier régional. Avant d’organiser tes congés ou la garde de tes enfants, vérifie le calendrier de leur école, y compris pour le carnaval et la fête patronale locale.',
    source: 'Source officielle : Regione Lombardia',
  },
} satisfies Record<SchoolLocale, Record<'heading' | 'dates' | 'breaks' | 'local' | 'source', string>>;
