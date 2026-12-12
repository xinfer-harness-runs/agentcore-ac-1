import { describe, expect, it } from 'vitest';
import { beats, canBeat, recognize, resolvePlay } from '../../src/rules/combinations.js';
import type { Combination } from '../../src/rules/combinations.js';

const c = (cards: string[], level = '2'): Combination => {
  const combo = recognize(cards, level);
  if (!combo) throw new Error(`not a combination: ${cards.join(' ')}`);
  return combo;
};

const r = (cards: string[], level = '2'): Combination | null => recognize(cards, level);

describe('combinations', () => {
  it('recognizes singles, pairs and triples', () => {
    expect(c(['3S']).type).toBe('single');
    expect(c(['3S', '3H']).type).toBe('pair');
    expect(c(['3S', '3H', '3D']).type).toBe('triple');
    expect(r(['3S', '4H'])).toBeNull();
    expect(r(['SJ', 'BJ'])).toBeNull();
  });

  it('recognizes joker pairs and four jokers', () => {
    expect(c(['SJ', 'SJ']).type).toBe('pair');
    expect(c(['BJ', 'BJ']).type).toBe('pair');
    expect(c(['SJ', 'BJ', 'SJ', 'BJ']).type).toBe('fourJokers');
  });

  it('recognizes full houses', () => {
    const combo = c(['5S', '5H', '5D', '9C', '9S']);
    expect(combo.type).toBe('fullHouse');
    expect(combo.rank).toBe('5');
    expect(c(['5S', '5H', '9D', '9C', '9S']).rank).toBe('9');
  });

  it('recognizes straights, including ace low, but no wrap', () => {
    expect(c(['3S', '4H', '5D', '6C', '7S']).type).toBe('straight');
    expect(c(['AS', '2H', '3D', '4C', '5S']).type).toBe('straight');
    expect(c(['10S', 'JH', 'QD', 'KC', 'AS']).type).toBe('straight');
    expect(r(['JS', 'QH', 'KD', 'AC', '2S'])).toBeNull();
    expect(r(['3S', '3H', '4D', '5C', '6S'])).toBeNull();
  });

  it('recognizes straight flushes, including ace low', () => {
    expect(c(['3H', '4H', '5H', '6H', '7H']).type).toBe('straightFlush');
    expect(c(['AH', '2H', '3H', '4H', '5H']).type).toBe('straightFlush');
    expect(c(['3H', '4H', '5H', '6H', '7S']).type).toBe('straight');
  });

  it('recognizes three consecutive pairs', () => {
    expect(c(['3S', '3H', '4D', '4C', '5S', '5H']).type).toBe('threePairs');
    expect(c(['AS', 'AH', '2D', '2C', '3S', '3H']).type).toBe('threePairs');
    expect(c(['QS', 'QH', 'KD', 'KC', 'AS', 'AH']).type).toBe('threePairs');
    expect(r(['3S', '3H', '4D', '4C', '6S', '6H'])).toBeNull();
  });

  it('recognizes two consecutive triples', () => {
    expect(c(['3S', '3H', '3D', '4C', '4S', '4H']).type).toBe('twoTriples');
    expect(c(['AS', 'AH', 'AD', '2C', '2S', '2H']).type).toBe('twoTriples');
    expect(c(['KS', 'KH', 'KD', 'AC', 'AS', 'AH']).type).toBe('twoTriples');
    expect(r(['3S', '3H', '3D', '5C', '5S', '5H'])).toBeNull();
  });

  it('recognizes bombs from four to ten cards', () => {
    expect(c(['9S', '9H', '9D', '9C'])).toMatchObject({ type: 'bomb', size: 4 });
    expect(c(['9S', '9H', '9D', '9C', '9S']).size).toBe(5);
    expect(c(Array(10).fill('9S')).size).toBe(10);
    expect(r(['SJ', 'SJ', 'SJ', 'SJ'])).toBeNull();
  });

  it('compares bombs by size and then rank', () => {
    expect(beats(c(['9S', '9H', '9D', '9C', '9S']), c(['KS', 'KH', 'KD', 'KC']), '2')).toBe(true);
    expect(beats(c(['2S', '2H', '2D', '2C']), c(['AS', 'AH', 'AD', 'AC']), '2')).toBe(true);
    expect(beats(c(['2S', '2H', '2D', '2C']), c(['AS', 'AH', 'AD', 'AC']), '3')).toBe(false);
  });

  it('ranks straight flushes between five- and six-bombs', () => {
    const sf = c(['3H', '4H', '5H', '6H', '7H']);
    const five = c(['9S', '9H', '9D', '9C', '9S']);
    const six = c(['4S', '4H', '4D', '4C', '4S', '4H']);
    expect(beats(sf, five, '2')).toBe(true);
    expect(beats(six, sf, '2')).toBe(true);
    expect(beats(five, six, '2')).toBe(false);
    expect(beats(c(['SJ', 'BJ', 'SJ', 'BJ']), six, '2')).toBe(true);
  });

  it('only follows with the same combination, or a special', () => {
    const top = c(['9S', '9H']);
    expect(canBeat(c(['10S', '10H']), top, '2')).toBe(true);
    expect(canBeat(c(['10S', '10H', '10D']), top, '2')).toBe(false);
    expect(canBeat(c(['3S', '4S', '5S', '6S', '7S']), top, '2')).toBe(true);
    expect(canBeat(c(['9S', '9H', '9D', '9C']), top, '2')).toBe(true);
    expect(canBeat(c(['8S', '8H']), top, '2')).toBe(false);
  });

  it('uses wild hearts as any non-joker card', () => {
    expect(c(['5H', '9S'], '5').type).toBe('pair');
    expect(c(['5H', '9S', '9H', '9C'], '5')).toMatchObject({ type: 'bomb', rank: '9' });
    expect(r(['5H', 'SJ'], '5')).toBeNull();
    expect(r(['5H', 'BJ'], '5')).toBeNull();
    expect(c(['5H', '5S'], '5').type).toBe('pair');
    expect(c(['5H', '5S', '5D'], '5').type).toBe('triple');
  });

  it('reads a wild straight in its highest reading', () => {
    const combo = c(['5H', '6C', '7D', '8S', '9H'], '5');
    expect(combo.type).toBe('straight');
    expect(combo.high).toBe(10);
  });

  it('lets two wild hearts stand for cards', () => {
    const combo = c(['5H', '5H', '9S'], '5');
    expect(combo.type).toBe('triple');
    expect(combo.rank).toBe('9');
  });

  it('only uses readings of the followed combination unless a special beats it', () => {
    const top = c(['9S', '9H']);
    const wildPair = resolvePlay(['5H', '10S'], '5', top);
    expect(wildPair?.type).toBe('pair');
    const wildBomb = resolvePlay(['5H', '9D', '9C', '9S'], '5', top);
    expect(wildBomb?.type).toBe('bomb');
    expect(resolvePlay(['5H', '6C', '7D', '8S', '9H'], '5', top)).toBeNull();
  });
});