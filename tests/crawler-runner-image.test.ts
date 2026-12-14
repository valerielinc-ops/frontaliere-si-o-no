import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const INFRA = path.resolve(__dirname, '../infra/crawler-runner');
const read = (name: string) => fs.readFileSync(path.join(INFRA, name), 'utf8');

describe('immagine del runner: tag e base riproducibili', () => {
  it('la base e\' fissata per digest, non per tag mobile', () => {
    const from = /^FROM (\S+)/mu.exec(read('Dockerfile'))?.[1] ?? '';
    expect(from).toMatch(/^node:22-bookworm-slim@sha256:[0-9a-f]{64}$/u);
  });

  it('il tag dell\'immagine copre Dockerfile (quindi il digest della base) e ogni file copiato nell\'immagine', () => {
    const build = read('build.sh');
    const tagLine = build.split('\n').find((line) => line.startsWith('TAG="$(')) ?? '';
    expect(tagLine).toContain('"$HERE/Dockerfile"');
    expect(tagLine).toContain('"$ROOT/package-lock.json"');
    const copied = /^COPY (.+) \/opt\/crawler-runner\/$/mu.exec(read('Dockerfile'))?.[1].split(/\s+/u) ?? [];
    expect(copied.length).toBeGreaterThan(0);
    for (const file of copied) {
      expect(tagLine, file).toContain(`"$HERE/${file}"`);
      expect(build, file).toContain(`"$HERE/${file}"`);   // e finisce nel contesto di build
    }
  });
});
