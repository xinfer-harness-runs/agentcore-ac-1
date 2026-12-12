export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;
export const SUITS = ['S', 'H', 'C', 'D'] as const;

export type Rank = (typeof RANKS)[number];
export type Suit = (typeof SUITS)[number];
export type Joker = 'small' | 'big';
export type CardCode = string;

export interface Card {
  code: CardCode;
  rank: Rank | null;
  suit: Suit | null;
  joker: Joker | null;
}

const rankSet = new Set<string>(RANKS);
const suitSet = new Set<string>(SUITS);

export function parseCard(code: string): Card | null {
  if (code === 'SJ') return { code, rank: null, suit: null, joker: 'small' };
  if (code === 'BJ') return { code, rank: null, suit: null, joker: 'big' };
  if (typeof code !== 'string' || code.length < 2 || code.length > 3) return null;
  const rank = code.slice(0, -1);
  const suit = code.slice(-1);
  if (!rankSet.has(rank) || !suitSet.has(suit)) return null;
  return { code, rank: rank as Rank, suit: suit as Suit, joker: null };
}

export function isJoker(code: CardCode): boolean {
  return code === 'SJ' || code === 'BJ';
}

export function isWild(code: CardCode, handLevel: Rank): boolean {
  const card = parseCard(code);
  return !!card && card.joker === null && card.rank === handLevel && card.suit === 'H';
}

/** Natural sequence value: 2..10, J=11, Q=12, K=13, A=14. */
export function naturalValue(rank: Rank): number {
  if (rank === 'A') return 14;
  if (rank === 'K') return 13;
  if (rank === 'Q') return 12;
  if (rank === 'J') return 11;
  return Number(rank);
}

/**
 * R2.1 order: the level rank leaves its natural place and sits above the ace,
 * then the small and big jokers.
 */
export function rankValue(rank: Rank | 'SJ' | 'BJ', handLevel: Rank): number {
  if (rank === 'BJ') return 14;
  if (rank === 'SJ') return 13;
  if (rank === handLevel) return 12;
  let value = 0;
  for (const r of RANKS) {
    if (r === handLevel) continue;
    if (r === rank) return value;
    value++;
  }
  throw new Error(`unknown rank ${rank}`);
}

export function createDeck(): CardCode[] {
  const deck: CardCode[] = [];
  for (let copy = 0; copy < 2; copy++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) deck.push(`${rank}${suit}`);
    }
    deck.push('SJ', 'BJ');
  }
  return deck;
}

export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** Card i goes to seat i mod 4, so each seat gets 27 cards. */
export function deal(deck: CardCode[]): CardCode[][] {
  if (deck.length !== 108) throw new Error('a deal needs 108 cards');
  const hands: CardCode[][] = [[], [], [], []];
  for (let i = 0; i < deck.length; i++) hands[i % 4].push(deck[i]);
  return hands;
}

export function cardRank(code: CardCode): Rank | 'SJ' | 'BJ' {
  if (code === 'SJ' || code === 'BJ') return code;
  return parseCard(code)!.rank!;
}

export function sortCards(cards: CardCode[], handLevel: Rank): CardCode[] {
  return [...cards].sort((a, b) => {
    const ra = cardRank(a);
    const rb = cardRank(b);
    const diff = rankValue(ra, handLevel) - rankValue(rb, handLevel);
    if (diff !== 0) return diff;
    return a.localeCompare(b);
  });
}

export function countCards(cards: CardCode[]): Map<CardCode, number> {
  const counts = new Map<CardCode, number>();
  for (const card of cards) counts.set(card, (counts.get(card) ?? 0) + 1);
  return counts;
}