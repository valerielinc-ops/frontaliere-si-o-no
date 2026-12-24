import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  GUIDE_PATHS,
  checkGuides,
  classifyGuide,
  formatReport,
  stableBody,
} from '../scripts/check-guide-freshness.mjs';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-24T12:00:00Z');
const page = (hoursOld: number, hash: string, status = 200) => ({
  status,
  lastModified: NOW - hoursOld * HOUR,
  hash,
});

describe('controllo delle guide in copia vecchia', () => {
  it('segnala una copia precedente quando l’origine è aggiornata da oltre un’ora', () => {
    expect(classifyGuide({ served: page(8, 'a'), origin: page(2, 'b'), nowMs: NOW })).toEqual({
      verdict: 'stale',
      behindHours: 6,
    });
  });

  it('tollera l’ora di propagazione, il contenuto identico e la copia allineata', () => {
    expect(classifyGuide({ served: page(8, 'a'), origin: page(0.5, 'b'), nowMs: NOW }).verdict).toBe('fresh');
    expect(classifyGuide({ served: page(8, 'a'), origin: page(2, 'a'), nowMs: NOW }).verdict).toBe('fresh');
    expect(classifyGuide({ served: page(2, 'a'), origin: page(2, 'b'), nowMs: NOW }).verdict).toBe('fresh');
  });

  it('non scambia per copia vecchia la stessa pubblicazione con secondi di scarto', () => {
    const served = page(2 + 30 / 3600, 'a');
    expect(classifyGuide({ served, origin: page(2, 'b'), nowMs: NOW }).verdict).toBe('fresh');
  });

  it('ignora lo script che Cloudflare inietta con un identificativo diverso a ogni risposta', () => {
    const body = (ray: string) =>
      `<p>guida</p><script>(function(){d.innerHTML="window.__CF$cv$params={r:'${ray}'}"})();</script></body>`;
    expect(stableBody(body('a6ec8f00de4abb8e'))).toBe(stableBody(body('a6ec8f05cc7a6130')));
    expect(stableBody('<script>x()</script><p>guida</p>')).toBe('<script>x()</script><p>guida</p>');
  });

  it('non dichiara fresca una pagina che non ha potuto misurare', () => {
    expect(classifyGuide({ served: page(2, 'a', 503), origin: page(2, 'a'), nowMs: NOW }).verdict).toBe('unmeasured');
    expect(classifyGuide({ served: page(NaN, 'a'), origin: page(2, 'a'), nowMs: NOW }).verdict).toBe('unmeasured');
  });

  it('confronta l’indirizzo pulito con quello con parametro e riporta il ritardo', async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      const origin = url.includes('?v=');
      return new Response(origin ? 'nuova' : 'vecchia', {
        headers: {
          'last-modified': new Date(NOW - (origin ? 3 : 27) * HOUR).toUTCString(),
          'cf-cache-status': origin ? 'DYNAMIC' : 'UPDATING',
          'cf-ray': 'abc-MXP',
        },
      });
    };
    const results = await checkGuides({ paths: ['/guida/'], fetchImpl, now: () => NOW, pauseMs: 0 });
    expect(urls).toEqual([
      'https://frontaliereticino.ch/guida/',
      `https://frontaliereticino.ch/guida/?v=${NOW}`,
    ]);
    expect(formatReport(results)).toContain('| /guida/ | 24.0 |');
    expect(formatReport(results)).toContain('| UPDATING | - | MXP |');
  });

  it('copre 20 guide distinte, senza query', () => {
    expect(new Set(GUIDE_PATHS).size).toBe(20);
    expect(GUIDE_PATHS.filter((p) => p.includes('?'))).toEqual([]);
  });

  it('il workflow gira ogni giorno e usa un titolo di issue fisso', () => {
    const workflow = readFileSync('.github/workflows/guide-freshness-monitor.yml', 'utf8');
    expect(workflow).toMatch(/cron: '\d+ \d+ \* \* \*'/);
    expect(workflow).toContain('--title "Guide servite in copia vecchia da oltre un\'ora"');
    expect(workflow).toContain('--exact-title');
  });
});
