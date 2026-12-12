import { RANKS, rankValue } from './cards.js';
import type { CardCode, Rank, Suit } from './cards.js';
import { beats, classifyConcrete, compareForLead, specialTier } from './combinations.js';
import type { Combination, ConcreteCard } from './combinations.js';
import { isWild } from './cards.js';

export interface PlayCandidate {
  cards: CardCode[];
  combo: Combination;
}

const STRAIGHTS: Rank[][] = [
  ['A', '2', '3', '4', '5'],
  ['2', '3', '4', '5', '6'],
  ['3', '4', '5', '6', '7'],
  ['4', '5', '6', '7', '8'],
  ['5', '6', '7', '8', '9'],
  ['6', '7', '8', '9', '10'],
  ['7', '8', '9', '10', 'J'],
  ['8', '9', '10', 'J', 'Q'],
  ['9', '10', 'J', 'Q', 'K'],
  ['10', 'J', 'Q', 'K', 'A'],
];

const THREE_PAIRS: Rank[][] = [
  ['A', '2', '3'],
  ['2', '3', '4'],
  ['3', '4', '5'],
  ['4', '5', '6'],
  ['5', '6', '7'],
  ['6', '7', '8'],
  ['7', '8', '9'],
  ['8', '9', '10'],
  ['9', '10', 'J'],
  ['10', 'J', 'Q'],
  ['J', 'Q', 'K'],
  ['Q', 'K', 'A'],
];

const TWO_TRIPLES: Rank[][] = [
  ['A', '2'],
  ['2', '3'],
  ['3', '4'],
  ['4', '5'],
  ['5', '6'],
  ['6', '7'],
  ['7', '8'],
  ['8', '9'],
  ['9', '10'],
  ['10', 'J'],
  ['J', 'Q'],
  ['Q', 'K'],
  ['K', 'A'],
];

interface Picked {
  physical: CardCode[];
  concrete: ConcreteCard[];
}

function keyOf(cards: CardCode[]): string {
  return [...cards].sort().join(',');
}

function wildCount(cards: CardCode[], level: Rank): number {
  return cards.filter((card) => isWild(card, level)).length;
}

/**
 * Generate legal plays from a hand. This is used by bots and by the Hint
 * button; it does not try to be an optimal Guandan strategy.
 */
export function legalPlays(hand: CardCode[], handLevel: Rank): PlayCandidate[] {
  const wilds = hand.filter((card) => isWild(card, handLevel));
  const natural = hand.filter((card) => !isWild(card, handLevel));
  const byRank = new Map<Rank, CardCode[]>();
  for (const code of natural) {
    if (code === 'SJ' || code === 'BJ') continue;
    const rank = code.slice(0, -1) as Rank;
    const list = byRank.get(rank) ?? [];
    list.push(code);
    byRank.set(rank, list);
  }
  const found = new Map<string, PlayCandidate>();

  const add = (picked: Picked): void => {
    if (picked.physical.length === 0) return;
    const key = keyOf(picked.physical);
    const combo = classifyConcrete(picked.concrete);
    if (!combo) return;
    combo.cards = [...picked.physical];
    const existing = found.get(key);
    if (!existing || compareForLead(combo, existing.combo, handLevel) > 0) {
      found.set(key, { cards: [...picked.physical], combo });
    }
  };

  const naturalConcrete = (code: CardCode): ConcreteCard => {
    if (code === 'SJ' || code === 'BJ') return { rank: code, suit: null, code };
    return { rank: code.slice(0, -1) as Rank, suit: code.slice(-1) as Suit, code };
  };

  const wildConcrete = (rank: Rank, suit: Suit): ConcreteCard => ({
    rank,
    suit,
    code: `${rank}${suit}`,
  });

  // parts: rank and how many cards of it. Wilds may fill any missing cards.
  const addPattern = (parts: { rank: Rank; count: number; suit?: Suit }[]): void => {
    const rec = (index: number, wildStart: number, physical: CardCode[], concrete: ConcreteCard[]): void => {
      if (index === parts.length) {
        add({ physical: [...physical], concrete: [...concrete] });
        return;
      }
      const part = parts[index];
      let available = byRank.get(part.rank) ?? [];
      if (part.suit) available = available.filter((code) => code.endsWith(part.suit!));
      for (let n = 0; n <= part.count; n++) {
        const w = part.count - n;
        if (n > available.length || wildStart + w > wilds.length) continue;
        const chosenNaturals = available.slice(0, n);
        const chosenWilds = wilds.slice(wildStart, wildStart + w);
        if (chosenNaturals.length !== n || chosenWilds.length !== w) continue;
        const nextPhysical = [...physical, ...chosenNaturals, ...chosenWilds];
        const nextConcrete = [
          ...concrete,
          ...chosenNaturals.map(naturalConcrete),
          ...chosenWilds.map(() => wildConcrete(part.rank, part.suit ?? 'S')),
        ];
        rec(index + 1, wildStart + w, nextPhysical, nextConcrete);
      }
    };
    rec(0, 0, [], []);
  };

  // Singles.
  for (const code of hand) add({ physical: [code], concrete: [naturalConcrete(code)] });

  // Joker pairs and the four jokers bomb.
  const small = natural.filter((c) => c === 'SJ');
  const big = natural.filter((c) => c === 'BJ');
  if (small.length >= 2) add({ physical: ['SJ', 'SJ'], concrete: [naturalConcrete('SJ'), naturalConcrete('SJ')] });
  if (big.length >= 2) add({ physical: ['BJ', 'BJ'], concrete: [naturalConcrete('BJ'), naturalConcrete('BJ')] });
  if (small.length >= 2 && big.length >= 2) {
    add({
      physical: ['SJ', 'SJ', 'BJ', 'BJ'],
      concrete: [naturalConcrete('SJ'), naturalConcrete('SJ'), naturalConcrete('BJ'), naturalConcrete('BJ')],
    });
  }

  // Pairs, triples and bombs of each rank.
  for (const rank of RANKS) {
    addPattern([{ rank, count: 2 }]);
    addPattern([{ rank, count: 3 }]);
    const available = (byRank.get(rank) ?? []).length;
    const total = available + wilds.length;
    for (let size = 4; size <= Math.min(10, total); size++) {
      addPattern([{ rank, count: size }]);
    }
  }

  // Full houses.
  for (const triple of RANKS) {
    for (const pair of RANKS) {
      if (triple === pair) continue;
      addPattern([
        { rank: triple, count: 3 },
        { rank: pair, count: 2 },
      ]);
    }
  }

  // Straights, three consecutive pairs and two consecutive triples.
  for (const sequence of STRAIGHTS) addPattern(sequence.map((rank) => ({ rank, count: 1 })));
  for (const sequence of THREE_PAIRS) addPattern(sequence.map((rank) => ({ rank, count: 2 })));
  for (const sequence of TWO_TRIPLES) addPattern(sequence.map((rank) => ({ rank, count: 3 })));

  // Straight flushes, so wilds can supply a missing suited card.
  for (const suit of ['S', 'H', 'C', 'D'] as Suit[]) {
    for (const sequence of STRAIGHTS) {
      addPattern(sequence.map((rank) => ({ rank, count: 1, suit })));
    }
  }

  return [...found.values()];
}

function primaryValue(combo: Combination, handLevel: Rank): number {
  if (combo.type === 'straight' || combo.type === 'threePairs' || combo.type === 'twoTriples' || combo.type === 'straightFlush') {
    return combo.high ?? 0;
  }
  if (combo.type === 'fourJokers') return 99;
  return rankValue(combo.rank!, handLevel);
}

function betterLead(a: PlayCandidate, b: PlayCandidate, handLevel: Rank): PlayCandidate {
  if (a.cards.length !== b.cards.length) return a.cards.length > b.cards.length ? a : b;
  const aSpecial = specialTier(a.combo) >= 0;
  const bSpecial = specialTier(b.combo) >= 0;
  if (aSpecial !== bSpecial) return aSpecial ? b : a;
  const aWilds = wildCount(a.cards, handLevel);
  const bWilds = wildCount(b.cards, handLevel);
  if (aWilds !== bWilds) return aWilds < bWilds ? a : b;
  return compareForLead(a.combo, b.combo, handLevel) <= 0 ? a : b;
}

export function allowedTribute(hand: CardCode[], handLevel: Rank): CardCode[] {
  const candidates = hand.filter((code) => {
    if (code === 'SJ' || code === 'BJ') return true;
    return !(code.endsWith('H') && code.slice(0, -1) === handLevel);
  });
  if (candidates.length === 0) return [];
  let best = -1;
  for (const code of candidates) best = Math.max(best, rankValue(cardRankOf(code), handLevel));
  return candidates.filter((code) => rankValue(cardRankOf(code), handLevel) === best);
}

export function allowedReturn(hand: CardCode[], handLevel: Rank): CardCode[] {
  const low = hand.filter((code) => {
    if (code === 'SJ' || code === 'BJ') return false;
    const rank = code.slice(0, -1) as Rank;
    const value = rank === 'A' ? 14 : rank === 'K' ? 13 : rank === 'Q' ? 12 : rank === 'J' ? 11 : Number(rank);
    return value >= 2 && value <= 10;
  });
  if (low.length > 0) return low;
  if (hand.length === 0) return [];
  let lowest = Infinity;
  for (const code of hand) lowest = Math.min(lowest, rankValue(cardRankOf(code), handLevel));
  return hand.filter((code) => rankValue(cardRankOf(code), handLevel) === lowest);
}

function cardRankOf(code: CardCode): Rank | 'SJ' | 'BJ' {
  if (code === 'SJ' || code === 'BJ') return code;
  return code.slice(0, -1) as Rank;
}

export function chooseLead(hand: CardCode[], handLevel: Rank): PlayCandidate | null {
  const plays = legalPlays(hand, handLevel);
  if (plays.length === 0) return null;
  let best = plays[0];
  for (const play of plays.slice(1)) best = betterLead(best, play, handLevel);
  return best;
}

export function chooseFollow(hand: CardCode[], handLevel: Rank, top: Combination): PlayCandidate | null {
  const plays = legalPlays(hand, handLevel).filter((play) => beats(play.combo, top, handLevel));
  if (plays.length === 0) return null;
  let best = plays[0];
  for (const play of plays.slice(1)) {
    const aSpecial = specialTier(best.combo) >= 0;
    const bSpecial = specialTier(play.combo) >= 0;
    if (aSpecial !== bSpecial) {
      best = aSpecial ? play : best;
      continue;
    }
    if (specialTier(play.combo) !== specialTier(best.combo)) {
      best = specialTier(play.combo) < specialTier(best.combo) ? play : best;
      continue;
    }
    const aWilds = wildCount(best.cards, handLevel);
    const bWilds = wildCount(play.cards, handLevel);
    if (aWilds !== bWilds) {
      best = bWilds < aWilds ? play : best;
      continue;
    }
    if (primaryValue(play.combo, handLevel) < primaryValue(best.combo, handLevel)) best = play;
  }
  return best;
}

function specialBeats(play: Combination, top: Combination): boolean {
  const playTier = specialTier(play);
  const topTier = specialTier(top);
  if (playTier < 0) return false;
  if (topTier < 0) return true;
  if (playTier !== topTier) return playTier > topTier;
  return primaryValue(play, '2') > primaryValue(top, '2');
}