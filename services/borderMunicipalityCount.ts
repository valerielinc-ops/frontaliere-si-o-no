/**
 * Numero di comuni italiani nell'elenco ufficiale dei comuni di frontiera del
 * Cantone Ticino (DFE), cioe' le righe di `MUNICIPALITIES` in
 * data/municipalities.ts e di comuni-frontiera.csv. E' l'«Elenco 1» (nuovi
 * frontalieri fiscali); l'«Elenco 1A» (vecchi frontalieri) e' un sottoinsieme.
 *
 * Cosa conta: i comuni il cui TERRITORIO ricade, in tutto o in parte, entro
 * 20 km dal confine con Ticino, Grigioni o Vallese. Non e' il numero di righe
 * con `distanceKm <= 20`: quel campo e' una distanza stimata dal centro del
 * comune e supera 20 km per molti comuni che nell'elenco ci sono.
 *
 * E' una costante e non `MUNICIPALITIES.length` perche' la usano moduli del
 * bundle iniziale, che non devono caricare il dataset intero;
 * tests/border-municipality-count.test.ts la confronta col dataset e col CSV.
 */
export const BORDER_MUNICIPALITY_COUNT = 518;
