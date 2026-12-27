/** Which cantons share a border. Shared by the job board search and the sector pages. */

// URL groups BASILEA and APPENZELLO combine the borders of their members.
export const CANTON_NEIGHBORS: Readonly<Record<string, readonly string[]>> = {
  AG: ['BASILEA', 'BE', 'LU', 'SO', 'ZG', 'ZH'],
  APPENZELLO: ['SG'],
  BASILEA: ['AG', 'JU', 'SO'],
  BE: ['AG', 'FR', 'JU', 'LU', 'NE', 'NW', 'OW', 'SO', 'UR', 'VD', 'VS'],
  FR: ['BE', 'NE', 'VD'],
  GE: ['VD'],
  GL: ['GR', 'SG', 'SZ', 'UR'],
  GR: ['GL', 'SG', 'TI', 'UR'],
  JU: ['BASILEA', 'BE', 'NE', 'SO'],
  LU: ['AG', 'BE', 'NW', 'OW', 'SZ', 'ZG'],
  NE: ['BE', 'FR', 'JU', 'VD'],
  NW: ['BE', 'LU', 'OW', 'SZ', 'UR'],
  OW: ['BE', 'LU', 'NW', 'UR'],
  SG: ['APPENZELLO', 'GL', 'GR', 'SZ', 'TG', 'ZH'],
  SH: ['TG', 'ZH'],
  SO: ['AG', 'BASILEA', 'BE', 'JU'],
  SZ: ['GL', 'LU', 'NW', 'SG', 'UR', 'ZG', 'ZH'],
  TG: ['SG', 'SH', 'ZH'],
  TI: ['GR', 'UR', 'VS'],
  UR: ['BE', 'GL', 'GR', 'NW', 'OW', 'SZ', 'TI', 'VS'],
  VD: ['BE', 'FR', 'GE', 'NE', 'VS'],
  VS: ['BE', 'TI', 'UR', 'VD'],
  ZG: ['AG', 'LU', 'SZ', 'ZH'],
  ZH: ['AG', 'SG', 'SH', 'SZ', 'TG', 'ZG'],
};

const GROUP_OF: Readonly<Record<string, string>> = { BS: 'BASILEA', BL: 'BASILEA', AI: 'APPENZELLO', AR: 'APPENZELLO' };

/** Takes 2-letter canton codes or the BASILEA / APPENZELLO group codes. */
export function areNeighbouringCantons(origin: string, other: string): boolean {
  const from = String(origin || '').toUpperCase();
  const to = String(other || '').toUpperCase();
  return (CANTON_NEIGHBORS[GROUP_OF[from] ?? from] ?? []).includes(GROUP_OF[to] ?? to);
}
