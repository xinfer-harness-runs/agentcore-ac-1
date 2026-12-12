import { describe, expect, it } from 'vitest';
import { recognize } from '../../src/rules/combinations.js';
import { chooseFollow, chooseLead, legalPlays } from '../../src/rules/legal.js';

describe('legal plays', () => {
  it('finds singles, pairs, triples and bombs in a hand', () => {
    const plays = legalPlays(['3S', '3H', '3D', '4S', '4H', '5S'], '2');
    const types = new Set(plays.map((p) => p.combo.type));
    expect(types).toContain('single');
    expect(types).toContain('pair');
    expect(types).toContain('triple');
    expect(plays.some((p) => p.cards.length === 2 && p.cards.includes('4S') && p.cards.includes('4H'))).toBe(true);
  });

  it('finds full houses, straights and consecutive combinations', () => {
    const fullHouse = legalPlays(['5S', '5H', '5D', '9C', '9S'], '2');
    expect(fullHouse.some((p) => p.combo.type === 'fullHouse')).toBe(true);
    const straight = legalPlays(['3S', '4H', '5D', '6C', '7S', 'JS'], '2');
    expect(straight.some((p) => p.combo.type === 'straight')).toBe(true);
    const pairs = legalPlays(['3S', '3H', '4D', '4C', '5S', '5H'], '2');
    expect(pairs.some((p) => p.combo.type === 'threePairs')).toBe(true);
    const triples = legalPlays(['3S', '3H', '3D', '4C', '4S', '4H'], '2');
    expect(triples.some((p) => p.combo.type === 'twoTriples')).toBe(true);
  });

  it('finds straight flushes and four jokers', () => {
    const sf = legalPlays(['3H', '4H', '5H', '6H', '7H', '9S'], '2');
    expect(sf.some((p) => p.combo.type === 'straightFlush')).toBe(true);
    const jokers = legalPlays(['SJ', 'SJ', 'BJ', 'BJ', '3S'], '2');
    expect(jokers.some((p) => p.combo.type === 'fourJokers')).toBe(true);
  });

  it('uses wild hearts to complete combinations', () => {
    const plays = legalPlays(['5H', '6C', '7D', '8S', '9H'], '5');
    const straight = plays.find((p) => p.combo.type === 'straight');
    expect(straight).toBeTruthy();
    expect(straight!.cards).toContain('5H');
  });

  it('chooses a lead that sheds the most cards', () => {
    const lead = chooseLead(['3S', '3H', '3D', '4S', '4H', '5S'], '2')!;
    expect(lead.cards.length).toBeGreaterThanOrEqual(3);
  });

  it('chooses the cheapest legal follow, and passes when none', () => {
    const top = recognize(['9S', '9H'], '2')!;
    const follow = chooseFollow(['10S', '10H', 'KS', 'KH'], '2', top)!;
    expect(follow.cards).toEqual(['10S', '10H']);
    expect(chooseFollow(['3S', '4H'], '2', top)).toBeNull();
  });

  it('uses a bomb only when needed to beat a normal play', () => {
    const top = recognize(['AS', 'AH', 'AD'], '2')!;
    const follow = chooseFollow(['KS', 'KH', 'KD', '4S', '4H', '4D', '4C'], '2', top)!;
    expect(follow.combo.type).toBe('bomb');
  });
});