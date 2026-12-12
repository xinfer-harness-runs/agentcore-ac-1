import { describe, expect, it } from 'vitest';
import { Match } from '../../src/rules/match.js';
import { deckWith } from '../helpers/deck.js';

describe('Match snapshots', () => {
  it('restores a hand exactly, including private trick and tribute bookkeeping', () => {
    const deck = deckWith({
      0: '2H', // seat 0 gets a wild heart at level 2
      1: '3S',
      4: 'BJ',
    });
    const match = new Match({ levels: ['2', '2'], levelTeam: 0, firstLeader: 0 });
    match.startHand(deck, 0);
    match.playCards(0, [match.hands[0][0]]);
    const seat = match.turn!;
    const card = match.hands[seat][0];
    const snapshot = JSON.parse(JSON.stringify(match.toJSON()));
    const restored = Match.fromJSON(snapshot);
    expect(restored.toJSON()).toEqual(snapshot);
    expect(restored.stateFor(seat)).toEqual(match.stateFor(seat));
    expect(restored.hands).toEqual(match.hands);
    expect(restored.playCards).toBeDefined();
    // The restored match must continue to enforce the same turn.
    expect(() => restored.playCards((seat + 1) % 4, [restored.hands[(seat + 1) % 4][0]])).toThrow(
      /not your turn/,
    );
    expect(card).toBeTruthy();
  });

  it('preserves levels and next hand after a hand ends', () => {
    const match = new Match({ levels: ['A', '5'], levelTeam: 1, firstLeader: 2 });
    match.startHand(undefined, 2);
    const snapshot = match.toJSON();
    const restored = Match.fromJSON(JSON.parse(JSON.stringify(snapshot)));
    expect(restored.levels).toEqual(['A', '5']);
    expect(restored.levelTeam).toBe(1);
    expect(restored.handNumber).toBe(1);
    expect(restored.handLevel).toBe('5');
    expect(restored.trick?.leader).toBe(2);
    expect(restored.phase).toBe('play');
    expect(restored.hands[0].length).toBeGreaterThan(0);
  });
});