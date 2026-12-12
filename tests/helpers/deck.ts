import { createDeck } from '../../src/rules/cards.js';
import type { CardCode } from '../../src/rules/cards.js';

/** Build a valid 108-card deck with the given positions forced, swapping as needed. */
export function deckWith(overrides: Record<number, CardCode>): CardCode[] {
  const deck = createDeck();
  const fixed = new Set<number>();
  for (const [indexText, code] of Object.entries(overrides)) {
    const index = Number(indexText);
    if (deck[index] === code) {
      fixed.add(index);
      continue;
    }
    let other = -1;
    for (let i = 0; i < deck.length; i++) {
      if (i === index || fixed.has(i)) continue;
      if (deck[i] === code) {
        other = i;
        break;
      }
    }
    if (other < 0) throw new Error(`cannot place ${code} at ${index}`);
    deck[other] = deck[index];
    deck[index] = code;
    fixed.add(index);
  }
  return deck;
}