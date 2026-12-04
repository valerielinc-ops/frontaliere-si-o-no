import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const app = readFileSync(resolve(root, 'App.tsx'), 'utf8');

describe('App rail grid geometry is constant after first paint (CLS #20409/#20411)', () => {
  it('never assigns gridTemplateColumns inline (effect or JSX style)', () => {
    expect(app).not.toMatch(/gridTemplateColumns/);
    expect(app).not.toMatch(/style\.setProperty\(\s*['"]grid-template-columns/);
  });

  it('does not keep a railsCollapsed state fed by ad verdicts', () => {
    expect(app).not.toMatch(/railsCollapsed|setRailsCollapsed/);
  });

  describe('app-shell-col viewport floor follows who owns the body', () => {
    const template = app.match(/className=\{(`app-shell-col[^`]*`)\}/)?.[1];
    const classesFor = (staticOverlay: boolean, staticSnapshotOwnsBody: boolean): string[] => {
      expect(template).toBeDefined();
      const render = new Function('staticOverlay', 'staticSnapshotOwnsBody', `return ${template};`);
      return String(render(staticOverlay, staticSnapshotOwnsBody)).split(/\s+/);
    };

    // The static <main> is a sibling AFTER #root: a floor on the shell would
    // push it below the first screen.
    it.each([
      ['a static overlay page', true, false],
      ['a static snapshot still owning the body', false, true],
      ['both flags', true, true],
    ])('has no min-h-screen on %s', (_label, staticOverlay, staticSnapshotOwnsBody) => {
      const classes = classesFor(staticOverlay, staticSnapshotOwnsBody);
      expect(classes).toContain('app-shell-col');
      expect(classes).not.toContain('min-h-screen');
    });

    it('has min-h-screen when the SPA owns the body', () => {
      expect(classesFor(false, false)).toContain('min-h-screen');
    });
  });

  it('SPA rail grid columns come from a class, not JS', () => {
    expect(app).toContain('xlw:grid-cols-[160px_minmax(0,1fr)_160px]');
  });
});
