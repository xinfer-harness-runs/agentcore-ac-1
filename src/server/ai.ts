import { allowedReturn, allowedTribute, chooseFollow, chooseLead } from '../rules/legal.js';
import type { CardCode, Rank } from '../rules/cards.js';
import { rankValue } from '../rules/cards.js';
import type { Combination } from '../rules/combinations.js';
import type { Trick } from '../rules/match.js';

export type AiAnswer =
  | { type: 'play'; cards: CardCode[] }
  | { type: 'pass' }
  | { type: 'tribute'; card: CardCode }
  | { type: 'returnTribute'; card: CardCode };

export interface AiRequest {
  seat: number;
  phase: 'play' | 'tribute' | 'returnTribute';
  hand: CardCode[];
  handLevel: Rank;
  trick: Trick | null;
  topInfo: Combination | null;
  pending: number[];
}

/** One interface for every model that can play a seat (R40). */
export interface AiModel {
  readonly name: string;
  answer(request: AiRequest): Promise<AiAnswer>;
}

function lowestByRank(cards: CardCode[], level: Rank): CardCode {
  let chosen = cards[0];
  let best = Infinity;
  for (const card of cards) {
    const rank = card === 'SJ' || card === 'BJ' ? card : (card.slice(0, -1) as Rank);
    const value = rankValue(rank, level);
    if (value < best) {
      best = value;
      chosen = card;
    }
  }
  return chosen;
}

/** The deterministic test model: it plays Hint's choice (R41). */
export class FakeModel implements AiModel {
  readonly name: string;

  constructor(name = 'fake') {
    this.name = name;
  }

  async answer(request: AiRequest): Promise<AiAnswer> {
    if (request.phase === 'tribute') {
      const allowed = allowedTribute(request.hand, request.handLevel);
      return allowed.length > 0 ? { type: 'tribute', card: allowed[0] } : { type: 'play', cards: [] };
    }
    if (request.phase === 'returnTribute') {
      const allowed = allowedReturn(request.hand, request.handLevel);
      return allowed.length > 0
        ? { type: 'returnTribute', card: lowestByRank(allowed, request.handLevel) }
        : { type: 'play', cards: [] };
    }
    if (request.trick?.top) {
      const follow = request.topInfo
        ? chooseFollow(request.hand, request.handLevel, request.topInfo)
        : null;
      return follow ? { type: 'play', cards: [...follow.cards] } : { type: 'pass' };
    }
    const lead = chooseLead(request.hand, request.handLevel);
    return lead ? { type: 'play', cards: [...lead.cards] } : { type: 'play', cards: [] };
  }
}

/** The deterministic test model that never gives a legal answer (R41). */
export class FakeIllegalModel implements AiModel {
  readonly name = 'fake-illegal';

  async answer(): Promise<AiAnswer> {
    return { type: 'play', cards: [] };
  }
}

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

function anthropicPrompt(request: AiRequest): string {
  const top = request.trick?.top
    ? `The play to beat is ${request.trick.top.cards.join(' ')} from seat ${request.trick.top.seat}.`
    : 'You are leading this trick.';
  const duty =
    request.phase === 'tribute'
      ? 'Choose the tribute card.'
      : request.phase === 'returnTribute'
        ? 'Choose a card to return (rank 10 or lower, 2 of the hand level or lower).'
        : 'Choose a legal play, or pass when following and no play beats the top.';
  return [
    'You are playing Guandan through a seat protocol.',
    `Hand level: ${request.handLevel}.`,
    `Your hand: ${request.hand.join(' ')}.`,
    top,
    duty,
    'Answer with one JSON object only:',
    '{"type":"play","cards":["3S"]} or {"type":"pass"} or {"type":"tribute","card":"BJ"} or {"type":"returnTribute","card":"3S"}.',
    'Card codes are rank then suit (S,H,C,D); jokers are SJ and BJ.',
  ].join('\n');
}

function extractAnswer(text: string): AiAnswer {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model answer has no JSON object');
  const parsed = JSON.parse(text.slice(start, end + 1)) as Partial<AiAnswer>;
  if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
    throw new Error('model answer is not an action');
  }
  if (parsed.type === 'pass') return { type: 'pass' };
  if (parsed.type === 'play') {
    if (!Array.isArray(parsed.cards) || !parsed.cards.every((card) => typeof card === 'string')) {
      throw new Error('model play needs cards');
    }
    return { type: 'play', cards: [...parsed.cards] as CardCode[] };
  }
  if (parsed.type === 'tribute' || parsed.type === 'returnTribute') {
    if (typeof (parsed as { card?: unknown }).card !== 'string') throw new Error('model action needs a card');
    return { type: parsed.type, card: (parsed as { card: CardCode }).card };
  }
  throw new Error(`unknown model action ${parsed.type}`);
}

/** Adapter for Anthropic's Messages API (R40). */
export class AnthropicModel implements AiModel {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  async answer(request: AiRequest): Promise<AiAnswer> {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
    const response = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.name,
        max_tokens: 300,
        messages: [{ role: 'user', content: anthropicPrompt(request) }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Anthropic answered ${response.status}`);
    const body = (await response.json()) as { content?: { type?: string; text?: string }[] };
    const text = (body.content ?? [])
      .filter((part) => part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
    return extractAnswer(text);
  }
}

export function createModel(name?: string): AiModel {
  const chosen = name || process.env.AI_MODEL || 'fake';
  if (chosen === 'fake') return new FakeModel();
  if (chosen === 'fake-illegal') return new FakeIllegalModel();
  return new AnthropicModel(chosen);
}

export { extractAnswer };