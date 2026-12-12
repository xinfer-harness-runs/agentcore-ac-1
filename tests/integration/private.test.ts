import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createGameServer } from '../../src/server/server.js';
import type { GameServer } from '../../src/server/server.js';
import { Db } from '../../src/server/db.js';
import { hashPassword } from '../../src/server/auth.js';
import { Match } from '../../src/rules/match.js';
import type { TableRecord } from '../../src/server/store.js';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const servers: GameServer[] = [];
const dbs: Db[] = [];
const savedEnv = { ...process.env };

async function start(): Promise<{ server: GameServer; db: Db }> {
  const db = new Db(url!, 10);
  await db.migrate();
  const server = createGameServer({ testMode: true, port: 0, db });
  await server.listen();
  servers.push(server);
  dbs.push(db);
  return { server, db };
}

async function request(
  server: GameServer,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function signUp(server: GameServer, name: string): Promise<{ userId: string; token: string; email: string }> {
  const address = `${name.toLowerCase()}-${randomUUID()}@example.com`;
  const response = await request(server, 'POST', '/api/signup', {
    email: address,
    password: 'password1',
    displayName: name,
  });
  expect(response.status).toBe(201);
  const { userId } = (await response.json()) as { userId: string };
  let signin = await request(server, 'POST', '/api/signin', { email: address, password: 'password1' });
  if (signin.status === 403) {
    const mails = await request(server, 'GET', `/test/emails?to=${encodeURIComponent(address)}`);
    const list = (await mails.json()) as { text: string }[];
    const code = /\b(\d{6})\b/.exec(list[list.length - 1].text)![1];
    const confirmed = await request(server, 'POST', '/api/signup/confirm', { email: address, code });
    expect(confirmed.status).toBe(200);
    signin = await request(server, 'POST', '/api/signin', { email: address, password: 'password1' });
  }
  expect(signin.status).toBe(200);
  const { token } = (await signin.json()) as { token: string };
  return { userId, token, email: address };
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dbs.length) await dbs.pop()!.close();
  process.env = { ...savedEnv };
});

suite('private tables, invitations and ratings', () => {
  it('creates a private table, invites, joins, fills seats and starts a match', async () => {
    delete process.env.EMAIL_PROVIDER;
    const { server } = await start();
    const creator = await signUp(server, 'Creator');
    const invited = await signUp(server, 'Invited');
    const stranger = await signUp(server, 'Stranger');

    expect((await request(server, 'POST', '/api/tables', { private: true })).status).toBe(401);
    const created = await request(server, 'POST', '/api/tables', { private: true }, creator.token);
    expect(created.status).toBe(201);
    const table = (await created.json()) as { tableId: string; seat: number; seatToken: string };
    expect(table.seat).toBe(0);

    const missing = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/invite`,
      { email: 'nobody@example.com' },
      creator.token,
    );
    expect(missing.status).toBe(404);
    const invite = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/invite`,
      { email: invited.email },
      creator.token,
    );
    expect(invite.status).toBe(200);

    const invitations = await request(server, 'GET', '/api/invitations', undefined, invited.token);
    expect(invitations.status).toBe(200);
    expect(await invitations.json()).toEqual([
      { tableId: table.tableId, creatorId: creator.userId, creatorName: 'Creator' },
    ]);

    const refused = await request(server, 'POST', `/api/tables/${table.tableId}/join`, {}, stranger.token);
    expect(refused.status).toBe(403);
    const joined = await request(server, 'POST', `/api/tables/${table.tableId}/join`, {}, invited.token);
    expect(joined.status).toBe(200);
    const joinedBody = (await joined.json()) as { seat: number; seatToken: string };
    expect(joinedBody.seat).toBe(1);
    const again = await request(server, 'POST', `/api/tables/${table.tableId}/join`, {}, invited.token);
    expect(((await again.json()) as { seat: number }).seat).toBe(1);

    const bot = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/seats/2/ai`,
      { kind: 'bot' },
      creator.token,
    );
    expect(bot.status).toBe(200);
    const model = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/seats/3/ai`,
      { kind: 'model' },
      creator.token,
    );
    expect(model.status).toBe(200);
    const taken = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/seats/2/ai`,
      { kind: 'bot' },
      creator.token,
    );
    expect(taken.status).toBe(409);
    const notCreator = await request(
      server,
      'POST',
      `/api/tables/${table.tableId}/seats/2/ai`,
      { kind: 'bot' },
      invited.token,
    );
    expect(notCreator.status).toBe(403);

    const started = await request(server, 'POST', `/api/tables/${table.tableId}/start`, {}, creator.token);
    expect(started.status).toBe(200);
    const { matchId } = (await started.json()) as { matchId: string };
    const matchResponse = await request(server, 'GET', `/api/matches/${matchId}`);
    expect(matchResponse.status).toBe(200);
    const match = await matchResponse.json();
    expect(match.status).toBe('playing');
    expect(match.rated).toBe(false);
    expect(match.seats.map((seat: { kind: string }) => seat.kind)).toEqual(['user', 'user', 'bot', 'model']);
    expect((await request(server, 'GET', '/api/users/' + creator.userId)).status).toBe(200);
    const after = await request(server, 'GET', '/api/invitations', undefined, invited.token);
    expect(await after.json()).toEqual([]);
  });

  it('sends invitation emails, limits one account to 16 an hour and keeps counts', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    const { server, db } = await start();
    const creator = await signUp(server, 'Mailer');
    const created = await request(server, 'POST', '/api/tables', { private: true }, creator.token);
    const { tableId } = (await created.json()) as { tableId: string };

    const invitees: { userId: string; email: string }[] = [];
    for (let i = 0; i < 17; i++) {
      const address = `invitee-${i}-${randomUUID()}@example.com`;
      const userId = `u-${randomUUID()}`;
      await db.createAccount({
        id: userId,
        email: address,
        passwordHash: hashPassword('password1'),
        displayName: `Invitee ${i}`,
        confirmed: true,
        rating: 1500,
        createdAt: Date.now(),
      });
      invitees.push({ userId, email: address });
    }
    for (let i = 0; i < 16; i++) {
      const response = await request(
        server,
        'POST',
        `/api/tables/${tableId}/invite`,
        { email: invitees[i].email },
        creator.token,
      );
      expect(response.status).toBe(200);
    }
    expect(await db.countInvitationSends(creator.userId, Date.now() - 3_600_000)).toBe(16);
    const refused = await request(
      server,
      'POST',
      `/api/tables/${tableId}/invite`,
      { email: invitees[16].email },
      creator.token,
    );
    expect(refused.status).toBe(429);

    const mails = await request(server, 'GET', `/test/emails?to=${encodeURIComponent(invitees[0].email)}`);
    const body = (await mails.json()) as { text: string }[];
    expect(body).toHaveLength(1);
    expect(body[0].text).toContain('Mailer');
    expect(body[0].text).toContain(`/tables/${tableId}`);
  });

  it('rates a four-account match once and stores rating changes', async () => {
    delete process.env.EMAIL_PROVIDER;
    const { server, db } = await start();
    const players = [];
    for (let i = 0; i < 4; i++) players.push(await signUp(server, `Rated${i}`));
    const id = `t-${randomUUID()}`;
    const matchId = `m-${randomUUID()}`;
    const match = new Match({ levels: ['A', 'A'], firstLeader: 0 });
    match.startHand(undefined, 0);
    match.phase = 'matchOver';
    match.winner = 0;
    const record: TableRecord = {
      id,
      matchId,
      seats: players.map((player, seat) => ({
        kind: 'user',
        name: `Rated${seat}`,
        token: `token-${seat}-${randomUUID()}`,
        userId: player.userId,
      })),
      settings: { clockSeconds: 30, botDelayMs: 800 },
      match,
      test: false,
      nextDeck: null,
      private: true,
      creatorId: players[0].userId,
    };
    await db.createTable(record);
    await db.markMatchPlaying(
      matchId,
      players.map((player, seat) => ({ kind: 'user', userId: player.userId, name: `Rated${seat}` })),
      true,
    );
    const store = new (await import('../../src/server/db.js')).PostgresStore(db);
    await store.save(record);

    const response = await request(server, 'GET', `/api/matches/${matchId}`);
    const body = await response.json();
    expect(body.status).toBe('finished');
    expect(body.winner).toBe(0);
    expect(body.rated).toBe(true);
    expect(body.ratingChanges).toHaveLength(4);
    for (const change of body.ratingChanges) {
      expect(change.after - change.before).toBe(change.userId === players[0].userId || change.userId === players[2].userId ? 16 : -16);
    }
    const winners = await db.getAccountById(players[0].userId);
    expect(winners!.rating).toBe(1516);
    const losers = await db.getAccountById(players[1].userId);
    expect(losers!.rating).toBe(1484);

    // A second save must not apply the change again (R47).
    await store.save(record);
    expect((await db.getAccountById(players[0].userId))!.rating).toBe(1516);
    expect((await db.getAccountById(players[1].userId))!.rating).toBe(1484);
  });
});