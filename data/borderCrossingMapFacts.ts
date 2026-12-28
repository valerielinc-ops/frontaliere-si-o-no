/**
 * Field-level register for administrative facts rendered on the Ticino map.
 *
 * A field belongs here only when the linked primary source supports the exact
 * claim. Missing facts stay absent so the map renderer can omit them.
 */
export interface VerifiedBorderCrossingMapFact {
  customsOfficeListed?: {
    value: true;
    source: {
      label: string;
      url: string;
    };
  };
}

const BAZG_SOUTH_OFFICES_SOURCE = {
  label: 'BAZG — uffici presso i quali è possibile stipulare assicurazioni di confine (giugno 2022)',
  url: 'https://www.bazg.admin.ch/dam/de/sd-web/6zNBQygz12yU/Liste%20der%20DS%20mit%20Abschluss%20Grenzversicherung.pdf',
} as const;
const BAZG_GR_OFFICES_SOURCE = {
  label: 'BAZG — indirizzi e orari degli uffici doganali',
  url: 'https://www.bazg.admin.ch/dam/bazg/de/dokumente/stab/news/extern_adresse-zollstellen-alle-sprachen-def.pdf.download.pdf/extern_adresse-zollstellen-alle-sprachen-def.pdf',
} as const;

/**
 * BAZG's official list names these seven Ticino-side service offices. The
 * register deliberately stores only affirmative, source-backed listings; an
 * office absent from this list is not treated as proof that no customs office
 * exists. Road access hours and TT/TC operating schedules are separate facts.
 */
export const VERIFIED_TICINO_BORDER_MAP_FACTS: Readonly<Record<string, VerifiedBorderCrossingMapFact>> = {
  'chiasso-centro': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  'chiasso-brogeda': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  'chiasso-strada': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  gaggiolo: { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  'oria-gandria': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  'ponte-tresa': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
  'piaggio-valmara': { customsOfficeListed: { value: true, source: BAZG_SOUTH_OFFICES_SOURCE } },
};

/**
 * Official BAZG location names used as labels for cross-border pages outside
 * Ticino. A page is included only when its `borderCrossings` record carries
 * an official source as well.
 */
export const VERIFIED_NON_TICINO_BORDER_PAGE_LABELS: Readonly<Record<string, {
  label: string;
  source: { label: string; url: string };
}>> = {
  'campocologno-tirano': { label: 'Campocologno', source: BAZG_GR_OFFICES_SOURCE },
  'castasegna-villa-di-chiavenna': { label: 'Castasegna', source: BAZG_GR_OFFICES_SOURCE },
};
