import { countCards, createDeck, parseCard, rankValue, shuffle } from '../rules/cards.js';
import type { CardCode, Rank } from '../rules/cards.js';
import { allowedReturn, allowedTribute, chooseFollow, chooseLead } from '../rules/legal.js';
import { Match } from '../rules/match.js';
import type { SeatState } from '../rules/match.js';
import type { Combination } from '../rules/combinations.js';
import { recognize } from '../rules/combinations.js';
import type { SeatConfig, TableSettings } from './store.js';
import { createModel } from './ai.js';
import type { AiAnswer, AiRequest } from './ai.js';

export interface SeatTransport {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TimeoutInfo {
  seat: number;
  action: 'pass' | 'tribute' | 'returnTribute' | 'wait';
}

export interface TableStateMessage extends SeatState {
  type: 'state';
  tableId: string;
  matchId: string;
  seat: number;
  timeout: TimeoutInfo | null;
  timeLeft: Record<string, number>;
  clockSeconds: number;
  names: string[];
  handNumber: number;
}

const BOT_NAMES = ['bot', 'bot', 'bot', 'bot'];

export class Table {
  readonly id: string;
  readonly matchId: string;
  readonly seats: SeatConfig[];
  readonly settings: TableSettings;
  readonly match: Match;
  readonly test: boolean;
  readonly isPrivate: boolean;
  readonly creatorId: string | null;
  nextDeck: CardCode[] | null;
  private readonly onChange?: (table: Table) => Promise<void>;

  timeout: TimeoutInfo | null = null;
  private connections = new Map<number, SeatTransport>();
  private deadlines = new Map<number, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private autoDealTimer: ReturnType<typeof setTimeout> | null = null;
  private botTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private closed = false;
  private actionQueue: Promise<void> = Promise.resolve();

  constructor(options: {
    id: string;
    matchId: string;
    seats: SeatConfig[];
    settings: TableSettings;
    match: Match;
    test: boolean;
    nextDeck?: CardCode[] | null;
    isPrivate?: boolean;
    creatorId?: string | null;
    timeout?: { seat: number; action: string } | null;
    onChange?: (table: Table) => Promise<void>;
  }) {
    this.id = options.id;
    this.matchId = options.matchId;
    this.seats = options.seats;
    this.settings = options.settings;
    this.match = options.match;
    this.test = options.test;
    this.isPrivate = options.isPrivate ?? false;
    this.creatorId = options.creatorId ?? null;
    this.nextDeck = options.nextDeck ?? null;
    this.timeout = (options.timeout as TimeoutInfo | null) ?? null;
    this.onChange = options.onChange;
    for (let seat = 0; seat < 4; seat++) {
      if (this.seats[seat].kind === 'bot' || this.seats[seat].kind === 'model') this.attachBot(seat);
    }
  }

  get names(): string[] {
    return this.seats.map((seat) => seat.name);
  }

  private enqueue(action: () => void | Promise<void>): Promise<void> {
    const run = this.actionQueue.then(action, action);
    this.actionQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async commit(): Promise<void> {
    try {
      if (this.onChange) await this.onChange(this);
    } finally {
      this.broadcast();
    }
  }

  startFirstHand(deck?: CardCode[], firstLeader?: number): Promise<void> {
    return this.enqueue(async () => {
      this.match.startHand(deck, firstLeader);
      this.timeout = null;
      this.deadlines.clear();
      this.syncClock();
      await this.commit();
      this.maybeScheduleAutoDeal();
    });
  }

  startNextHand(): Promise<void> {
    return this.enqueue(async () => {
      if (this.match.phase !== 'handOver' && this.match.phase !== 'waiting') {
        throw new Error('the next hand cannot be dealt now');
      }
      const deck = this.nextDeck ?? shuffle(createDeck());
      this.nextDeck = null;
      this.match.startHand(deck);
      this.timeout = null;
      this.deadlines.clear();
      this.syncClock();
      await this.commit();
      this.maybeScheduleAutoDeal();
    });
  }

  /** A restored table gets a full turn and resumes clocks and automatic deals. */
  resume(): void {
    // R46: the seat whose turn it is gets a full turn after a restart. A
    // leader that had been left waiting gets one too; other timeout notices
    // remain until the next accepted seat message.
    if (this.timeout?.action === 'wait') this.timeout = null;
    this.deadlines.clear();
    this.syncClock();
    this.maybeScheduleAutoDeal();
    this.broadcast();
  }

  attach(seat: number, transport: SeatTransport): void {
    const old = this.connections.get(seat);
    if (old && old !== transport) {
      try {
        old.close(4001, 'replaced');
      } catch {
        // ignore
      }
    }
    this.connections.set(seat, transport);
    this.sendState(seat);
  }

  detach(seat: number, transport: SeatTransport): void {
    if (this.connections.get(seat) === transport) this.connections.delete(seat);
  }

  setSeat(seat: number, config: SeatConfig): void {
    this.seats[seat] = config;
    if (config.kind === 'bot' || config.kind === 'model') {
      this.attachBot(seat);
      this.broadcast();
    }
  }

  private attachBot(seat: number): void {
    const transport: SeatTransport = {
      send: (data) => this.onBotState(seat, JSON.parse(data) as TableStateMessage),
      close: () => undefined,
    };
    this.connections.set(seat, transport);
  }

  private onBotState(seat: number, state: TableStateMessage): void {
    if (this.closed) return;
    const existing = this.botTimers.get(seat);
    if (existing) clearTimeout(existing);
    this.botTimers.delete(seat);
    if (state.phase === 'waiting' || state.phase === 'handOver' || state.phase === 'matchOver') return;
    const needed =
      (state.phase === 'play' && state.turn === seat) ||
      ((state.phase === 'tribute' || state.phase === 'returnTribute') && state.pending.includes(seat));
    if (!needed) return;
    const seconds = state.timeLeft?.[seat] ?? this.settings.clockSeconds;
    const delay = Math.max(0, Math.min(this.settings.botDelayMs, seconds * 1000 - 100));
    this.botTimers.set(
      seat,
      setTimeout(() => {
        this.botTimers.delete(seat);
        this.actBot(seat);
      }, delay),
    );
  }

  private actBot(seat: number): void {
    if (this.closed) return;
    if (this.seats[seat].kind === 'model') {
      void this.actModel(seat);
      return;
    }
    const state = this.stateFor(seat);
    if (state.phase === 'play' && state.turn === seat) {
      if (!state.trick?.top) {
        const lead = chooseLead(state.hand, state.handLevel!);
        if (lead) this.handleMessage(seat, JSON.stringify({ type: 'play', cards: lead.cards }));
      } else {
        const topInfo =
          state.topInfo ??
          (state.trick.top ? recognize(state.trick.top.cards, state.handLevel!) : null);
        const follow = topInfo ? chooseFollow(state.hand, state.handLevel!, topInfo) : null;
        if (follow) this.handleMessage(seat, JSON.stringify({ type: 'play', cards: follow.cards }));
        else this.handleMessage(seat, JSON.stringify({ type: 'pass' }));
      }
      return;
    }
    if (state.phase === 'tribute' && state.pending.includes(seat)) {
      const allowed = allowedTribute(state.hand, state.handLevel!);
      if (allowed.length > 0) this.handleMessage(seat, JSON.stringify({ type: 'tribute', card: allowed[0] }));
      return;
    }
    if (state.phase === 'returnTribute' && state.pending.includes(seat)) {
      const allowed = allowedReturn(state.hand, state.handLevel!);
      if (allowed.length > 0) {
        let chosen = allowed[0];
        let best = Infinity;
        for (const card of allowed) {
          const rank = card === 'SJ' || card === 'BJ' ? card : card.slice(0, -1);
          const value = rankValue(rank as never, state.handLevel!);
          if (value < best) {
            best = value;
            chosen = card;
          }
        }
        this.handleMessage(seat, JSON.stringify({ type: 'returnTribute', card: chosen }));
      }
    }
  }

  private needsAction(seat: number, state: TableStateMessage): boolean {
    return (
      (state.phase === 'play' && state.turn === seat) ||
      ((state.phase === 'tribute' || state.phase === 'returnTribute') && state.pending.includes(seat))
    );
  }

  private async actModel(seat: number): Promise<void> {
    const state = this.stateFor(seat);
    if (!this.needsAction(seat, state)) return;
    const request: AiRequest = {
      seat,
      phase: state.phase as AiRequest['phase'],
      hand: state.hand,
      handLevel: state.handLevel!,
      trick: state.trick,
      topInfo: state.topInfo,
      pending: state.pending,
    };
    let answer: AiAnswer | null = null;
    try {
      answer = await createModel(this.settings.aiModel).answer(request);
    } catch {
      answer = null;
    }
    await this.enqueue(async () => {
      if (this.closed) return;
      const current = this.stateFor(seat);
      if (!this.needsAction(seat, current)) return;
      const deadline = this.deadlines.get(seat);
      const late = deadline !== undefined && deadline <= Date.now();
      if (late || !answer || !this.isLegalAnswer(seat, answer)) {
        if (this.handleTimeout(seat)) {
          this.syncClock();
          await this.commit();
          this.maybeScheduleAutoDeal();
        }
        return;
      }
      await this.processMessage(seat, JSON.stringify(answer));
    });
  }

  private isLegalAnswer(seat: number, answer: AiAnswer): boolean {
    const clone = Match.fromJSON(this.match.toJSON());
    try {
      if (answer.type === 'play') {
        if (answer.cards.length === 0) return false;
        clone.playCards(seat, answer.cards);
      } else if (answer.type === 'pass') {
        clone.pass(seat);
      } else if (answer.type === 'tribute') {
        clone.giveTribute(seat, answer.card);
      } else if (answer.type === 'returnTribute') {
        clone.returnTribute(seat, answer.card);
      }
      return true;
    } catch {
      return false;
    }
  }

  private sendState(seat: number): void {
    const transport = this.connections.get(seat);
    if (!transport) return;
    try {
      transport.send(JSON.stringify(this.stateFor(seat)));
    } catch {
      this.detach(seat, transport);
    }
  }

  broadcast(): void {
    for (const seat of [...this.connections.keys()]) this.sendState(seat);
  }

  stateFor(seat: number): TableStateMessage {
    const base = this.match.stateFor(seat);
    const timeLeft: Record<string, number> = {};
    for (const pending of base.pending) {
      if (this.timeout?.action === 'wait' && this.timeout.seat === pending) {
        timeLeft[pending] = 0;
      } else {
        const deadline = this.deadlines.get(pending);
        timeLeft[pending] = deadline === undefined ? 0 : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      }
    }
    return {
      type: 'state',
      tableId: this.id,
      matchId: this.matchId,
      seat,
      ...base,
      timeout: this.timeout ? { ...this.timeout } : null,
      timeLeft,
      clockSeconds: this.settings.clockSeconds,
      names: this.names,
      handNumber: this.match.handNumber,
    };
  }

  handleMessage(seat: number, raw: string): void {
    void this.enqueue(async () => {
      await this.processMessage(seat, raw);
    });
  }

  private async processMessage(seat: number, raw: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.sendError(seat, 'badMessage', 'message is not JSON');
      return;
    }
    if (!message || typeof message !== 'object' || typeof (message as { type?: unknown }).type !== 'string') {
      this.sendError(seat, 'badMessage', 'unknown message type');
      return;
    }
    const type = (message as { type: string }).type;
    if (type === 'play') {
      const cards = (message as { cards?: unknown }).cards;
      if (!Array.isArray(cards) || !cards.every((card) => typeof card === 'string')) {
        this.sendError(seat, 'badMessage', 'play needs cards');
        return;
      }
      if (this.match.phase !== 'play' || this.match.turn !== seat) {
        this.sendError(seat, 'notYourTurn', 'it is not your turn');
        return;
      }
      if (!this.cardsAreHeld(seat, cards as string[])) {
        this.sendError(seat, 'badCards', 'cards are not held');
        return;
      }
      try {
        this.match.playCards(seat, cards as string[]);
      } catch {
        this.sendError(seat, 'illegal', 'play is not legal');
        return;
      }
    } else if (type === 'pass') {
      if (this.match.phase !== 'play' || this.match.turn !== seat) {
        this.sendError(seat, 'notYourTurn', 'it is not your turn');
        return;
      }
      try {
        this.match.pass(seat);
      } catch {
        this.sendError(seat, 'illegal', 'the leader cannot pass');
        return;
      }
    } else if (type === 'tribute') {
      const card = (message as { card?: unknown }).card;
      if (typeof card !== 'string') {
        this.sendError(seat, 'badMessage', 'tribute needs a card');
        return;
      }
      if (this.match.phase !== 'tribute' || !this.match.pending.includes(seat)) {
        this.sendError(seat, 'notYourTurn', 'it is not your tribute');
        return;
      }
      if (!this.cardsAreHeld(seat, [card])) {
        this.sendError(seat, 'badCards', 'card is not held');
        return;
      }
      try {
        this.match.giveTribute(seat, card);
      } catch {
        this.sendError(seat, 'illegal', 'tribute card is not allowed');
        return;
      }
    } else if (type === 'returnTribute') {
      const card = (message as { card?: unknown }).card;
      if (typeof card !== 'string') {
        this.sendError(seat, 'badMessage', 'returnTribute needs a card');
        return;
      }
      if (this.match.phase !== 'returnTribute' || !this.match.pending.includes(seat)) {
        this.sendError(seat, 'notYourTurn', 'it is not your return');
        return;
      }
      if (!this.cardsAreHeld(seat, [card])) {
        this.sendError(seat, 'badCards', 'card is not held');
        return;
      }
      try {
        this.match.returnTribute(seat, card);
      } catch {
        this.sendError(seat, 'illegal', 'returned card is not allowed');
        return;
      }
    } else {
      this.sendError(seat, 'badMessage', 'unknown message type');
      return;
    }

    this.timeout = null;
    this.syncClock();
    await this.commit();
    this.maybeScheduleAutoDeal();
  }

  private cardsAreHeld(seat: number, cards: string[]): boolean {
    const held = countCards(this.match.hands[seat]);
    const needed = countCards(cards);
    for (const [card, count] of needed) {
      if (!parseCard(card)) return false;
      if ((held.get(card) ?? 0) < count) return false;
    }
    return true;
  }

  private sendError(seat: number, code: string, message: string): void {
    const transport = this.connections.get(seat);
    if (!transport) return;
    try {
      transport.send(JSON.stringify({ type: 'error', code, message }));
    } catch {
      this.detach(seat, transport);
    }
  }

  private expectedPending(): number[] {
    if (this.match.phase === 'play') return this.match.turn === null ? [] : [this.match.turn];
    if (this.match.phase === 'tribute' || this.match.phase === 'returnTribute') return [...this.match.pending];
    return [];
  }

  private syncClock(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const expected = this.expectedPending();
    for (const seat of [...this.deadlines.keys()]) {
      if (!expected.includes(seat)) this.deadlines.delete(seat);
    }
    for (const seat of expected) {
      if (this.timeout?.action === 'wait' && this.timeout.seat === seat) continue;
      if (!this.deadlines.has(seat)) {
        this.deadlines.set(seat, Date.now() + this.settings.clockSeconds * 1000);
      }
    }
    const now = Date.now();
    let soonest = Infinity;
    for (const seat of expected) {
      if (this.timeout?.action === 'wait' && this.timeout.seat === seat) continue;
      const deadline = this.deadlines.get(seat);
      if (deadline !== undefined) soonest = Math.min(soonest, deadline);
    }
    if (soonest !== Infinity) {
      this.timer = setTimeout(() => this.tick(), Math.max(0, soonest - now));
    }
  }

  private tick(): void {
    void this.enqueue(async () => {
      this.timer = null;
      const now = Date.now();
      const expired = [...this.deadlines.entries()].filter(([, deadline]) => deadline <= now).map(([seat]) => seat);
      let acted = false;
      for (const seat of expired) {
        if (!this.expectedPending().includes(seat)) continue;
        if (this.timeout?.action === 'wait' && this.timeout.seat === seat) continue;
        const deadline = this.deadlines.get(seat);
        if (deadline !== undefined && deadline > Date.now()) continue;
        if (this.handleTimeout(seat)) acted = true;
      }
      this.syncClock();
      if (acted) {
        await this.commit();
        this.maybeScheduleAutoDeal();
      } else {
        this.broadcast();
      }
    });
  }

  private handleTimeout(seat: number): boolean {
    if (this.match.phase === 'play' && this.match.turn === seat) {
      if (!this.match.trick?.top) {
        if (this.seats[seat].kind === 'model') {
          // R42: an AI player never leaves the table waiting on its lead.
          const card = this.lowestSingle(this.match.hands[seat], this.match.handLevel!);
          try {
            this.match.playCards(seat, [card]);
            this.timeout = { seat, action: 'wait' };
          } catch {
            return false;
          }
        } else {
          this.timeout = { seat, action: 'wait' };
          this.deadlines.delete(seat);
        }
      } else {
        try {
          this.match.pass(seat);
          this.timeout = { seat, action: 'pass' };
        } catch {
          return false;
        }
      }
    } else if (this.match.phase === 'tribute' && this.match.pending.includes(seat)) {
      try {
        this.match.autoTribute(seat);
        this.timeout = { seat, action: 'tribute' };
      } catch {
        return false;
      }
    } else if (this.match.phase === 'returnTribute' && this.match.pending.includes(seat)) {
      try {
        this.match.autoReturn(seat);
        this.timeout = { seat, action: 'returnTribute' };
      } catch {
        return false;
      }
    } else {
      return false;
    }
    return true;
  }

  private lowestSingle(hand: CardCode[], level: Rank): CardCode {
    let chosen = hand[0];
    let best = Infinity;
    for (const card of hand) {
      const rank = card === 'SJ' || card === 'BJ' ? card : (card.slice(0, -1) as Rank);
      const value = rankValue(rank, level);
      if (value < best) {
        best = value;
        chosen = card;
      }
    }
    return chosen;
  }

  private maybeScheduleAutoDeal(): void {
    if (this.test || this.closed || this.match.phase !== 'handOver' || this.autoDealTimer) return;
    this.autoDealTimer = setTimeout(() => {
      this.autoDealTimer = null;
      if (this.closed || this.match.phase !== 'handOver') return;
      this.startNextHand().catch(() => undefined);
    }, 5000);
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.autoDealTimer) clearTimeout(this.autoDealTimer);
    for (const timer of this.botTimers.values()) clearTimeout(timer);
    this.botTimers.clear();
    for (const transport of this.connections.values()) {
      try {
        transport.close(1001, 'server closing');
      } catch {
        // ignore
      }
    }
    this.connections.clear();
  }
}

export { BOT_NAMES };