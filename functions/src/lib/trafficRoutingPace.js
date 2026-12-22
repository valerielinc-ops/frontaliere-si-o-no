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

/**
 * I nomi dei valichi che ricevono il routing di questo giro. I prioritari sono
 * fissi; nel primo gruppo che non entra per intero (resto del Ticino, poi gli
 * altri cantoni) la finestra scorre col turno: con un tetto che supera i
 * prioritari nessun valico resta senza misura per tutto il mese.
 *
 * @param {Array<{name: string, canton?: string}>} crossings
 * @param {number} allowance
 * @param {number} [turn] numero che cambia a ogni slot (gli slot rimanenti)
 */
export function selectRoutedCrossings(crossings, allowance, turn = 0) {
  const priority = PRIORITY_CROSSING_NAMES
    .filter((name) => crossings.some((crossing) => crossing.name === name));
  const rest = crossings.filter((crossing) => !priority.includes(crossing.name));
  const selected = priority.slice(0, Math.max(0, allowance));
  for (const tier of [rest.filter((c) => c.canton === 'TI'), rest.filter((c) => c.canton !== 'TI')]) {
    const room = Math.min(tier.length, allowance - selected.length);
    if (room <= 0) continue;
    const offset = room === tier.length ? 0 : (turn * room) % tier.length;
    for (let i = 0; i < room; i++) selected.push(tier[(offset + i) % tier.length].name);
  }
  return new Set(selected);
}
