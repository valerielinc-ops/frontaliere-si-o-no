import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { staticPagesPlugin } from '../../build-plugins/staticPagesPlugin';

const SITE = 'https://frontaliereticino.ch';

/**
 * Emette una sola voce del sitemap (con le sue varianti di lingua) con il vero
 * `staticPagesPlugin` in una cartella temporanea e restituisce l'HTML per percorso.
 * `extraFiles` copia nella radice temporanea i dataset che la pagina legge.
 */
export async function emitStaticPages(
  italianPath: string,
  routes: readonly string[],
  extraFiles: readonly string[] = [],
): Promise<Record<string, string>> {
  const urls = readFileSync('public/sitemap-pages.xml', 'utf8').match(/<url>[\s\S]*?<\/url>/g) ?? [];
  const entry = urls.find((block) => block.includes(`<loc>${SITE}${italianPath}</loc>`));
  if (!entry) throw new Error(`${italianPath} assente da public/sitemap-pages.xml`);
  const root = mkdtempSync(path.join(tmpdir(), 'static-page-'));
  try {
    mkdirSync(path.join(root, 'public'));
    writeFileSync(path.join(root, 'public/sitemap-pages.xml'), `<urlset>${entry}</urlset>`);
    for (const file of ['services/seo/seo-pages.ts', ...extraFiles]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      copyFileSync(file, path.join(root, file));
    }
    await (staticPagesPlugin(root).closeBundle as () => Promise<void>)();
    return Object.fromEntries(routes.map((route) => [route, readFileSync(path.join(root, 'dist', route, 'index.html'), 'utf8')]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
