import { afterEach, describe, expect, it, vi } from 'vitest';
import { Match } from '../../src/rules/match.js';
import { createModel } from '../../src/server/ai.js';
import type { AiRequest } from '../../src/server/ai.js';
import { deckWith } from '../helpers/deck.js';

function playRequest(overrides: Partial<AiRequest> = {}): AiRequest {
  const match = new Match({ levels: ['2', '2'], firstLeader: 0 });
  match.startHand(deckWith({ 0: '3S', 4: '4S', 8: '5S' }), 0);
  return {
    seat: 0,
    phase: 'play',
    hand: [...match.hands[0]],
    handLevel: '2',
    trick: match.trick,
    topInfo: null,
    pending: [...match.pending],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AI model interface', () => {
  it('the fake model plays what Hint would lead', async () => {
    const model = createModel('fake');
    const request = playRequest();
    const answer = await model.answer(request);
    expect(answer.type).toBe('play');
    if (answer.type === 'play') {
      expect(request.hand).toEqual(expect.arrayContaining(answer.cards));
      expect(answer.cards.length).toBeGreaterThan(0);
    }
  });

  it('the fake model passes when following and Hint finds nothing', async () => {
    const match = new Match({ firstLeader: 0 });
    match.startHand(deckWith({ 0: '3S', 1: 'BJ' }), 0);
    match.playCards(0, [match.hands[0][0]]);
    const seat = match.turn!;
    const model = createModel('fake');
    const answer = await model.answer({
      seat,
      phase: 'play',
      hand: [...match.hands[seat]],
      handLevel: match.handLevel!,
      trick: match.trick,
      topInfo: match.stateFor(seat).topInfo,
      pending: [...match.pending],
    });
    // Either a legal follow or a pass, never an illegal move.
    expect(['play', 'pass']).toContain(answer.type);
  });

  it('the fake model gives and returns tribute legally', async () => {
    const model = createModel('fake');
    const give = await model.answer(playRequest({ phase: 'tribute', hand: ['3S', '9D', 'BJ'] }));
    expect(give).toEqual({ type: 'tribute', card: 'BJ' });
    const back = await model.answer(playRequest({ phase: 'returnTribute', hand: ['3S', '9D'] }));
    expect(back.type).toBe('returnTribute');
  });

  it('fake-illegal always answers with an illegal play', async () => {
    const model = createModel('fake-illegal');
    const answer = await model.answer(playRequest());
    expect(answer).toEqual({ type: 'play', cards: [] });
  });

  it('uses the Anthropic Messages API adapter with AI_MODEL', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ content: [{ type: 'text', text: '{"type":"play","cards":["3S"]}' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    const model = createModel('claude-haiku-5-5');
    const request = playRequest();
    const answer = await model.answer(request);
    expect(answer).toEqual({ type: 'play', cards: ['3S'] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('test-key');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.messages[0].content).toContain('3S');
  });

  it('rejects an unreadable Anthropic answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'no json here' }] }), { status: 200 })),
    );
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    await expect(createModel('claude-haiku-5-5').answer(playRequest())).rejects.toThrow();
  });
});