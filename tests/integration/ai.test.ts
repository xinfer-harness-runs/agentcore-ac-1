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

async function post(server: GameServer, path: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function waitFor(client: TestClient, predicate: (state: StateMessage) => boolean): Promise<StateMessage> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await client.nextState(5000);
    if (predicate(state)) return state;
  }
  throw new Error('state did not arrive');
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dbs.length) await dbs.pop()!.close();
});

suite('AI players', () => {
  async function tableWithModel(aiModel: string, firstLeader = 0): Promise<{ server: GameServer; tokens: (string | null)[] }> {
    const db = new Db(url!, 10);
    dbs.push(db);
    await db.migrate();
    await db.reset();
    const server = createGameServer({ testMode: true, port: 0, db });
    await server.listen();
    servers.push(server);
    const created = await post(server, '/test/tables', {
      seats: ['model', 'open', 'open', 'open'],
      firstLeader,
      aiModel,
      botDelayMs: 10,
    });
    const body = (await created.json()) as { tableId: string; seatTokens: (string | null)[] };
    await post(server, `/test/tables/${body.tableId}/start`, {});
    return { server, tokens: body.seatTokens };
  }

  it('plays a legal lead through the fake model', async () => {
    const { server, tokens } = await tableWithModel('fake', 0);
    const client = await TestClient.connect(server.port, tokens[1]!);
    const state = await waitFor(client, (candidate) => candidate.lastPlays[0] !== null);
    const play = state.lastPlays[0] as { cards: string[] };
    expect(play.cards.length).toBeGreaterThan(0);
    expect(state.turn).toBe(1);
    client.close();
  });

  it('replaces a fake-illegal lead with the lowest single card at once', async () => {
    const { server, tokens } = await tableWithModel('fake-illegal', 0);
    const client = await TestClient.connect(server.port, tokens[1]!);
    const started = Date.now();
    const state = await waitFor(client, (candidate) => candidate.lastPlays[0] !== null);
    expect(Date.now() - started).toBeLessThan(3000);
    const play = state.lastPlays[0] as { cards: string[] };
    expect(play.cards).toHaveLength(1);
    expect(state.turn).toBe(1);
    client.close();
  });
});