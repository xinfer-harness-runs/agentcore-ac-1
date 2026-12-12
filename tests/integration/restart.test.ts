import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createGameServer } from '../../src/server/server.js';
import type { GameServer } from '../../src/server/server.js';
import { Db } from '../../src/server/db.js';
import { TestClient } from '../helpers/ws.js';
import type { StateMessage } from '../helpers/ws.js';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const servers: GameServer[] = [];
const dbs: Db[] = [];
const savedEnv = { ...process.env };

async function post(server: GameServer, path: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function start(db: Db, reset = false): Promise<GameServer> {
  if (reset) await db.reset();
  const server = createGameServer({ testMode: true, port: 0, db });
  await server.listen();
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dbs.length) await dbs.pop()!.close();
  process.env = { ...savedEnv };
});

suite('durable server state', () => {
  it('keeps a hand, its seat tokens and its turn across a restart', async () => {
    delete process.env.EMAIL_PROVIDER;
    const db = new Db(url!, 10);
    dbs.push(db);
    await db.migrate();
    const server = await start(db, true);
    const created = await post(server, '/test/tables', {
      seats: ['open', 'bot', 'bot', 'bot'],
      firstLeader: 0,
      botDelayMs: 5000,
    });
    const table = (await created.json()) as { tableId: string; matchId: string; seatTokens: string[] };
    await post(server, `/test/tables/${table.tableId}/start`, {});
    const client = await TestClient.connect(server.port, table.seatTokens[0]);
    const first = await client.nextState();
    expect(first.hand).toHaveLength(27);
    const card = first.hand[0];
    client.send({ type: 'play', cards: [card] });
    let played: StateMessage | null = null;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const state = await client.nextState();
      if (state.hand.length === 26) {
        played = state;
        break;
      }
    }
    expect(played).toBeTruthy();
    expect(played!.turn).toBe(1);
    client.close();
    await server.close();
    servers.splice(servers.indexOf(server), 1);

    const restarted = await start(db);
    const same = await TestClient.connect(restarted.port, table.seatTokens[0]);
    const restored = await same.nextState();
    expect(restored.hand).toEqual(played!.hand);
    expect(restored.levels).toEqual(played!.levels);
    expect(restored.handLevel).toBe(played!.handLevel);
    expect(restored.phase).toBe(played!.phase);
    expect(restored.turn).toBe(played!.turn);
    expect(restored.cardsLeft).toEqual(played!.cardsLeft);
    expect(restored.clockSeconds).toBe(30);
    expect(restored.timeLeft[String(restored.turn)]).toBeGreaterThan(25);
    same.close();
  });

  it('keeps accounts, tokens and email codes across a restart', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    const db = new Db(url!, 10);
    dbs.push(db);
    await db.migrate();
    const address = `restart-${randomUUID()}@example.com`;
    const server = await start(db, true);
    const signup = await post(server, '/api/signup', {
      email: address,
      password: 'password1',
      displayName: 'Restart',
    });
    expect(signup.status).toBe(201);
    await server.close();
    servers.splice(servers.indexOf(server), 1);

    const restarted = await start(db);
    const mails = await fetch(`http://127.0.0.1:${restarted.port}/test/emails?to=${encodeURIComponent(address)}`);
    const code = /\b(\d{6})\b/.exec(((await mails.json()) as { text: string }[])[0].text)![1];
    const confirmed = await post(restarted, '/api/signup/confirm', { email: address, code });
    expect(confirmed.status).toBe(200);
    const signin = await post(restarted, '/api/signin', { email: address, password: 'password1' });
    expect(signin.status).toBe(200);
    const { token } = (await signin.json()) as { token: string };
    await restarted.close();
    servers.splice(servers.indexOf(restarted), 1);

    const third = await start(db);
    const me = await fetch(`http://127.0.0.1:${third.port}/api/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);
  });

  it('answers 503 at /health while shutting down', async () => {
    const db = new Db(url!, 10);
    dbs.push(db);
    await db.migrate();
    const server = await start(db, true);
    const stopping = server.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(health.status).toBe(503);
    await stopping;
  });
});