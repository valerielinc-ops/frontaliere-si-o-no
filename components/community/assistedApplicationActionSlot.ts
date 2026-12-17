import { createContext } from 'react';

/**
 * The element of the offer's fixed bottom bar where the card panel draws its pay button, so the button is
 * always on screen. `null` outside the two-option layout: the panel then draws the button under the form.
 */
export const AssistedApplicationActionSlotContext = createContext<HTMLElement | null>(null);
