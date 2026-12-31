type Locale = 'it' | 'de' | 'fr' | 'en';

interface FestivalCopy {
  slug: string;
  title: string;
  description: string;
  paragraphs: [string, string];
}

export interface TicinoFestivalLanding {
  source: string;
  confirmedDates?: Record<Locale, string>;
  copy: Record<Locale, FestivalCopy>;
}

export const TICINO_FESTIVAL_LANDINGS: readonly TicinoFestivalLanding[] = [
  {
    source: 'https://mendrisio.ch/home/vivere-e-visitare/eventi/iniziative-cittadine/fiera-di-san-martino.html',
    copy: {
      it: {
        slug: 'fiera-san-martino',
        title: 'Fiera di San Martino a Mendrisio',
        description: 'La fiera autunnale nei prati di San Martino, tra bancarelle, prodotti del Mendrisiotto e artigianato.',
        paragraphs: [
          'La Fiera di San Martino si tiene nei prati intorno all’antica chiesa romanica, ai margini del borgo di Mendrisio. La città fa risalire al 1684 il permesso per la prima fiera. Il mercato di oggi riunisce specialità della regione, come formaggi e salumi, e prodotti di artigianato.',
          'Per organizzare la visita, consulta il programma della Città di Mendrisio prima di partire. Verifica gli orari delle bancarelle e le indicazioni per arrivare ai prati, soprattutto se vuoi abbinare la fiera a una passeggiata nel borgo.',
        ],
      },
      de: {
        slug: 'san-martino-markt',
        title: 'San-Martino-Markt in Mendrisio',
        description: 'Herbstmarkt auf den Wiesen von San Martino mit Spezialitäten und Handwerk aus dem Mendrisiotto.',
        paragraphs: [
          'Der San-Martino-Markt findet auf den Wiesen rund um die alte romanische Kirche am Rand des Ortskerns von Mendrisio statt. Die Stadt datiert die erste Marktbewilligung auf das Jahr 1684. Heute bieten die Stände Spezialitäten aus der Region wie Käse und Wurstwaren sowie Handwerksprodukte an.',
          'Das Programm der Stadt Mendrisio hilft bei der Planung. Prüfe vor der Abfahrt die Öffnungszeiten der Stände und die Anreise zu den Festwiesen, besonders wenn du den Markt mit einem Spaziergang durch den Ortskern verbinden möchtest.',
        ],
      },
      fr: {
        slug: 'foire-saint-martin',
        title: 'Foire de la Saint-Martin à Mendrisio',
        description: 'Un marché d’automne dans les prés de San Martino, avec artisanat et produits du Mendrisiotto.',
        paragraphs: [
          'La Foire de la Saint-Martin se tient dans les prés autour de l’ancienne église romane, en bordure du bourg de Mendrisio. La ville fait remonter la première autorisation de la foire à 1684. Les étals proposent aujourd’hui des spécialités régionales, comme le fromage et la charcuterie, ainsi que des produits artisanaux.',
          'Avant de partir, consulte le programme de la Ville de Mendrisio. Vérifie les heures d’ouverture des stands et les indications pour rejoindre les prés, surtout si tu veux profiter de la foire pour découvrir aussi le centre historique.',
        ],
      },
      en: {
        slug: 'san-martino-fair',
        title: 'San Martino Fair in Mendrisio',
        description: 'An autumn fair on the San Martino meadows with food and crafts from the Mendrisiotto region.',
        paragraphs: [
          'The San Martino Fair takes place in the meadows around the old Romanesque church on the edge of historic Mendrisio. The city traces the first fair permit back to 1684. Today the stalls sell regional specialties including cheese and cured meats alongside locally made crafts.',
          'Check the City of Mendrisio’s programme before you leave. Look up the stall opening hours and how to get to the meadows, especially if you want to combine the fair with a walk through the old town.',
        ],
      },
    },
  },
  {
    source: 'https://www.sagradelluva.ch/',
    copy: {
      it: {
        slug: 'sagra-dell-uva',
        title: 'Sagra dell’Uva a Mendrisio',
        description: 'La festa della vendemmia nel borgo di Mendrisio, con mercato, cucina locale e musica.',
        paragraphs: [
          'La Sagra dell’Uva porta nel borgo di Mendrisio una festa dedicata alla vendemmia. Nel programma delle scorse edizioni il mercato si alternava a momenti musicali e proposte gastronomiche. Le attività si distribuivano tra gli spazi del centro, dal Piazzale del Municipio al Piazzale alla Valle.',
          'Controlla il programma dell’organizzatore per scegliere il momento della visita. Il mercato diurno e l’intrattenimento serale possono seguire orari diversi. Prima di partire, verifica anche se la fascia che ti interessa richiede un biglietto.',
        ],
      },
      de: {
        slug: 'traubenfest-mendrisio',
        title: 'Traubenfest in Mendrisio',
        description: 'Das Fest zur Weinlese im Ortskern von Mendrisio mit Markt, regionaler Küche und Musik.',
        paragraphs: [
          'Bei der Sagra dell’Uva feiert der historische Ortskern von Mendrisio die Weinlese. In früheren Ausgaben ergänzten Musik und kulinarische Angebote den Markt. Die Veranstaltungen verteilten sich über mehrere Plätze im Zentrum, vom Piazzale del Municipio bis zum Piazzale alla Valle.',
          'Im Programm des Veranstalters findest du den passenden Zeitpunkt für deinen Besuch. Der Markt tagsüber und die Veranstaltungen am Abend können unterschiedliche Öffnungszeiten haben. Prüfe vor der Abfahrt auch, ob du für die gewünschte Uhrzeit eine Eintrittskarte benötigst.',
        ],
      },
      fr: {
        slug: 'fete-du-raisin',
        title: 'Fête du raisin à Mendrisio',
        description: 'La fête des vendanges dans le bourg de Mendrisio, avec marché, cuisine locale et musique.',
        paragraphs: [
          'La Sagra dell’Uva célèbre les vendanges dans le centre historique de Mendrisio. Lors des éditions précédentes, le programme associait un marché, des rendez-vous musicaux et des spécialités à déguster. Les animations occupaient plusieurs espaces du bourg, du Piazzale del Municipio au Piazzale alla Valle.',
          'Consulte le programme de l’organisateur pour choisir le moment de ta visite. Le marché de jour et les animations du soir peuvent avoir des horaires différents. Vérifie aussi si un billet est nécessaire pour le créneau qui t’intéresse.',
        ],
      },
      en: {
        slug: 'mendrisio-grape-festival',
        title: 'Mendrisio Grape Festival',
        description: 'A grape harvest festival in the old town of Mendrisio with a market, local food and music.',
        paragraphs: [
          'The Sagra dell’Uva is a harvest festival in the historic centre of Mendrisio. Previous editions combined a street market with live music and local food. Activities took place around the old town, including the Piazzale del Municipio and the Piazzale alla Valle.',
          'Consult the organiser’s programme to decide when to visit. The daytime market and evening entertainment may run to different schedules. Before setting out, check whether you need a ticket for the part of the festival you plan to attend.',
        ],
      },
    },
  },
  {
    source: 'https://www.ticino.ch/it/evento/castagnate-al-lago-maggiore/a7fab0b5-0986-4d20-a6a5-f0b7b86acd50',
    confirmedDates: {
      it: 'Ascona: Sagra d’autunno il 9 ottobre 2027 e Festa delle castagne il 16 ottobre 2027. Le date delle altre castagnate ticinesi non sono ancora note.',
      de: 'Ascona: Herbstfest am 9. Oktober 2027 und Kastanienfest am 16. Oktober 2027. Die Termine der anderen Kastanienfeste im Tessin stehen noch aus.',
      fr: 'Ascona : Sagra d’autunno le 9 octobre 2027 et fête de la châtaigne le 16 octobre 2027. Les dates des autres fêtes de la châtaigne au Tessin restent à annoncer.',
      en: 'Ascona: Sagra d’autunno on 9 October 2027 and Chestnut Festival on 16 October 2027. Dates for the other chestnut festivals in Ticino are still to be announced.',
    },
    copy: {
      it: {
        slug: 'castagnate',
        title: 'Castagnate in Ticino',
        description: 'Dove trovare le feste autunnali della castagna, a partire dal lungolago di Ascona.',
        paragraphs: [
          'Le castagnate ticinesi celebrano la raccolta autunnale con caldarroste preparate sul posto. A Borgo di Ascona i maronatt arrostiscono le castagne sul fuoco e il mercato tematico offre anche prodotti locali e artigianato. La festa è un’occasione per esplorare il lungolago e le vie del borgo.',
          'Ogni castagnata ha il proprio programma. Prima di partire, controlla l’orario indicato per la località che vuoi visitare. Se prevedi di girare più borghi nello stesso giorno, verifica gli orari dei collegamenti e lascia tempo per il mercato.',
        ],
      },
      de: {
        slug: 'kastanienfeste',
        title: 'Kastanienfeste im Tessin',
        description: 'Wo du im Herbst Kastanienfeste findest, angefangen an der Seepromenade von Ascona.',
        paragraphs: [
          'Bei den Kastanienfesten im Tessin gehört die Herbsternte auf den Rost. In der Altstadt von Ascona rösten die Maronatt die Kastanien über dem Feuer. Am Themenmarkt findest du zudem regionale Erzeugnisse und Handwerk. Der Besuch lässt sich mit einem Spaziergang am See und durch die Gassen verbinden.',
          'Jedes Fest hat ein eigenes Programm. Prüfe vor der Abfahrt die Öffnungszeiten am Zielort. Wenn du mehrere Orte am selben Tag besuchen willst, schau dir die Verbindungen an und plane genügend Zeit für den Markt ein.',
        ],
      },
      fr: {
        slug: 'fetes-de-la-chataigne',
        title: 'Fêtes de la châtaigne au Tessin',
        description: 'Les rendez-vous d’automne autour de la châtaigne, à commencer par les quais d’Ascona.',
        paragraphs: [
          'Au Tessin, les fêtes de la châtaigne célèbrent la récolte d’automne en préparant des marrons sur place. Dans le bourg d’Ascona, les maronatt les font griller au feu et le marché réunit aussi des produits régionaux et des objets artisanaux. Profites-en pour découvrir les quais et les ruelles du vieux bourg.',
          'Chaque fête a son propre programme. Vérifie les horaires du lieu choisi avant de partir. Si tu souhaites visiter plusieurs villages dans la journée, regarde les correspondances et prévois du temps pour parcourir le marché.',
        ],
      },
      en: {
        slug: 'chestnut-festivals',
        title: 'Chestnut festivals in Ticino',
        description: 'Discover autumn chestnut festivals, starting with the lakefront in Ascona.',
        paragraphs: [
          'Chestnut festivals in Ticino celebrate the autumn harvest with chestnuts roasted on site. In Ascona’s old town the maronatt roast chestnuts over a fire, while the market also sells regional food and handicrafts. The festival is a chance to walk along the lake and explore the old town’s lanes.',
          'Each village sets its own programme. Check the opening hours for the place you want to visit before setting out. If you plan to visit several villages in one day, check your transport connections and leave time to explore the market.',
        ],
      },
    },
  },
  {
    source: 'https://www.ticino.ch/it/blog/mercatini-di-natale-in-ticino',
    copy: {
      it: {
        slug: 'mercatini-natale',
        title: 'Mercatini di Natale in Ticino',
        description: 'Una guida ai mercatini di Natale tra Lugano, Bellinzona, Locarno e i borghi ticinesi.',
        paragraphs: [
          'I mercatini ticinesi prendono forme diverse. A Lugano, Natale in Piazza interessa più vie del centro, mentre a Bellinzona i commercianti allestiscono bancarelle lungo il percorso tra la stazione e il centro storico. A Locarno, Piazza Grande è uno dei punti di riferimento per gli appuntamenti invernali.',
          'Per un giro in treno, valuta di abbinare Bellinzona e Locarno e controlla gli orari di entrambe le manifestazioni. Nei borghi i mercatini possono concentrarsi in un solo giorno, mentre in città alcune attività proseguono oltre Natale. L’agenda ufficiale del turismo riunisce gli appuntamenti delle diverse regioni.',
        ],
      },
      de: {
        slug: 'weihnachtsmaerkte',
        title: 'Weihnachtsmärkte im Tessin',
        description: 'Ein Überblick über die Weihnachtsmärkte in Lugano, Bellinzona, Locarno und den Tessiner Dörfern.',
        paragraphs: [
          'Die Weihnachtsmärkte im Tessin sind unterschiedlich aufgebaut. In Lugano verteilt sich Natale in Piazza auf mehrere Strassen im Zentrum. In Bellinzona stehen die Marktstände zwischen dem Bahnhof und der Altstadt. In Locarno ist die Piazza Grande einer der zentralen Orte für das Winterprogramm.',
          'Für einen Ausflug mit dem Zug lassen sich Bellinzona und Locarno kombinieren. Prüfe vorher die Öffnungszeiten an beiden Orten. In den Dörfern finden manche Märkte an einem einzigen Tag statt, während in den Städten einige Veranstaltungen über Weihnachten hinaus laufen. Der offizielle Tourismuskalender bietet einen Überblick nach Regionen.',
        ],
      },
      fr: {
        slug: 'marches-de-noel',
        title: 'Marchés de Noël au Tessin',
        description: 'Un guide des marchés de Noël à Lugano, Bellinzone, Locarno et dans les villages tessinois.',
        paragraphs: [
          'Les marchés de Noël tessinois prennent des formes variées. À Lugano, Natale in Piazza investit plusieurs rues du centre. À Bellinzone, les étals jalonnent le trajet entre la gare et la vieille ville. À Locarno, la Piazza Grande est un point de repère du programme hivernal.',
          'Pour une sortie en train, tu peux combiner Bellinzone et Locarno après avoir vérifié les horaires des deux manifestations. Dans les villages, certains marchés se tiennent sur une seule journée. En ville, des animations se poursuivent parfois après Noël. L’agenda touristique officiel regroupe les rendez-vous par région.',
        ],
      },
      en: {
        slug: 'christmas-markets',
        title: 'Christmas markets in Ticino',
        description: 'A guide to Christmas markets in Lugano, Bellinzona, Locarno and the villages of Ticino.',
        paragraphs: [
          'Ticino’s Christmas markets vary from place to place. Lugano’s Natale in Piazza spreads across several streets in the centre. In Bellinzona, traders set up stalls along the route from the station to the old town. In Locarno, Piazza Grande is one of the main venues for the winter programme.',
          'Consider pairing Bellinzona and Locarno for a day out by train, after checking the hours of both events. Village markets may only last a day, while some city events continue after Christmas. The official tourism calendar lists what is on in each region.',
        ],
      },
    },
  },
  {
    source: 'https://www.locarno.ch/en/palexpo-events/2027-08-04-80-locarno-film-festival-',
    confirmedDates: {
      it: '80ª edizione: dal 4 al 14 agosto 2027.',
      de: '80. Ausgabe: 4. bis 14. August 2027.',
      fr: '80e édition : du 4 au 14 août 2027.',
      en: '80th edition: 4 to 14 August 2027.',
    },
    copy: {
      it: {
        slug: 'locarno-film-festival',
        title: 'Locarno Film Festival',
        description: 'Le date del festival del cinema di Locarno e le informazioni per scegliere le proiezioni.',
        paragraphs: [
          'Il Locarno Film Festival porta il cinema all’aperto in Piazza Grande e propone proiezioni in diverse sale. Il Concorso Internazionale è una delle sezioni del festival. Cineasti del Presente dà spazio ai nuovi autori, mentre Pardi di Domani è dedicata ai cortometraggi.',
          'Quando esce il programma, controlla sede, orario e modalità di accesso per ciascun film. Se scegli una proiezione serale in Piazza Grande, verifica prima della partenza anche l’ultimo collegamento disponibile per il rientro, soprattutto se arrivi in treno da fuori Locarno.',
        ],
      },
      de: {
        slug: 'locarno-film-festival',
        title: 'Locarno Film Festival',
        description: 'Die Termine des Filmfestivals in Locarno und Informationen zur Auswahl der Vorführungen.',
        paragraphs: [
          'Beim Locarno Film Festival laufen Filme unter freiem Himmel auf der Piazza Grande sowie in verschiedenen Kinos. Der internationale Wettbewerb ist eine der Festivalreihen. Cineasti del Presente bietet neuen Filmschaffenden eine Bühne, Pardi di Domani widmet sich dem Kurzfilm.',
          'Suche nach Veröffentlichung des Programms für jeden Film den Spielort, die Anfangszeit und die Zutrittsbedingungen heraus. Wenn du abends auf die Piazza Grande gehst, prüfe rechtzeitig die letzte Verbindung für die Rückfahrt, insbesondere wenn du von ausserhalb mit dem Zug anreist.',
        ],
      },
      fr: {
        slug: 'locarno-film-festival',
        title: 'Locarno Film Festival',
        description: 'Les dates du festival de cinéma de Locarno et les informations pour choisir tes séances.',
        paragraphs: [
          'Le Locarno Film Festival propose des séances en plein air sur la Piazza Grande et des projections dans plusieurs salles. Le Concorso Internazionale est l’une de ses sections. Cineasti del Presente met en avant de nouveaux cinéastes et Pardi di Domani est consacrée aux courts métrages.',
          'À la publication du programme, vérifie le lieu, l’heure et les modalités d’accès pour chaque film. Si tu choisis une séance en soirée sur la Piazza Grande, repère à l’avance la dernière correspondance pour le retour, surtout si tu viens en train.',
        ],
      },
      en: {
        slug: 'locarno-film-festival',
        title: 'Locarno Film Festival',
        description: 'Dates for Locarno’s film festival and practical information for choosing screenings.',
        paragraphs: [
          'The Locarno Film Festival screens films in the open air on Piazza Grande and at several indoor venues. The international competition is one section of the programme. Cineasti del Presente showcases emerging filmmakers, while Pardi di Domani is dedicated to short films.',
          'Once the programme is out, confirm the venue, start time and admission arrangements for each film. If you choose an evening show on Piazza Grande, check the last connection home before setting out, particularly if you are coming by train from outside Locarno.',
        ],
      },
    },
  },
];
