import { describe, expect, it } from 'vitest';
import { normalizeEqeChJobTitle } from '../scripts/lib/eqe-ch-title.mjs';

describe('EQE vacancy title normalization', () => {
  it('removes only the trailing card CTA and preserves the title', () => {
    expect(normalizeEqeChJobTitle('Anlagen- und Apparatebauer / Schweisser - w / m / d (Pensum 100 %) Mehr erfahren'))
      .toBe('Anlagen- und Apparatebauer / Schweisser - w / m / d (Pensum 100 %)');
    expect(normalizeEqeChJobTitle('Servicetechniker MEHR ERFAHREN'))
      .toBe('Servicetechniker');
    expect(normalizeEqeChJobTitle('Mehr erfahrene Anlagenbauer'))
      .toBe('Mehr erfahrene Anlagenbauer');
    expect(normalizeEqeChJobTitle('Anlagenbauer mit Erfahrung'))
      .toBe('Anlagenbauer mit Erfahrung');
  });
});
