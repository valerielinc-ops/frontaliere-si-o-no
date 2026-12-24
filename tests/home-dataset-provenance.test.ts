import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Node = Record<string, unknown>;

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const datasets: Node[] = [];
const collect = (value: unknown): void => {
  if (Array.isArray(value)) value.forEach(collect);
  else if (value && typeof value === 'object') {
    if ((value as Node)['@type'] === 'Dataset') datasets.push(value as Node);
    Object.values(value).forEach(collect);
  }
};
for (const [, json] of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
  collect(JSON.parse(json));
}

describe('Dataset della home: licenza e autore', () => {
  it('ogni Dataset dichiara licenza e autore con nome e indirizzo', () => {
    expect(datasets.length).toBeGreaterThanOrEqual(3);
    for (const dataset of datasets) {
      expect(String(dataset.license), String(dataset.name)).toMatch(/^https:\/\//);
      const creator = dataset.creator as Node;
      expect(creator?.name, String(dataset.name)).toBeTruthy();
      expect(String(creator?.url), String(dataset.name)).toMatch(/^https:\/\//);
    }
  });

  it('i dati di terzi rimandano alle condizioni della fonte, non a una licenza nostra', () => {
    for (const dataset of datasets) {
      const creator = dataset.creator as { url: string };
      const host = new URL(creator.url).hostname;
      if (host === 'frontaliereticino.ch') continue;
      expect(String(dataset.license)).not.toContain('creativecommons.org');
      expect(new URL(String(dataset.license)).hostname.split('.').slice(-2)).toEqual(host.split('.').slice(-2));
    }
  });
});
