import React from 'react';

/**
 * Verdetto, tabelle e fonti dei confronti in `build-plugins/comparisons`: lo stesso
 * HTML della pagina servita, che la SPA sostituisce appena parte. È HTML scritto da
 * noi, senza dati dell'utente.
 *
 * Le classi `s-…` dei blocchi stanno in seo-static.css, che manca quando si arriva
 * dalla home senza ricaricare: titoli, paragrafi e link prendono lo stile anche da qui.
 */
const ComparisonBlocks: React.FC<{ blocks: readonly string[] | null }> = ({ blocks }) =>
 blocks && (
 <div
 className="bg-surface rounded-2xl p-4 sm:p-6 border border-edge text-body leading-relaxed [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-heading [&_h2:not(:first-child)]:mt-6 [&_h2]:mb-2 [&_p]:my-2 [&_a]:text-link [&_a]:underline"
 dangerouslySetInnerHTML={{ __html: blocks.join('') }}
 />
 );

export default ComparisonBlocks;
