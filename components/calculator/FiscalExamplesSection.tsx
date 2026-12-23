import { renderFiscalExamplesTable } from '@/build-plugins/shared/fiscalExamplesTable';
import { useTranslation } from '@/services/i18n';

/**
 * Gli otto esempi lordo -> netto di /calcola-stipendio/, con lo stesso renderer
 * del `<main>` statico: senza, l'app toglierebbe dalla pagina la tabella che il
 * prerender mostra. Il markup viene solo dal motore e da testi del renderer.
 */
export default function FiscalExamplesSection() {
 const { locale } = useTranslation();
 return (
  <div className="max-w-none" dangerouslySetInnerHTML={{ __html: renderFiscalExamplesTable(locale) }} />
 );
}
