import { RANKS, SUITS, cardRank, naturalValue, parseCard, rankValue } from './cards.js';
import type { CardCode, Rank, Suit } from './cards.js';

export type ComboType =
  | 'single'
  | 'pair'
  | 'triple'
  | 'fullHouse'
  | 'straight'
  | 'threePairs'
  | 'twoTriples'
  | 'bomb'
  | 'straightFlush'
  | 'fourJokers';

export interface Combination {
  type: ComboType;
  /** The physical cards played, including wild hearts. */
  cards: CardCode[];
  /** Main rank for singles, pairs, triples, full houses and bombs. */
  rank?: Rank | 'SJ' | 'BJ';
  /** Highest natural rank for straights and consecutive combinations. */
  high?: number;
  /** Number of cards for bombs. */
  size?: number;
}

export interface ConcreteCard {
  rank: Rank | 'SJ' | 'BJ';
  suit: Suit | null;
  code: CardCode;
}

const NORMAL_TYPE_WEIGHT: Record<ComboType, number> = {
  single: 1,
  pair: 2,
  triple: 3,
  fullHouse: 4,
  straight: 5,
  threePairs: 6,
  twoTriples: 7,
  bomb: 8,
  straightFlush: 9,
  fourJokers: 10,
};

/** R3.3: 4-bomb, 5-bomb, straight flush, 6-bomb ... 10-bomb, four jokers. */
export function specialTier(combo: Combination): number {
  switch (combo.type) {
    case 'fourJokers':
      return 8;
    case 'straightFlush':
      return 2;
    case 'bomb': {
      const size = combo.size ?? combo.cards.length;
      if (size === 4) return 0;
      if (size === 5) return 1;
      return size - 3; // 6 -> 3, ..., 10 -> 7
    }
    default:
      return -1;
  }
}

function concrete(code: CardCode): ConcreteCard {
  if (code === 'SJ' || code === 'BJ') return { rank: code, suit: null, code };
  const parsed = parseCard(code)!;
  return { rank: parsed.rank!, suit: parsed.suit, code };
}

function rankCounts(cards: ConcreteCard[]): Map<Rank, number> {
  const counts = new Map<Rank, number>();
  for (const card of cards) {
    if (card.rank === 'SJ' || card.rank === 'BJ') continue;
    counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1);
  }
  return counts;
}

function straightHigh(ranks: Set<Rank>): number | null {
  // A-2-3-4-5 is the lowest straight.
  if (ranks.size === 5 && ranks.has('A') && ranks.has('2') && ranks.has('3') && ranks.has('4') && ranks.has('5')) {
    return 5;
  }
  const values = [...ranks].map(naturalValue).sort((a, b) => a - b);
  if (values.length !== 5) return null;
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== values[i - 1] + 1) return null;
  }
  return values[4];
}

function consecutivePairsHigh(ranks: Rank[]): number | null {
  const set = new Set(ranks);
  if (set.size !== 3) return null;
  if (set.has('A') && set.has('2') && set.has('3')) return 3;
  const values = [...set].map(naturalValue).sort((a, b) => a - b);
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== values[i - 1] + 1) return null;
  }
  return values[2];
}

function consecutiveTriplesHigh(ranks: Rank[]): number | null {
  const set = new Set(ranks);
  if (set.size !== 2) return null;
  if (set.has('A') && set.has('2')) return 2;
  const values = [...set].map(naturalValue).sort((a, b) => a - b);
  if (values[1] !== values[0] + 1) return null;
  return values[1];
}

function classifyExact(cards: ConcreteCard[]): Combination | null {
  const n = cards.length;
  if (n === 0 || n > 10) return null;
  const jokers = cards.filter((c) => c.rank === 'SJ' || c.rank === 'BJ');

  if (jokers.length > 0) {
    if (n === 1) {
      return { type: 'single', cards: cards.map((c) => c.code), rank: jokers[0].rank };
    }
    if (n === 2) {
      if (jokers.length === 2 && jokers[0].rank === jokers[1].rank) {
        return { type: 'pair', cards: cards.map((c) => c.code), rank: jokers[0].rank };
      }
      return null;
    }
    if (n === 4 && jokers.length === 4) {
      const small = jokers.filter((c) => c.rank === 'SJ').length;
      const big = jokers.filter((c) => c.rank === 'BJ').length;
      if (small === 2 && big === 2) {
        return { type: 'fourJokers', cards: cards.map((c) => c.code) };
      }
    }
    return null;
  }

  const counts = rankCounts(cards);
  const ranks = [...counts.keys()];
  const countValues = [...counts.values()].sort((a, b) => a - b);
  const codes = cards.map((c) => c.code);

  if (n === 1) return { type: 'single', cards: codes, rank: ranks[0] };
  if (n === 2 && countValues[0] === 2) return { type: 'pair', cards: codes, rank: ranks[0] };
  if (n === 3 && countValues[0] === 3) return { type: 'triple', cards: codes, rank: ranks[0] };

  if (n >= 4 && n <= 10 && countValues.length === 1) {
    return { type: 'bomb', cards: codes, rank: ranks[0], size: n };
  }

  if (n === 5) {
    if (countValues.length === 2 && countValues[0] === 2 && countValues[1] === 3) {
      const tripleRank = ranks.find((r) => counts.get(r) === 3)!;
      return { type: 'fullHouse', cards: codes, rank: tripleRank };
    }
    if (counts.size === 5) {
      const high = straightHigh(new Set(ranks));
      if (high !== null) {
        const flush = cards.every((c) => c.suit === cards[0].suit);
        return { type: flush ? 'straightFlush' : 'straight', cards: codes, high };
      }
    }
    return null;
  }

  if (n === 6) {
    if (countValues.length === 3 && countValues.every((v) => v === 2)) {
      const high = consecutivePairsHigh(ranks);
      if (high !== null) return { type: 'threePairs', cards: codes, high };
    }
    if (countValues.length === 2 && countValues[0] === 3 && countValues[1] === 3) {
      const high = consecutiveTriplesHigh(ranks);
      if (high !== null) return { type: 'twoTriples', cards: codes, high };
    }
  }

  return null;
}

export function classifyConcrete(cards: ConcreteCard[]): Combination | null {
  return classifyExact(cards);
}

function allAssignments(wildCount: number): ConcreteCard[][] {
  const options: ConcreteCard[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) options.push({ rank, suit, code: `${rank}${suit}` });
  }
  let results: ConcreteCard[][] = [[]];
  for (let i = 0; i < wildCount; i++) {
    const next: ConcreteCard[][] = [];
    for (const prefix of results) {
      for (const option of options) next.push([...prefix, option]);
    }
    results = next;
  }
  return results;
}

function comboSignature(combo: Combination): string {
  return [combo.type, combo.rank ?? '', combo.high ?? '', combo.size ?? ''].join('|');
}

export function allReadings(cards: CardCode[], handLevel: Rank): Combination[] {
  if (cards.length === 0 || cards.length > 10) return [];
  const wilds = cards.filter((code) => {
    const parsed = parseCard(code);
    return !!parsed && parsed.joker === null && parsed.rank === handLevel && parsed.suit === 'H';
  });
  const naturalCodes: CardCode[] = [];
  let wildsLeft = wilds.length;
  for (const code of cards) {
    if (wildsLeft > 0 && wilds.includes(code)) {
      wildsLeft--;
      continue;
    }
    naturalCodes.push(code);
  }
  const naturalConcrete = naturalCodes.map(concrete);
  const seen = new Set<string>();
  const readings: Combination[] = [];

  if (wilds.length === 0) {
    const combo = classifyExact(naturalConcrete);
    return combo ? [combo] : [];
  }

  for (const assignment of allAssignments(wilds.length)) {
    const combo = classifyExact([...naturalConcrete, ...assignment]);
    if (!combo) continue;
    const key = comboSignature(combo);
    if (seen.has(key)) continue;
    seen.add(key);
    readings.push({ ...combo, cards: [...cards] });
  }
  return readings;
}

function primaryCompare(a: Combination, b: Combination, handLevel: Rank): number {
  if (a.type === 'straight' || a.type === 'threePairs' || a.type === 'twoTriples' || a.type === 'straightFlush') {
    return (a.high ?? 0) - (b.high ?? 0);
  }
  if (a.type === 'fourJokers') return 0;
  return rankValue(a.rank!, handLevel) - rankValue(b.rank!, handLevel);
}

/** Compare two readings to decide which is the "highest reading" (R4.1). */
export function compareForLead(a: Combination, b: Combination, handLevel: Rank): number {
  const aSpecial = specialTier(a);
  const bSpecial = specialTier(b);
  if (aSpecial >= 0 || bSpecial >= 0) {
    if (aSpecial !== bSpecial) return aSpecial - bSpecial;
    return primaryCompare(a, b, handLevel);
  }
  if (a.type !== b.type) return NORMAL_TYPE_WEIGHT[a.type] - NORMAL_TYPE_WEIGHT[b.type];
  return primaryCompare(a, b, handLevel);
}

export function beats(a: Combination, b: Combination, handLevel: Rank): boolean {
  if (b.type === 'fourJokers') return false;
  if (a.type === 'fourJokers') return true;
  const aSpecial = specialTier(a);
  const bSpecial = specialTier(b);
  if (aSpecial >= 0 && bSpecial < 0) return true;
  if (aSpecial < 0 && bSpecial >= 0) return false;
  if (aSpecial >= 0 && bSpecial >= 0) {
    if (aSpecial !== bSpecial) return aSpecial > bSpecial;
    return primaryCompare(a, b, handLevel) > 0;
  }
  if (a.type !== b.type || a.cards.length !== b.cards.length) return false;
  return primaryCompare(a, b, handLevel) > 0;
}

export function canBeat(play: Combination, top: Combination, handLevel: Rank): boolean {
  return beats(play, top, handLevel);
}

/** The highest reading of a set of cards when leading, or null. */
export function recognize(cards: CardCode[], handLevel: Rank): Combination | null {
  const readings = allReadings(cards, handLevel);
  if (readings.length === 0) return null;
  let best = readings[0];
  for (const reading of readings.slice(1)) {
    if (compareForLead(reading, best, handLevel) > 0) best = reading;
  }
  return best;
}

/**
 * Resolve a play in context. When following, only readings of the combination
 * being followed count, unless a special (bomb-type) reading beats it (R4.1).
 */
export function resolvePlay(cards: CardCode[], handLevel: Rank, top: Combination | null): Combination | null {
  const readings = allReadings(cards, handLevel);
  if (readings.length === 0) return null;
  if (!top) return recognize(cards, handLevel);
  const allowed = readings.filter((reading) => {
    if (!beats(reading, top, handLevel)) return false;
    if (specialTier(reading) >= 0) return true;
    return reading.type === top.type && reading.cards.length === top.cards.length;
  });
  if (allowed.length === 0) return null;
  let best = allowed[0];
  for (const reading of allowed.slice(1)) {
    if (compareForLead(reading, best, handLevel) > 0) best = reading;
  }
  return best;
}