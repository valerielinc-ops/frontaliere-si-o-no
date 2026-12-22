/**
 * trafficRoutingPace.js — quanti valichi misurare con TomTom in un giro.
 *
 * Il calendario ha circa 212 giri al mese e ogni valico misurato costa due
 * richieste di routing (tratta di confine e avvicinamento). Misurarli tutti a
 * ogni giro esaurisce il tetto mensile in pochi giorni e lascia il resto del
 * mese senza minuti. Il residuo va quindi diviso per gli slot che mancano, e
 * speso prima sui valichi più usati dai frontalieri.
 */
import { isTrafficCollectionSlot } from './trafficCollectionCalendar.js';

const HOUR_MS = 60 * 60 * 1000;
export const ROUTING_REQUESTS_PER_CROSSING = 2;

/** Valichi serviti per primi; poi il resto del Ticino, poi gli altri cantoni. */
const PRIORITY_CROSSING_NAMES = Object.freeze([
  'Chiasso Centro (Ponte Chiasso)',
  'Chiasso-Brogeda',
  'Gaggiolo (Cantello-Stabio)',
  'Ponte Tresa',
  'Chiasso-Strada',
  'Luino-Fornasette',
  'Zenna-Dirinella',
  'Bizzarone-Novazzano',
]);

/** Slot di raccolta dal giro in corso (compreso) alla fine del mese UTC. */
export function remainingCollectionSlots(now) {
  const month = now.getUTCMonth();
  let slots = 1;
  for (let ms = (Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS;
    new Date(ms).getUTCMonth() === month;
    ms += HOUR_MS) {
    if (isTrafficCollectionSlot(ms)) slots++;
  }
  return slots;
}

/** Numero di valichi che questo giro può misurare senza anticipare i prossimi. */
export function routedCrossingAllowance({ budget, used, now }) {
  const remaining = Math.max(0, budget - used);
  const share = Math.floor(remaining / remainingCollectionSlots(now) / ROUTING_REQUESTS_PER_CROSSING);
  // Un residuo piccolo non resta inutilizzato: serve almeno il primo valico.
  return Math.max(share, remaining >= ROUTING_REQUESTS_PER_CROSSING ? 1 : 0);
}

/** I nomi dei valichi che ricevono il routing di questo giro. */
export function selectRoutedCrossings(crossings, allowance) {
  const rank = (crossing) => {
    const index = PRIORITY_CROSSING_NAMES.indexOf(crossing.name);
    if (index >= 0) return index;
    return PRIORITY_CROSSING_NAMES.length + (crossing.canton === 'TI' ? 0 : 1);
  };
  return new Set(
    [...crossings]
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, Math.max(0, allowance))
      .map((crossing) => crossing.name),
  );
}
