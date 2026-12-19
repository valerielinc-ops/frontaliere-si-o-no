import '../../extension/apply-control.js';

/**
 * A page that asks for the street and the house number in two fields («Strasse» and «Hausnummer», «Via» and «N°», «Rue» and «Nr.»)
 * must receive the street NAME in the first and the NUMBER in the second. A field cannot see its neighbours, so the snapshot
 * carries the pair: `addressPair` is 'street' on the street field whose number has a field of its own, and 'houseNumber' on that
 * number field. The planner (plan.mjs) reads the mark; a street field without a number sibling keeps the whole «Via Esempio 1».
 *
 * Node side only (the extractor that runs in the page and in the extension is untouched): the pairing reads the snapshot's fields
 * in document order, in the same frame and the same form.
 */
const { residenceFieldRole } = globalThis.AssistedApplyControls;

// The bare caption of a number that sits beside a street field. Alone it is no address role (a «Nr.» can be anything), so only
// a street sibling gives it one.
const BARE_NUMBER_CAPTION_RE = /^(?:n|nr|no|n[°º]|num|nummer|number|numero|numéro)\.?$/iu;
// The nearest street in front of or behind the number: «Strasse, Hausnummer, PLZ, Ort», never a street ten fields away.
const MAX_FIELD_DISTANCE = 3;

const caption = (field) => String(field?.label || '').normalize('NFC').replace(/[＊*]/gu, '').replace(/\s+/gu, ' ').replace(/[:;?]\s*$/u, '').trim();

/** The role of a field's own caption: 'street', 'houseNumber', or '' (including a combined «Strasse/Nr.», which is one field). */
export function streetPairRole(field) {
  const text = caption(field);
  if (!text) return '';
  const role = residenceFieldRole(text);
  if (role === 'street') return 'street';
  if (role === 'houseNumber' || BARE_NUMBER_CAPTION_RE.test(text)) return 'houseNumber';
  return '';
}

export function markStreetHouseNumberPairs(fields) {
  if (!Array.isArray(fields)) return fields;
  const roles = fields.map((field) => (field && !field.options?.length && ['text', 'tel', 'number', ''].includes(String(field.kind || '')) ? streetPairRole(field) : ''));
  const streetsTaken = new Set();
  roles.forEach((role, index) => {
    if (role !== 'houseNumber') return;
    const near = (other) => other >= 0 && other < fields.length && other !== index && roles[other] === 'street' && !streetsTaken.has(other)
      && fields[other].frame === fields[index].frame && fields[other].form === fields[index].form
      && String(fields[other].section || '') === String(fields[index].section || '');
    let found = -1;
    for (let distance = 1; distance <= MAX_FIELD_DISTANCE && found < 0; distance += 1) {
      // The street comes first on every form met so far; a number printed before its street is read too.
      if (near(index - distance)) found = index - distance;
      else if (near(index + distance)) found = index + distance;
    }
    if (found < 0) return;
    streetsTaken.add(found);
    fields[found].addressPair = 'street';
    fields[index].addressPair = 'houseNumber';
  });
  return fields;
}
