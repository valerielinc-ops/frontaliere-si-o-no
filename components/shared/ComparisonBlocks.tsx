import React from 'react';
import { useStaticPageFrame } from '@/components/shared/StaticPageFrame';
import type { StaticPageFrame } from '@/services/staticPageFrame';

/** Il testo della pagina servita, che resta a schermo sotto lo strumento, ha già la tabella? */
const servedWith = (frame: StaticPageFrame | null, tableId: string): boolean =>
 [frame?.heading, frame?.bodyAfterView].some((part) => part?.nodes.some((node) => node.nodeType === 1
 && ((node as Element).id === tableId || (node as Element).querySelector(`#${tableId}`) !== null)));

/**
 * Verdetto, tabelle e fonti dei confronti in `build-plugins/comparisons`, con lo stesso
 * HTML della pagina servita. Chi arriva direttamente sulla pagina li ha già nel testo
 * servito, che `StaticPageBody` conserva: qui si disegnano solo quando mancano, cioè
 * dopo una navigazione interna. È HTML scritto da noi, senza dati dell'utente.
 *
 * Le classi `s-…` dei blocchi stanno in seo-static.css, che manca quando si arriva
 * dalla home senza ricaricare: titoli, paragrafi e link prendono lo stile anche da qui.
 */
const ComparisonBlocks: React.FC<{ tableId: string; blocks: readonly string[] | null }> = ({ tableId, blocks }) => {
 const frame = useStaticPageFrame();
 if (!blocks || servedWith(frame, tableId)) return null;
 return (
 <div
 className="bg-surface rounded-2xl p-4 sm:p-6 border border-edge text-body leading-relaxed [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-heading [&_h2:not(:first-child)]:mt-6 [&_h2]:mb-2 [&_p]:my-2 [&_a]:text-link [&_a]:underline"
 dangerouslySetInnerHTML={{ __html: blocks.join('') }}
 />
 );
};

export default ComparisonBlocks;
