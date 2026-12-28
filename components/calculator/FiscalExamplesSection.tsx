import { useLayoutEffect, useMemo } from 'react';
import { renderFiscalExamplesTable } from '@/build-plugins/shared/fiscalExamplesTable';
import { useTranslation } from '@/services/i18n';
import { releaseHeldStaticNode } from '@/services/staticFallbackHandoff';

/**
 * Gli otto esempi lordo -> netto di /calcola-stipendio/, con lo stesso renderer
 * del `<main>` statico: senza, l'app toglierebbe dalla pagina la tabella che il
 * prerender mostra. Il markup viene solo dal motore e da testi del renderer.
 */
export default function FiscalExamplesSection() {
 const { locale } = useTranslation();
 // Keep the table DOM mounted across calculator updates and breakpoint changes.
 const tableMarkup = useMemo(() => ({ __html: renderFiscalExamplesTable(locale) }), [locale]);
 // Same commit that draws this table drops the parked static one: no frame
 // without a table and none with two.
 useLayoutEffect(() => releaseHeldStaticNode('#fiscal-examples-2026'), []);
 return (
  <div className="max-w-none" dangerouslySetInnerHTML={tableMarkup} />
 );
}
