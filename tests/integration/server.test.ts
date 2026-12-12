import { afterEach, describe, expect, it } from 'vitest';
import { createGameServer } from '../../src/server/server.js';
import type { GameServer } from '../../src/server/server.js';
import { chooseFollow, chooseLead } from '../../src/rules/legal.js';
import { deckWith } from '../helpers/deck.js';
import { TestClient } from '../helpers/ws.js';
import type { StateMessage } from '../helpers/ws.js';

const servers: GameServer[] = [];

async function start(testMode = true): Promise<GameServer> {
  const server = createGameServer({ testMode, port: 0, buildLabel: 'test' });
  await server.listen();
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function post(server: GameServer, path: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function createTable(
  server: GameServer,
  body: Record<string, unknown>,
  startHand = true,
): Promise<{ tableId: string; matchId: string; seatTokens: (string | null)[] }> {
  const response = await post(server, '/test/tables', body);
  expect(response.status).toBe(200);
  const result = (await response.json()) as { tableId: string; matchId: string; seatTokens: (string | null)[] };
  if (startHand) {
    const started = await post(server, `/test/tables/${result.tableId}/start`, {});
    expect(started.status).toBe(200);
  }
  return result;
}

function autoPlay(client: TestClient, enabled: () => boolean): () => void {
  return client.onState((state) => {
    if (!enabled()) return;
    if (state.phase === 'play' && state.turn === state.seat) {
      const level = state.handLevel!;
      if (!state.trick?.top) {
        const lead = chooseLead(state.hand, level as never);
        if (lead) client.send({ type: 'play', cards: lead.cards });
      } else {
        const follow = chooseFollow(state.hand, level as never, state.topInfo as never);
        if (follow) client.send({ type: 'play', cards: follow.cards });
        else client.send({ type: 'pass' });
      }
    }
  });
}

describe('game server', () => {
  it('answers health and hides test setup unless TEST_MODE=1', async () => {
    const server = await start(false);
    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const test = await post(server, '/test/tables', { seats: ['open', 'bot', 'bot', 'bot'] });
    expect(test.status).toBe(404);
    const test2 = await fetch(`http://127.0.0.1:${server.port}/test/tables/t1`);
    expect(test2.status).toBe(404);
  });

  it('creates test tables and deals 27 cards to each seat through the protocol', async () => {
    const server = await start();
    const { tableId, matchId, seatTokens } = await createTable(server, {
      seats: ['open', 'open', 'open', 'open'],
      firstLeader: 2,
    });
    expect(tableId).toBe('t1');
    expect(matchId).toBe('m1');
    expect(seatTokens.every((token) => typeof token === 'string')).toBe(true);
    const clients = await Promise.all(seatTokens.map((token) => TestClient.connect(server.port, token!)));
    const states = await Promise.all(clients.map((client) => client.nextState()));
    states.forEach((state, seat) => {
      expect(state.seat).toBe(seat);
      expect(state.tableId).toBe(tableId);
      expect(state.hand).toHaveLength(27);
      expect(state.cardsLeft).toEqual([27, 27, 27, 27]);
      expect(state.phase).toBe('play');
      expect(state.handLevel).toBe('2');
      expect(state.turn).toBe(2);
      expect(state.pending).toEqual([2]);
      expect(state.trick).toEqual({ leader: 2, top: null });
      expect(state.lastFinished).toBeNull();
    });
    clients.forEach((client) => client.close());
  });

  it('refuses bad messages, out-of-turn actions, bad cards and illegal plays in order', async () => {
    const server = await start();
    const { seatTokens } = await createTable(server, {
      seats: ['open', 'open', 'open', 'open'],
      firstLeader: 0,
    });
    const clients = await Promise.all(seatTokens.map((token) => TestClient.connect(server.port, token!)));
    const states = await Promise.all(clients.map((client) => client.nextState()));

    clients[1].sendRaw('not json');
    expect((await clients[1].nextError()).code).toBe('badMessage');
    clients[1].send({ type: 'unknown' });
    expect((await clients[1].nextError()).code).toBe('badMessage');
    clients[1].send({ type: 'play' });
    expect((await clients[1].nextError()).code).toBe('badMessage');

    clients[1].send({ type: 'play', cards: ['3S'] });
    expect((await clients[1].nextError()).code).toBe('notYourTurn');

    clients[0].send({ type: 'play', cards: ['ZZ'] });
    expect((await clients[0].nextError()).code).toBe('badCards');
    clients[0].send({ type: 'play', cards: ['3S', '3S', '3S'] });
    expect((await clients[0].nextError()).code).toBe('badCards');

    const hand = states[0].hand;
    const first = hand[0];
    const other = hand.find((card) => card.slice(0, -1) !== first.slice(0, -1) && card !== 'SJ' && card !== 'BJ');
    if (other) {
      clients[0].send({ type: 'play', cards: [first, other] });
      expect((await clients[0].nextError()).code).toBe('illegal');
    }
    clients[0].send({ type: 'pass' });
    expect((await clients[0].nextError()).code).toBe('illegal');

    clients[0].send({ type: 'play', cards: [first] });
    const after = await clients[3].nextState();
    expect(after.turn).toBe(1);
    expect(after.lastPlays[0]).toEqual({ cards: [first] });
    expect(after.cardsLeft[0]).toBe(26);
    expect(after.timeout).toBeNull();
    clients.forEach((client) => client.close());
  });

  it('keeps several tables independent', async () => {
    const server = await start();
    const a = await createTable(server, { seats: ['open', 'bot', 'bot', 'bot'], firstLeader: 0, botDelayMs: 1 });
    const b = await createTable(server, { seats: ['open', 'bot', 'bot', 'bot'], firstLeader: 0, botDelayMs: 1 });
    expect(b.tableId).not.toBe(a.tableId);
    const ca = await TestClient.connect(server.port, a.seatTokens[0]!);
    const cb = await TestClient.connect(server.port, b.seatTokens[0]!);
    const sa = await ca.nextState();
    const sb = await cb.nextState();
    expect(sa.tableId).toBe(a.tableId);
    expect(sb.tableId).toBe(b.tableId);
    ca.send({ type: 'play', cards: [sa.hand[0]] });
    const afterA = await ca.nextState();
    expect(afterA.tableId).toBe(a.tableId);
    expect(afterA.cardsLeft[0]).toBe(26);
    cb.send({ type: 'play', cards: [sb.hand[0]] });
    const afterB = await cb.nextState();
    expect(afterB.tableId).toBe(b.tableId);
    expect(afterB.cardsLeft[0]).toBe(26);
    ca.close();
    cb.close();
  });

  it('plays a whole hand against built-in bots', async () => {
    const server = await start();
    const { seatTokens } = await createTable(server, {
      seats: ['open', 'bot', 'bot', 'bot'],
      firstLeader: 0,
      botDelayMs: 1,
    });
    const client = await TestClient.connect(server.port, seatTokens[0]!);
    autoPlay(client, () => true);
    let state = await client.nextState();
    const deadline = Date.now() + 60_000;
    while (state.phase !== 'handOver' && state.phase !== 'matchOver' && Date.now() < deadline) {
      state = await client.nextState(60_000);
    }
    expect(['handOver', 'matchOver']).toContain(state.phase);
    expect(state.finished).toHaveLength(4);
    expect(state.levels.some((level) => level !== '2')).toBe(true);
    client.close();
  });

  it('passes for a follower when the turn clock runs out', async () => {
    const server = await start();
    const { seatTokens } = await createTable(server, {
      seats: ['open', 'open', 'open', 'open'],
      firstLeader: 0,
      clockSeconds: 1,
    });
    const c0 = await TestClient.connect(server.port, seatTokens[0]!);
    const c1 = await TestClient.connect(server.port, seatTokens[1]!);
    const s0 = await c0.nextState();
    await c1.nextState();
    c0.send({ type: 'play', cards: [s0.hand[0]] });
    await c1.nextState(); // the play
    const timedOut = await c1.nextState(4000);
    expect(timedOut.timeout).toEqual({ seat: 1, action: 'pass' });
    expect(timedOut.turn).toBe(2);
    expect(timedOut.lastPlays[1]).toBe('pass');
    c0.close();
    c1.close();
  });

  it('waits for a leader whose time ran out and shows zero', async () => {
    const server = await start();
    const { seatTokens } = await createTable(server, {
      seats: ['open', 'open', 'open', 'open'],
      firstLeader: 0,
      clockSeconds: 1,
    });
    const client = await TestClient.connect(server.port, seatTokens[0]!);
    const initial = await client.nextState();
    const timedOut = await client.nextState(4000);
    expect(timedOut.timeout).toEqual({ seat: 0, action: 'wait' });
    expect(timedOut.turn).toBe(0);
    expect(timedOut.timeLeft?.[0]).toBe(0);
    client.send({ type: 'play', cards: [initial.hand[0]] });
    const after = (await client.next(
      (message) => message.type === 'state' && (message as StateMessage).timeout === null,
    )) as StateMessage;
    expect(after.timeout).toBeNull();
    expect(after.turn).toBe(1);
    client.close();
  });

  it('gives and returns tribute when the clock runs out', async () => {
    const server = await start();
    const overrides: Record<number, string> = {};
    const strong = [
      'SJ', 'SJ', 'BJ', 'BJ',
      'AS', 'AS', 'AH', 'AH', 'AD', 'AD', 'AC', 'AC',
      'KS', 'KS', 'KH', 'KH', 'KD', 'KD', 'KC', 'KC',
      'QS', 'QS', 'QH', 'QH', 'QD',
    ];
    strong.forEach((card, i) => (overrides[i * 4] = card));
    const firstDeck = deckWith(overrides);
    const { tableId, seatTokens } = await createTable(server, {
      seats: ['open', 'open', 'open', 'open'],
      firstLeader: 0,
      clockSeconds: 1,
      deck: firstDeck,
    });
    const clients = await Promise.all(seatTokens.map((token) => TestClient.connect(server.port, token!)));
    await Promise.all(clients.map((client) => client.nextState()));
    let active = true;
    clients.forEach((client) => autoPlay(client, () => active));
    let state = await clients[0].nextState();
    const deadline = Date.now() + 60_000;
    while (state.phase !== 'handOver' && state.phase !== 'matchOver' && Date.now() < deadline) {
      state = await clients[0].nextState(60_000);
    }
    expect(state.phase).toBe('handOver');
    expect(state.finished[0]).toBe(0);
    active = false;

    await post(server, `/test/tables/${tableId}/deck`, { deck: deckWith({ 0: 'BJ', 4: 'BJ' }) });
    const startResponse = await post(server, `/test/tables/${tableId}/start`, {});
    expect(startResponse.status).toBe(200);

    let sawTribute = false;
    let sawReturn = false;
    let last: StateMessage | null = null;
    const tributeDeadline = Date.now() + 15_000;
    const allReturned = (): boolean =>
      !!last?.tribute && last.tribute.exchanges.length > 0 && last.tribute.exchanges.every((exchange) => exchange.returned !== null);
    while ((!sawTribute || !sawReturn || !allReturned()) && Date.now() < tributeDeadline) {
      const message = await clients[0].nextState(15_000);
      last = message;
      if (message.timeout?.action === 'tribute') sawTribute = true;
      if (message.timeout?.action === 'returnTribute') sawReturn = true;
    }
    expect(sawTribute).toBe(true);
    expect(sawReturn).toBe(true);
    expect(last!.tribute?.refused).toBe(false);
    expect(allReturned()).toBe(true);
    clients.forEach((client) => client.close());
  }, 90_000);

  it('serves the home quick-table endpoint with three bots', async () => {
    const server = await start();
    const response = await post(server, '/api/quick-table', { displayName: 'Alice' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tableId: string; seatToken: string };
    const client = await TestClient.connect(server.port, body.seatToken);
    const state = await client.nextState();
    expect(state.phase).toBe('play');
    expect(state.cardsLeft).toEqual([27, 27, 27, 27]);
    expect(state.names?.[0]).toBe('Alice');
    expect(state.names?.slice(1)).toEqual(['bot', 'bot', 'bot']);
    client.close();
  });
});