import { describe, expect, it } from 'vitest';
import { compareHospitalSites } from '../scripts/compare-swiss-hospital-sites.mjs';

const header = 'UID;ENTID;Spital_ID;Name_Spital;BUR_Stao;Name_Stao;Ort_Stao;Kanton_Stao';
const first = 'CHE1;01;02;Ospedale;0003;Sede A;Lugano;TI';
const second = 'CHE1;01;02;Ospedale;0004;Sede B;Locarno;TI';
const inventory = { hospitals: [
  { name: 'Ospedale', canton: 'TI', category: 'A' },
  { name: 'Ospedale', canton: 'TI', category: 'B' },
  { name: 'Sede A', canton: 'TI', category: 'A' },
  { name: 'Altro', canton: 'TI', category: 'A' },
] };

describe('confronto sedi ospedaliere', () => {
  it('mantiene le categorie e separa i candidati dalle sedi promosse', () => {
    const result = compareHospitalSites([header, first, first, second].join('\n'), inventory);
    expect(result).toMatchObject({ sites: 2, hospitals: 1, total: 4, promoted: 0,
      counts: { none: 1, candidate: 1, ambiguous: 2 } });
    expect(result.results[2].candidates[0]).toMatchObject({ bur: '0003', hospitalId: '02', uid: 'CHE1', locality: 'Lugano' });
    expect(result.results[2].candidates[0]).not.toHaveProperty('postcode');
  });
  it('rifiuta BUR duplicati con dati discordanti', () => {
    expect(() => compareHospitalSites([header, first, first.replace('Lugano', 'Bellinzona')].join('\n'), inventory)).toThrow('BUR');
  });
});
