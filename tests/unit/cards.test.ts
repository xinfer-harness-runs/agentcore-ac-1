import { describe, expect, it } from 'vitest';
import {
  createDeck,
  deal,
  isWild,
  naturalValue,
  parseCard,
  rankValue,
  shuffle,
  sortCards,
} from '../../src/rules/cards.js';
import { recognize } from '../../src/rules/combinations.js';

describe('cards', () => {
  it('has 108 cards: two decks of 54', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(108);
    expect(deck.filter((c) => c === 'SJ')).toHaveLength(2);
    expect(deck.filter((c) => c === 'BJ')).toHaveLength(2);
    expect(deck.filter((c) => c === 'AS')).toHaveLength(2);
    expect(new Set(deck).size).toBe(54);
  });

  it('deals card i to seat i mod 4, 27 each', () => {
    const deck = createDeck();
    const hands = deal(deck);
    expect(hands).toHaveLength(4);
    hands.forEach((h) => expect(h).toHaveLength(27));
    expect(hands[0][0]).toBe(deck[0]);
    expect(hands[1][0]).toBe(deck[1]);
    expect(hands[2][0]).toBe(deck[2]);
    expect(hands[3][0]).toBe(deck[3]);
    expect(hands[0][1]).toBe(deck[4]);
  });

  it('shuffles without losing cards', () => {
    const deck = createDeck();
    const shuffled = shuffle([...deck], () => 0.5);
    expect(shuffled).toHaveLength(108);
    expect([...shuffled].sort()).toEqual([...deck].sort());
  });

  it('parses card codes', () => {
    expect(parseCard('10H')).toMatchObject({ rank: '10', suit: 'H' });
    expect(parseCard('SJ')).toMatchObject({ joker: 'small' });
    expect(parseCard('BJ')).toMatchObject({ joker: 'big' });
    expect(parseCard('1H')).toBeNull();
    expect(parseCard('10X')).toBeNull();
    expect(parseCard('')).toBeNull();
  });

  it('orders ranks with the level card above the ace', () => {
    expect(rankValue('3', '2')).toBeLessThan(rankValue('A', '2'));
    expect(rankValue('A', '2')).toBeLessThan(rankValue('2', '2'));
    expect(rankValue('2', '2')).toBeLessThan(rankValue('SJ', '2'));
    expect(rankValue('SJ', '2')).toBeLessThan(rankValue('BJ', '2'));
    expect(rankValue('7', '8')).toBeLessThan(rankValue('9', '8'));
    expect(rankValue('A', '8')).toBeLessThan(rankValue('8', '8'));
    expect(rankValue('K', '8')).toBeLessThan(rankValue('A', '8'));
  });

  it('keeps natural values for sequences', () => {
    expect(naturalValue('A')).toBe(14);
    expect(naturalValue('2')).toBe(2);
    expect(naturalValue('10')).toBe(10);
  });

  it('knows wild hearts', () => {
    expect(isWild('5H', '5')).toBe(true);
    expect(isWild('5S', '5')).toBe(false);
    expect(isWild('AH', 'A')).toBe(true);
    expect(isWild('5H', '6')).toBe(false);
  });

  it('sorts cards in a stable, useful order', () => {
    const sorted = sortCards(['BJ', '3S', 'SJ', 'AS', '2H'], '2');
    expect(sorted[0]).toBe('3S');
    expect(sorted[sorted.length - 1]).toBe('BJ');
  });
});