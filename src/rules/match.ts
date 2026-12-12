import { countCards, createDeck, rankValue, shuffle } from './cards.js';
import type { CardCode, Rank } from './cards.js';
import { recognize, resolvePlay, specialTier } from './combinations.js';
import type { Combination } from './combinations.js';

export type Phase = 'waiting' | 'tribute' | 'returnTribute' | 'play' | 'handOver' | 'matchOver';
export type Team = 0 | 1;

export interface TributeExchange {
  from: number;
  to: number;
  card: CardCode;
  returned: CardCode | null;
}

export interface TributeInfo {
  givers: number[];
  refused: boolean;
  exchanges: TributeExchange[];
}

export interface TrickTop {
  seat: number;
  cards: CardCode[];
}

export interface Trick {
  leader: number;
  top: TrickTop | null;
}

export type LastPlay = { cards: CardCode[] } | 'pass' | null;

export interface MatchConfig {
  levels?: [Rank, Rank];
  levelTeam?: Team;
  firstLeader?: number;
  random?: () => number;
}

export interface SeatState {
  hand: CardCode[];
  phase: Phase;
  pending: number[];
  turn: number | null;
  levels: [Rank, Rank];
  handLevel: Rank | null;
  trick: Trick | null;
  lastPlays: LastPlay[];
  finished: number[];
  cardsLeft: number[];
  winner: Team | null;
  lastFinished: number[] | null;
  tribute: TributeInfo | null;
  firstPlayDone: boolean;
  topInfo: Combination | null;
}

/** Everything a match needs to continue after a restart (R14, R46). */
export interface MatchSnapshot {
  levels: [Rank, Rank];
  levelTeam: Team;
  firstLeader?: number;
  handLevel: Rank | null;
  phase: Phase;
  hands: CardCode[][];
  finished: number[];
  winner: Team | null;
  lastFinished: number[] | null;
  tribute: TributeInfo | null;
  trick: Trick | null;
  lastPlays: LastPlay[];
  pending: number[];
  turn: number | null;
  handNumber: number;
  nextHandLevel: Rank | null;
  firstPlayDone: boolean;
  topCombo: Combination | null;
  passedSincePlay: number[];
  tributeSubmissions: [number, CardCode][];
  returnTargets: [number, number][];
  tributeLeader: number | null;
}

const LEVEL_ORDER: Rank[] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export class RuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleError';
  }
}

function partner(seat: number): number {
  return (seat + 2) % 4;
}

function teamOf(seat: number): Team {
  return (seat % 2) as Team;
}

function removeCards(hand: CardCode[], cards: CardCode[]): void {
  for (const card of cards) {
    const index = hand.indexOf(card);
    if (index < 0) throw new RuleError(`card not held: ${card}`);
    hand.splice(index, 1);
  }
}

function hasCards(hand: CardCode[], cards: CardCode[]): boolean {
  const held = countCards(hand);
  const needed = countCards(cards);
  for (const [card, count] of needed) {
    if ((held.get(card) ?? 0) < count) return false;
  }
  return true;
}

export function advanceLevel(level: Rank, steps: number): Rank {
  const index = LEVEL_ORDER.indexOf(level);
  return LEVEL_ORDER[Math.min(LEVEL_ORDER.length - 1, index + steps)];
}

export class Match {
  levels: [Rank, Rank];
  handLevel: Rank | null = null;
  phase: Phase = 'waiting';
  hands: CardCode[][] = [[], [], [], []];
  finished: number[] = [];
  winner: Team | null = null;
  lastFinished: number[] | null = null;
  tribute: TributeInfo | null = null;
  trick: Trick | null = null;
  lastPlays: LastPlay[] = [null, null, null, null];
  pending: number[] = [];
  turn: number | null = null;
  handNumber = 0;
  nextHandLevel: Rank | null = null;
  firstPlayDone = false;

  private readonly config: MatchConfig;
  private topCombo: Combination | null = null;
  private passedSincePlay = new Set<number>();
  private tributeSubmissions = new Map<number, CardCode>();
  private returnTargets = new Map<number, number>();
  private tributeLeader: number | null = null;

  constructor(config: MatchConfig = {}) {
    this.config = config;
    this.levels = config.levels ? [...config.levels] : ['2', '2'];
  }

  get levelTeam(): Team {
    return this.config.levelTeam ?? 0;
  }

  startHand(deck?: CardCode[], firstLeader?: number): void {
    if (this.phase === 'play' || this.phase === 'tribute' || this.phase === 'returnTribute') {
      throw new RuleError('a hand is already in progress');
    }
    if (this.phase === 'matchOver') throw new RuleError('the match is over');
    if (deck && deck.length !== 108) throw new RuleError('a deal needs 108 cards');
    const previousFinished = this.handNumber > 0 ? [...this.finished] : null;
    this.handNumber++;
    this.finished = [];
    this.winner = null;
    this.firstPlayDone = false;
    this.tribute = null;
    this.trick = null;
    this.topCombo = null;
    this.lastPlays = [null, null, null, null];
    this.passedSincePlay.clear();
    this.tributeSubmissions.clear();
    this.returnTargets.clear();
    this.tributeLeader = null;

    const cards = deck ? [...deck] : shuffle(createDeck());
    const hands: CardCode[][] = [[], [], [], []];
    for (let i = 0; i < 108; i++) hands[i % 4].push(cards[i]);
    this.hands = hands;

    if (this.handNumber === 1) {
      this.handLevel = this.levels[this.levelTeam];
      this.lastFinished = null;
      const chosen = firstLeader ?? this.config.firstLeader ?? Math.floor((this.config.random ?? Math.random)() * 4);
      this.phase = 'play';
      this.setLeader(chosen);
      return;
    }

    this.handLevel = this.nextHandLevel ?? this.levels[this.levelTeam];
    this.lastFinished = previousFinished;
    this.beginTribute();
  }

  private beginTribute(): void {
    const previous = this.lastFinished!;
    const first = previous[0];
    const second = previous[1];
    let givers: number[];
    if (teamOf(first) === teamOf(second)) {
      const losingTeam = (1 - teamOf(first)) as Team;
      givers = [0, 1, 2, 3].filter((seat) => teamOf(seat) === losingTeam);
    } else {
      givers = [previous[3]];
    }
    givers.sort((a, b) => a - b);
    const refused = this.giversHoldBothBigJokers(givers);
    this.tribute = { givers, refused, exchanges: [] };
    this.pending = [];
    this.turn = null;
    if (refused) {
      this.phase = 'play';
      this.setLeader(first);
      return;
    }
    this.phase = 'tribute';
    this.pending = [...givers];
  }

  private giversHoldBothBigJokers(givers: number[]): boolean {
    let count = 0;
    for (const seat of givers) count += this.hands[seat].filter((c) => c === 'BJ').length;
    return count >= 2;
  }

  private setLeader(seat: number): void {
    this.trick = { leader: seat, top: null };
    this.topCombo = null;
    this.turn = seat;
    this.pending = [seat];
    this.lastPlays = [null, null, null, null];
    this.passedSincePlay.clear();
  }

  allowedTributeCards(seat: number): CardCode[] {
    if (this.phase !== 'tribute' || !this.pending.includes(seat)) return [];
    const hand = this.hands[seat];
    const candidates = hand.filter((code) => {
      if (code === 'SJ' || code === 'BJ') return true;
      return !(code.endsWith('H') && code.slice(0, -1) === this.handLevel);
    });
    if (candidates.length === 0) return [];
    let best = -1;
    for (const code of candidates) {
      const rank = code === 'SJ' || code === 'BJ' ? code : (code.slice(0, -1) as Rank);
      best = Math.max(best, rankValue(rank, this.handLevel!));
    }
    return candidates.filter((code) => {
      const rank = code === 'SJ' || code === 'BJ' ? code : (code.slice(0, -1) as Rank);
      return rankValue(rank, this.handLevel!) === best;
    });
  }

  giveTribute(seat: number, card: CardCode): void {
    if (this.phase !== 'tribute' || !this.pending.includes(seat)) throw new RuleError('not your tribute');
    if (!this.hands[seat].includes(card)) throw new RuleError('card not held');
    if (!this.allowedTributeCards(seat).includes(card)) throw new RuleError('tribute card not allowed');
    removeCards(this.hands[seat], [card]);
    this.tributeSubmissions.set(seat, card);
    this.pending = this.pending.filter((s) => s !== seat);
    if (this.pending.length > 0) return;

    const first = this.lastFinished![0];
    const second = this.lastFinished![1];
    if (this.tribute!.givers.length === 1) {
      const from = this.tribute!.givers[0];
      this.tribute!.exchanges = [{ from, to: first, card, returned: null }];
      this.hands[first].push(card);
      this.returnTargets.set(first, from);
      this.pending = [first];
    } else {
      const [g1, g2] = this.tribute!.givers;
      const card1 = this.tributeSubmissions.get(g1)!;
      const card2 = this.tributeSubmissions.get(g2)!;
      const value1 = rankValue(cardRankOf(card1), this.handLevel!);
      const value2 = rankValue(cardRankOf(card2), this.handLevel!);
      let highGiver: number;
      let lowGiver: number;
      if (value1 > value2) {
        highGiver = g1;
        lowGiver = g2;
      } else if (value2 > value1) {
        highGiver = g2;
        lowGiver = g1;
      } else {
        // R7.2: the first finisher gets the card of the giver next after them.
        const next = nextSeatAmong(first, this.tribute!.givers);
        highGiver = next;
        lowGiver = next === g1 ? g2 : g1;
      }
      const highCard = this.tributeSubmissions.get(highGiver)!;
      const lowCard = this.tributeSubmissions.get(lowGiver)!;
      this.tribute!.exchanges = [
        { from: highGiver, to: first, card: highCard, returned: null },
        { from: lowGiver, to: second, card: lowCard, returned: null },
      ];
      this.hands[first].push(highCard);
      this.hands[second].push(lowCard);
      this.returnTargets.set(first, highGiver);
      this.returnTargets.set(second, lowGiver);
      this.pending = [first, second].sort((a, b) => a - b);
      this.tributeLeader = value1 === value2 ? nextSeatAmong(first, this.tribute!.givers) : value1 > value2 ? g1 : g2;
    }
    if (this.tribute!.givers.length === 1) this.tributeLeader = this.tribute!.givers[0];
    this.phase = 'returnTribute';
  }

  allowedReturnCards(seat: number): CardCode[] {
    if (this.phase !== 'returnTribute' || !this.pending.includes(seat)) return [];
    const hand = this.hands[seat];
    const low = hand.filter((code) => {
      if (code === 'SJ' || code === 'BJ') return false;
      const rank = code.slice(0, -1) as Rank;
      return naturalRankNumber(rank) >= 2 && naturalRankNumber(rank) <= 10;
    });
    if (low.length > 0) return low;
    if (hand.length === 0) return [];
    let lowest = Infinity;
    for (const code of hand) lowest = Math.min(lowest, rankValue(cardRankOf(code), this.handLevel!));
    return hand.filter((code) => rankValue(cardRankOf(code), this.handLevel!) === lowest);
  }

  returnTribute(seat: number, card: CardCode): void {
    if (this.phase !== 'returnTribute' || !this.pending.includes(seat)) throw new RuleError('not your return');
    if (!this.hands[seat].includes(card)) throw new RuleError('card not held');
    if (!this.allowedReturnCards(seat).includes(card)) throw new RuleError('return card not allowed');
    removeCards(this.hands[seat], [card]);
    const exchange = this.tribute!.exchanges.find((entry) => entry.to === seat)!;
    exchange.returned = card;
    const target = this.returnTargets.get(seat)!;
    this.hands[target].push(card);
    this.pending = this.pending.filter((s) => s !== seat);
    if (this.pending.length > 0) return;
    this.phase = 'play';
    this.setLeader(this.tributeLeader!);
  }

  autoTribute(seat: number): CardCode {
    const allowed = this.allowedTributeCards(seat);
    if (allowed.length === 0) throw new RuleError('no tribute card');
    this.giveTribute(seat, allowed[0]);
    return allowed[0];
  }

  autoReturn(seat: number): CardCode {
    const allowed = this.allowedReturnCards(seat);
    if (allowed.length === 0) throw new RuleError('no return card');
    let chosen = allowed[0];
    let best = Infinity;
    for (const code of allowed) {
      const value = rankValue(cardRankOf(code), this.handLevel!);
      if (value < best) {
        best = value;
        chosen = code;
      }
    }
    this.returnTribute(seat, chosen);
    return chosen;
  }

  playCards(seat: number, cards: CardCode[]): Combination {
    if (this.phase !== 'play' || this.turn !== seat) throw new RuleError('not your turn');
    if (cards.length === 0) throw new RuleError('no cards');
    if (!hasCards(this.hands[seat], cards)) throw new RuleError('cards not held');
    const combo = this.trick?.top
      ? resolvePlay(cards, this.handLevel!, this.topCombo)
      : resolvePlay(cards, this.handLevel!, null);
    if (!combo) throw new RuleError('illegal combination or play');
    removeCards(this.hands[seat], cards);
    this.trick!.top = { seat, cards: [...cards] };
    this.topCombo = combo;
    this.lastPlays[seat] = { cards: [...cards] };
    this.passedSincePlay.clear();
    this.firstPlayDone = true;

    if (this.hands[seat].length === 0) {
      this.finished.push(seat);
      if (this.isHandOver()) {
        this.endHand();
        return combo;
      }
    }
    this.advanceTurn(seat);
    return combo;
  }

  pass(seat: number): void {
    if (this.phase !== 'play' || this.turn !== seat) throw new RuleError('not your turn');
    if (!this.trick?.top) throw new RuleError('the leader cannot pass');
    this.lastPlays[seat] = 'pass';
    this.passedSincePlay.add(seat);
    if (this.trickEnds()) {
      this.endTrick();
      return;
    }
    this.advanceTurn(seat);
  }

  private trickEnds(): boolean {
    const topSeat = this.trick!.top!.seat;
    const others = this.activeSeats().filter((seat) => seat !== topSeat);
    return others.every((seat) => this.passedSincePlay.has(seat));
  }

  private endTrick(): void {
    const lastSeat = this.trick!.top!.seat;
    this.trick = null;
    this.topCombo = null;
    this.lastPlays = [null, null, null, null];
    this.passedSincePlay.clear();
    let leader = lastSeat;
    if (this.hands[lastSeat].length === 0) {
      leader = partner(lastSeat);
      if (this.hands[leader].length === 0) {
        this.endHand();
        return;
      }
    }
    this.setLeader(leader);
  }

  private activeSeats(): number[] {
    return [0, 1, 2, 3].filter((seat) => this.hands[seat].length > 0);
  }

  private advanceTurn(from: number): void {
    let next = (from + 1) % 4;
    for (let i = 0; i < 4 && this.hands[next].length === 0; i++) next = (next + 1) % 4;
    this.turn = next;
    this.pending = [next];
  }

  private isHandOver(): boolean {
    return this.finished.some((seat) => this.finished.includes(partner(seat)));
  }

  private endHand(): void {
    const last = this.finished[this.finished.length - 1];
    for (let i = 1; i <= 4; i++) {
      const seat = (last + i) % 4;
      if (!this.finished.includes(seat)) this.finished.push(seat);
    }
    const first = this.finished[0];
    const firstTeam = teamOf(first);
    const partnerPosition = this.finished.indexOf(partner(first));
    const steps = partnerPosition === 1 ? 3 : partnerPosition === 2 ? 2 : 1;
    const previousLevel = this.levels[firstTeam];
    const won =
      this.handLevel === 'A' &&
      previousLevel === 'A' &&
      (partnerPosition === 1 || partnerPosition === 2);
    this.levels[firstTeam] = advanceLevel(previousLevel, steps);
    this.nextHandLevel = this.levels[firstTeam];
    this.pending = [];
    this.turn = null;
    this.lastFinished = null;
    this.tribute = null;
    if (won) {
      this.winner = firstTeam;
      this.phase = 'matchOver';
    } else {
      this.phase = 'handOver';
    }
  }

  toJSON(): MatchSnapshot {
    return {
      levels: [...this.levels],
      levelTeam: this.levelTeam,
      firstLeader: this.config.firstLeader,
      handLevel: this.handLevel,
      phase: this.phase,
      hands: this.hands.map((hand) => [...hand]),
      finished: [...this.finished],
      winner: this.winner,
      lastFinished: this.lastFinished ? [...this.lastFinished] : null,
      tribute: this.tribute
        ? {
            givers: [...this.tribute.givers],
            refused: this.tribute.refused,
            exchanges: this.tribute.exchanges.map((exchange) => ({ ...exchange })),
          }
        : null,
      trick: this.trick
        ? {
            leader: this.trick.leader,
            top: this.trick.top ? { seat: this.trick.top.seat, cards: [...this.trick.top.cards] } : null,
          }
        : null,
      lastPlays: this.lastPlays.map((play) =>
        play && play !== 'pass' ? { cards: [...play.cards] } : play,
      ),
      pending: [...this.pending],
      turn: this.turn,
      handNumber: this.handNumber,
      nextHandLevel: this.nextHandLevel,
      firstPlayDone: this.firstPlayDone,
      topCombo: this.topCombo ? { ...this.topCombo, cards: [...this.topCombo.cards] } : null,
      passedSincePlay: [...this.passedSincePlay],
      tributeSubmissions: [...this.tributeSubmissions.entries()],
      returnTargets: [...this.returnTargets.entries()],
      tributeLeader: this.tributeLeader,
    };
  }

  static fromJSON(snapshot: MatchSnapshot): Match {
    const match = new Match({
      levels: [snapshot.levels[0], snapshot.levels[1]],
      levelTeam: snapshot.levelTeam,
      firstLeader: snapshot.firstLeader,
    });
    match.handLevel = snapshot.handLevel;
    match.phase = snapshot.phase;
    match.hands = snapshot.hands.map((hand) => [...hand]);
    match.finished = [...snapshot.finished];
    match.winner = snapshot.winner;
    match.lastFinished = snapshot.lastFinished ? [...snapshot.lastFinished] : null;
    match.tribute = snapshot.tribute
      ? {
          givers: [...snapshot.tribute.givers],
          refused: snapshot.tribute.refused,
          exchanges: snapshot.tribute.exchanges.map((exchange) => ({ ...exchange })),
        }
      : null;
    match.trick = snapshot.trick
      ? {
          leader: snapshot.trick.leader,
          top: snapshot.trick.top ? { seat: snapshot.trick.top.seat, cards: [...snapshot.trick.top.cards] } : null,
        }
      : null;
    match.lastPlays = snapshot.lastPlays.map((play) =>
      play && play !== 'pass' ? { cards: [...play.cards] } : play,
    );
    match.pending = [...snapshot.pending];
    match.turn = snapshot.turn;
    match.handNumber = snapshot.handNumber;
    match.nextHandLevel = snapshot.nextHandLevel;
    match.firstPlayDone = snapshot.firstPlayDone;
    match.topCombo = snapshot.topCombo
      ? { ...snapshot.topCombo, cards: [...snapshot.topCombo.cards] }
      : null;
    match.passedSincePlay = new Set(snapshot.passedSincePlay);
    match.tributeSubmissions = new Map(snapshot.tributeSubmissions);
    match.returnTargets = new Map(snapshot.returnTargets);
    match.tributeLeader = snapshot.tributeLeader;
    return match;
  }

  stateFor(seat: number): SeatState {
    return {
      hand: [...this.hands[seat]],
      phase: this.phase,
      pending: [...this.pending],
      turn: this.turn,
      levels: [...this.levels],
      handLevel: this.handLevel,
      trick: this.trick
        ? { leader: this.trick.leader, top: this.trick.top ? { seat: this.trick.top.seat, cards: [...this.trick.top.cards] } : null }
        : null,
      lastPlays: this.lastPlays.map((play) => (play && play !== 'pass' ? { cards: [...play.cards] } : play)),
      finished: [...this.finished],
      cardsLeft: this.hands.map((hand) => hand.length),
      winner: this.winner,
      lastFinished: this.lastFinished ? [...this.lastFinished] : null,
      tribute: this.tribute
        ? {
            givers: [...this.tribute.givers],
            refused: this.tribute.refused,
            exchanges: this.tribute.exchanges.map((exchange) => ({ ...exchange })),
          }
        : null,
      firstPlayDone: this.firstPlayDone,
      topInfo: this.topCombo ? { ...this.topCombo, cards: [...this.topCombo.cards] } : null,
    };
  }
}

function cardRankOf(code: CardCode): Rank | 'SJ' | 'BJ' {
  if (code === 'SJ' || code === 'BJ') return code;
  return code.slice(0, -1) as Rank;
}

function naturalRankNumber(rank: Rank): number {
  if (rank === 'A') return 14;
  if (rank === 'K') return 13;
  if (rank === 'Q') return 12;
  if (rank === 'J') return 11;
  return Number(rank);
}

function nextSeatAmong(from: number, seats: number[]): number {
  for (let i = 1; i <= 4; i++) {
    const seat = (from + i) % 4;
    if (seats.includes(seat)) return seat;
  }
  return seats[0];
}

export { advanceLevel as advanceLevelForTest };