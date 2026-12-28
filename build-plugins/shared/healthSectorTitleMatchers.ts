// Title-only healthcare patterns shared by browser and build-time landings.
export const HEALTH_SECTOR_TITLE_MATCHERS = {
  infermieri: /infermier|infermiere|pfleger|pflegepersonal|pflegefach|krankenpfleg|krankensch|nurse|nursing|infirmier|infirmi[eè]re/i,
  oss:
    /operat(?:ore|rice|ori|rici)(?:\/\w+)?[ -]socio[ -]?(?:sanitar|assistenz)|socio[ -]?sanitari|\boss\b|\bosa\b|healthcare[ -]assistant|nursing[ -]assistant|nurse[ -]aide|pflegeassistent|pflegehelfer|fachfrau\/-?mann[ -]gesundheit|fachperson[ -]gesundheit|aide[ -]soignant|aide[ -]a[ -]domicile|auxiliaire[ -]de[ -]vie/i,
} as const;
