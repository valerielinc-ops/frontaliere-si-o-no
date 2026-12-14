import { slugify } from './slugify.mjs';

/**
 * Stable Ticino pharmacy identity used by both the duty feed and catalogue
 * reconciliation. The official duty table exposes only pharmacy name and
 * locality, so both paths must derive the same key from those exact fields.
 */
export function pharmacyIdFromNameAndCity(name, city) {
  return `ti-${slugify(`${name} ${city}`)}`;
}
