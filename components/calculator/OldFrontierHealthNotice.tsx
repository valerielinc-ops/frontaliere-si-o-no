import { useTranslation } from '@/services/i18n';
import type { SimulationInputs } from '@/types';

/** L. 213/2023, art. 1, commi 201-300 (contiene i commi 237 e 238). */
const LAW_URL = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-12-30;213';
/** Dossier della Camera sulla legge di bilancio 2027, volume II, commi 386-387: importo fisso dal 2027, finora nessuna Regione l'ha attuato. */
const BUDGET_DOSSIER_URL = 'https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf';

/**
 * Il netto del «vecchio» frontaliere non contiene il contributo al Servizio
 * sanitario: va detto accanto al risultato, non solo nelle funzioni sperimentali.
 * Nessun importo qui: nessuna Regione lo ha attuato.
 */
export default function OldFrontierHealthNotice({ inputs, className = '' }: {
  inputs: Pick<SimulationInputs, 'frontierWorkerType' | 'distanceZone' | 'enableOldFrontierHealthTax'>;
  className?: string;
}) {
  const { t } = useTranslation();
  if (inputs.frontierWorkerType !== 'OLD' || inputs.distanceZone === 'OVER_20KM') return null;
  return (
    <div data-testid="old-frontier-health-notice" className={`rounded-xl border border-warning-border bg-warning-subtle p-3 text-xs ${className}`}>
      <p className="font-bold text-strong">
        {t(inputs.enableOldFrontierHealthTax ? 'calc.oldHealth.simulated' : 'calc.oldHealth.excluded')}
      </p>
      <p className="mt-1 text-body">{t('calc.oldHealth.body')}</p>
      <p className="mt-1 flex flex-wrap gap-x-3">
        <a className="underline text-body" href={LAW_URL} target="_blank" rel="noopener noreferrer">{t('calc.oldHealth.law')}</a>
        <a className="underline text-body" href={BUDGET_DOSSIER_URL} target="_blank" rel="noopener noreferrer">{t('calc.oldHealth.dossier')}</a>
      </p>
    </div>
  );
}
