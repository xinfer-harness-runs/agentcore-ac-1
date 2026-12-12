import { describe, expect, it } from 'vitest';
import { createDeck } from '../../src/rules/cards.js';
import type { CardCode, Rank } from '../../src/rules/cards.js';
import { Match } from '../../src/rules/match.js';
import type { MatchConfig } from '../../src/rules/match.js';

export function deckFromHands(hands: CardCode[][]): CardCode[] {
  const deck: (CardCode | null)[] = Array(108).fill(null);
  for (let seat = 0; seat < 4; seat++) {
    if (hands[seat].length !== 27) throw new Error('each hand must have 27 cards');
    for (let i = 0; i < 27; i++) deck[i * 4 + seat] = hands[seat][i];
  }
  const counts = new Map<CardCode, number>();
  for (const card of deck) counts.set(card, (counts.get(card) ?? 0) + 1);
  const pool: CardCode[] = [];
  const poolUsed = new Map<CardCode, number>();
  for (const card of createDeck()) {
    const usedCount = counts.get(card) ?? 0;
    const already = poolUsed.get(card) ?? 0;
    if (usedCount > 2 && already < usedCount - 2) {
      // placeholders handled below; keep pool construction simple
    }
  }
  const available: CardCode[] = [];
  for (const card of createDeck()) {
    const total = counts.get(card) ?? 0;
    if (total < 2) available.push(card);
  }
  let next = 0;
  const seen = new Map<CardCode, number>();
  for (let i = 0; i < deck.length; i++) {
    const card = deck[i];
    const already = seen.get(card) ?? 0;
    if (already >= 2) {
      deck[i] = available[next++];
    } else {
      seen.set(card, already + 1);
    }
  }
  if (deck.some((card) => !card) || next > available.length) throw new Error('bad test deck');
  return deck as CardCode[];
}

function filler(exclude: CardCode[] = []): CardCode[] {
  const used = new Map<CardCode, number>();
  for (const card of exclude) used.set(card, (used.get(card) ?? 0) + 1);
  const out: CardCode[] = [];
  for (const card of createDeck()) {
    const count = used.get(card) ?? 0;
    if (count < 2) {
      out.push(card);
      used.set(card, count + 1);
    }
  }
  return out;
}

function handWith(first: CardCode[], exclude: CardCode[] = []): CardCode[] {
  const cards = [...first];
  for (const card of filler([...exclude, ...first])) {
    if (cards.length === 27) break;
    cards.push(card);
  }
  return cards;
}

function newMatch(config: MatchConfig = {}): Match {
  return new Match({ firstLeader: 0, ...config });
}

function startWithHands(match: Match, hands: CardCode[][]): void {
  const full = hands.map((cards) => handWith(cards));
  match.startHand(deckFromHands(full));
  match.hands = hands.map((cards) => [...cards]);
}

describe('match flow', () => {
  it('starts the first hand at level 2 with 27 cards per seat', () => {
    const match = newMatch();
    match.startHand(deckFromHands([handWith(['3S']), handWith([]), handWith([]), handWith([])]));
    expect(match.phase).toBe('play');
    expect(match.handLevel).toBe('2');
    expect(match.hands.map((h) => h.length)).toEqual([27, 27, 27, 27]);
    expect(match.turn).toBe(0);
    expect(match.pending).toEqual([0]);
    expect(match.trick).toEqual({ leader: 0, top: null });
    expect(match.lastFinished).toBeNull();
    expect(match.tribute).toBeNull();
  });

  it('leads, follows, passes and gives the next lead to the last player', () => {
    const match = newMatch();
    startWithHands(match, [['6S', '6H', '9D'], ['7S'], ['8S', '8H', '10D'], ['10S']]);
    match.playCards(0, ['6S', '6H']);
    expect(match.turn).toBe(1);
    match.pass(1);
    match.playCards(2, ['8S', '8H']);
    expect(match.trick?.top?.seat).toBe(2);
    match.pass(3);
    match.pass(0);
    // seat 1 passed before the last play, so must pass again
    expect(match.turn).toBe(1);
    match.pass(1);
    expect(match.trick).toEqual({ leader: 2, top: null });
    expect(match.turn).toBe(2);
    expect(match.lastPlays).toEqual([null, null, null, null]);
  });

  it('does not let the leader pass', () => {
    const match = newMatch();
    match.startHand(deckFromHands([handWith([]), handWith([]), handWith([]), handWith([])]));
    expect(() => match.pass(0)).toThrow();
  });

  it('ends the hand when both partners finish and advances three for 1st+2nd', () => {
    const match = newMatch();
    startWithHands(match, [['6S'], ['7S', '7H'], ['9S'], ['10S']]);
    match.playCards(0, ['6S']);
    expect(match.finished).toEqual([0]);
    match.pass(1);
    match.playCards(2, ['9S']);
    expect(match.phase).toBe('handOver');
    expect(match.finished).toEqual([0, 2, 3, 1]);
    expect(match.levels).toEqual(['5', '2']);
    expect(match.nextHandLevel).toBe('5');
  });

  it('advances two when the partner is third', () => {
    const match = newMatch();
    startWithHands(match, [['6S'], ['7S'], ['8S'], ['10S']]);
    match.playCards(0, ['6S']);
    match.playCards(1, ['7S']);
    match.playCards(2, ['8S']);
    expect(match.phase).toBe('handOver');
    expect(match.finished).toEqual([0, 1, 2, 3]);
    expect(match.levels).toEqual(['4', '2']);
  });

  it('advances one when the partner is fourth', () => {
    const match = newMatch();
    startWithHands(match, [['6S'], ['7S'], ['9S'], ['8S']]);
    match.playCards(0, ['6S']);
    match.playCards(1, ['7S']);
    match.pass(2);
    match.playCards(3, ['8S']);
    expect(match.phase).toBe('handOver');
    expect(match.finished).toEqual([0, 1, 3, 2]);
    expect(match.levels).toEqual(['3', '2']);
  });

  it('wins at level A when the first player and partner are second or third', () => {
    const match = newMatch({ levels: ['A', '2'] });
    startWithHands(match, [['6S'], ['7S'], ['9S'], ['10S']]);
    match.playCards(0, ['6S']);
    match.pass(1);
    match.playCards(2, ['9S']);
    expect(match.phase).toBe('matchOver');
    expect(match.winner).toBe(0);
  });

  it('stays at A when the partner is fourth', () => {
    const match = newMatch({ levels: ['A', '2'] });
    startWithHands(match, [['6S'], ['7S'], ['9S'], ['8S']]);
    match.playCards(0, ['6S']);
    match.playCards(1, ['7S']);
    match.pass(2);
    match.playCards(3, ['8S']);
    expect(match.phase).toBe('handOver');
    expect(match.winner).toBeNull();
    expect(match.levels[0]).toBe('A');
  });

  it('uses the level of the team that finished first for the next hand', () => {
    const match = newMatch({ levels: ['5', '9'], levelTeam: 0 });
    expect(match.levels).toEqual(['5', '9']);
    match.startHand(deckFromHands([handWith([]), handWith([]), handWith([]), handWith([])]));
    expect(match.handLevel).toBe('5');
  });
});

describe('tribute', () => {
  function firstHandOrder(match: Match, order: 'single' | 'double'): void {
    const hands =
      order === 'single'
        ? [['6S'], ['7S'], ['8S'], ['10S']]
        : [['6S'], ['7S'], ['9S'], ['10S']];
    startWithHands(match, hands);
    if (order === 'single') {
      match.playCards(0, ['6S']);
      match.playCards(1, ['7S']);
      match.playCards(2, ['8S']);
    } else {
      match.playCards(0, ['6S']);
      match.pass(1);
      match.playCards(2, ['9S']);
    }
    expect(match.phase).toBe('handOver');
  }

  it('does single tribute to the first finisher, then returns and lets the giver lead', () => {
    const match = newMatch();
    firstHandOrder(match, 'single'); // order 0,1,2,3; new level 4
    const nextHands = [['4C'], ['9D'], ['10D'], ['AS', '2S']];
    startWithHands(match, nextHands);
    expect(match.phase).toBe('tribute');
    expect(match.tribute?.givers).toEqual([3]);
    expect(match.pending).toEqual([3]);
    expect(match.allowedTributeCards(3)).toEqual(['AS']);
    match.giveTribute(3, 'AS');
    expect(match.phase).toBe('returnTribute');
    expect(match.tribute?.exchanges).toEqual([{ from: 3, to: 0, card: 'AS', returned: null }]);
    expect(match.hands[0]).toContain('AS');
    expect(match.pending).toEqual([0]);
    match.returnTribute(0, '4C');
    expect(match.phase).toBe('play');
    expect(match.turn).toBe(3);
    expect(match.trick).toEqual({ leader: 3, top: null });
    expect(match.tribute?.exchanges[0].returned).toBe('4C');
    expect(match.hands[3]).toContain('4C');
  });

  it('refuses tribute when the givers hold both big jokers', () => {
    const match = newMatch();
    firstHandOrder(match, 'single');
    const nextHands = [['9D'], ['10D'], ['JC'], ['BJ', 'BJ', '3S']];
    startWithHands(match, nextHands);
    expect(match.phase).toBe('play');
    expect(match.tribute?.refused).toBe(true);
    expect(match.tribute?.givers).toEqual([3]);
    expect(match.turn).toBe(0);
  });

  it('does double tribute, high card to first and low to second, and the high giver leads', () => {
    const match = newMatch();
    firstHandOrder(match, 'double'); // order 0,2,3,1; new level 5
    const nextHands = [['9D'], ['AS'], ['10D'], ['4S']];
    startWithHands(match, nextHands);
    expect(match.phase).toBe('tribute');
    expect(match.tribute?.givers).toEqual([1, 3]);
    expect(match.pending).toEqual([1, 3]);
    match.giveTribute(1, 'AS');
    expect(match.tribute?.exchanges).toEqual([]);
    match.giveTribute(3, '4S');
    expect(match.phase).toBe('returnTribute');
    expect(match.tribute?.exchanges).toEqual([
      { from: 1, to: 0, card: 'AS', returned: null },
      { from: 3, to: 2, card: '4S', returned: null },
    ]);
    expect(match.hands[0]).toContain('AS');
    expect(match.hands[2]).toContain('4S');
    match.returnTribute(0, '9D');
    match.returnTribute(2, '10D');
    expect(match.phase).toBe('play');
    expect(match.turn).toBe(1);
  });

  it('breaks equal double tribute by turn order after the first finisher', () => {
    const match = newMatch();
    firstHandOrder(match, 'double'); // first 0, second 2
    const nextHands = [['9D'], ['KS'], ['10D'], ['KH']];
    startWithHands(match, nextHands);
    match.giveTribute(1, 'KS');
    match.giveTribute(3, 'KH');
    expect(match.tribute?.exchanges).toEqual([
      { from: 1, to: 0, card: 'KS', returned: null },
      { from: 3, to: 2, card: 'KH', returned: null },
    ]);
    match.returnTribute(0, '9D');
    match.returnTribute(2, '10D');
    expect(match.turn).toBe(1);
  });

  it('does not force wild hearts as tribute cards', () => {
    const match = newMatch({ levels: ['3', '2'] });
    // Play a first hand so the second hand is at 5.
    firstHandOrder(match, 'single');
    const nextHands = [['9D'], ['10D'], ['JC'], ['5H', 'AS', '6D']];
    startWithHands(match, nextHands);
    expect(match.handLevel).toBe('5');
    expect(match.allowedTributeCards(3)).toEqual(['AS']);
    const noAce = [['9D'], ['10D'], ['JC'], ['5H', '5S', '6D']];
    const match2 = newMatch({ levels: ['3', '2'] });
    firstHandOrder(match2, 'single');
    startWithHands(match2, noAce);
    expect(match2.allowedTributeCards(3)).toEqual(['5S']);
  });

  it('returns the lowest card when the receiver has no 2 through 10', () => {
    const match = newMatch({ levels: ['3', '2'] });
    firstHandOrder(match, 'single');
    const nextHands = [['JC', 'QD', 'KH', 'AS'], ['9D'], ['10D'], ['KS']];
    startWithHands(match, nextHands);
    match.giveTribute(3, 'KS');
    expect(match.allowedReturnCards(0)).toEqual(['JC']);
    match.returnTribute(0, 'JC');
    expect(match.phase).toBe('play');
  });
});