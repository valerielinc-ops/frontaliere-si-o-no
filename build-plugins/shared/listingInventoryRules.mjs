// Listing-inventory predicates, shared by the SPA/SEO inventory
// (`services/jobBoardInventory.ts`) and raw-node scripts that must agree with
// the renderer on which records are listed (`scripts/lib/locale-slug-route-claims.mjs`).
// Pure and import-free; the keyword list has ONE definition, here.

// Foreign country/city keywords — jobs matching these are EXCLUDED entirely.
// These are locations outside Switzerland that should never appear on a Swiss job board.
const FOREIGN_LOCATION_KEYWORDS = [
 'london', 'paris', 'milan', 'milano', 'berlin', 'munich', 'münchen',
 'frankfurt', 'hamburg', 'vienna', 'wien', 'madrid', 'barcelona',
 'amsterdam', 'brussels', 'bruxelles', 'stockholm', 'oslo', 'copenhagen',
 'tokyo', 'beijing', 'shanghai', 'singapore', 'bangkok', 'mumbai',
 'dubai', 'new york', 'los angeles', 'toronto', 'sydney', 'melbourne',
 'rome', 'roma', 'napoli', 'torino', 'bologna', 'genova', 'palermo',
 'venezia', 'florence', 'firenze', 'kuala lumpur', 'luxembourg',
 'jersey',
 'united kingdom', 'germany', 'france', 'netherlands', 'belgium',
 'austria', 'ireland', 'denmark', 'norway', 'sweden', 'finland',
 'portugal', 'spain', 'poland', 'czech', 'romania', 'hungary',
 'croatia', 'greece', 'japan', 'china', 'india', 'thailand',
 'philippines', 'indonesia', 'malaysia', 'vietnam', 'south korea',
 'taiwan', 'hong kong', 'australia', 'new zealand', 'canada',
 'united states', 'mexico', 'brazil', 'argentina', 'chile',
 'south africa', 'nigeria', 'kenya', 'egypt', 'israel', 'qatar',
 'saudi arabia', 'bahrain', 'liechtenstein',
 'ruggell', 'barberà del vallès', 'barbera del valles',
];
// Swiss cities that contain substrings of foreign city names (e.g. Münchenstein contains München)
const SWISS_FALSE_POSITIVE_GUARD = ['münchenstein', 'münchenbuchsee', 'münchenwiler', 'romanshorn', 'romandie'];
export const isForeignLocation = (locality) => {
 const lower = locality.toLowerCase();
 if (SWISS_FALSE_POSITIVE_GUARD.some(s => lower.includes(s))) return false;
 return FOREIGN_LOCATION_KEYWORDS.some(kw => lower.includes(kw));
};


/**
 * The record-level part of `isListingInventoryJob`: a titled, company-named job
 * whose location is not abroad. Same decision, without the TypeScript guard.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isListingInventoryRecord(value) {
 if (!value || typeof value !== 'object') return false;
 return typeof value.title === 'string' && value.title.trim().length > 0
  && typeof value.company === 'string' && value.company.trim().length > 0
  && !isForeignLocation(String(value.addressLocality || value.location || ''));
}
