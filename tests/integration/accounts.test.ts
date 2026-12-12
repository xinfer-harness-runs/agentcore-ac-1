import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGameServer } from '../../src/server/server.js';
import type { GameServer } from '../../src/server/server.js';
import { Db } from '../../src/server/db.js';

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

async function post(server: GameServer, path: string, body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function get(server: GameServer, path: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

function email(): string {
  return `player-${randomUUID()}@example.com`;
}

async function codeFor(server: GameServer, address: string, occurrence = 0): Promise<string> {
  const response = await get(server, `/test/emails?to=${encodeURIComponent(address)}`);
  expect(response.status).toBe(200);
  const mails = (await response.json()) as { text: string }[];
  const mail = mails[occurrence];
  expect(mail).toBeDefined();
  const match = /\b(\d{6})\b/.exec(mail.text);
  expect(match).toBeTruthy();
  return match![1];
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dbs.length) await dbs.pop()!.close();
  process.env = { ...savedEnv };
});

suite('accounts over HTTP', () => {
  it('signs up, confirms with an emailed code and signs in', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    const { server } = await start();
    const address = email();
    const short = await post(server, '/api/signup', { email: address, password: 'short', displayName: 'A' });
    expect(short.status).toBe(400);

    const signup = await post(server, '/api/signup', {
      email: address,
      password: 'password1',
      displayName: 'Alice',
    });
    expect(signup.status).toBe(201);
    const { userId } = (await signup.json()) as { userId: string };
    expect(userId).toBeTruthy();

    const early = await post(server, '/api/signin', { email: address, password: 'password1' });
    expect(early.status).toBe(403);

    const code = await codeFor(server, address);
    const wrong = await post(server, '/api/signup/confirm', { email: address, code: '000000' });
    expect(wrong.status).toBe(400);
    const confirmed = await post(server, '/api/signup/confirm', { email: address, code });
    expect(confirmed.status).toBe(200);

    const duplicate = await post(server, '/api/signup', {
      email: address,
      password: 'password2',
      displayName: 'Alice again',
    });
    expect(duplicate.status).toBe(409);

    const bad = await post(server, '/api/signin', { email: address, password: 'wrong-password' });
    expect(bad.status).toBe(401);
    const signin = await post(server, '/api/signin', { email: address, password: 'password1' });
    expect(signin.status).toBe(200);
    const session = (await signin.json()) as { token: string; userId: string };
    expect(session.userId).toBe(userId);

    const me = await get(server, '/api/me', session.token);
    expect(me.status).toBe(200);
    expect((await me.json()).displayName).toBe('Alice');
    expect((await get(server, '/api/me')).status).toBe(401);
  });

  it('resets a password and invalidates earlier tokens', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    const { server } = await start();
    const address = email();
    await post(server, '/api/signup', { email: address, password: 'password1', displayName: 'Alice' });
    const signupCode = await codeFor(server, address);
    await post(server, '/api/signup/confirm', { email: address, code: signupCode });
    const signin = await post(server, '/api/signin', { email: address, password: 'password1' });
    const { token } = (await signin.json()) as { token: string };

    const forgotUnknown = await post(server, '/api/password/forgot', { email: email() });
    expect(forgotUnknown.status).toBe(200);
    const forgot = await post(server, '/api/password/forgot', { email: address });
    expect(forgot.status).toBe(200);
    const resetCode = await codeFor(server, address, 1);

    const short = await post(server, '/api/password/reset', {
      email: address,
      code: resetCode,
      password: 'short',
    });
    expect(short.status).toBe(400);
    const reset = await post(server, '/api/password/reset', {
      email: address,
      code: resetCode,
      password: 'password2',
    });
    expect(reset.status).toBe(200);

    expect((await get(server, '/api/me', token)).status).toBe(401);
    expect((await post(server, '/api/signin', { email: address, password: 'password1' })).status).toBe(401);
    expect((await post(server, '/api/signin', { email: address, password: 'password2' })).status).toBe(200);
    const reused = await post(server, '/api/password/reset', {
      email: address,
      code: resetCode,
      password: 'password3',
    });
    expect(reused.status).toBe(400);
  });

  it('ends a code after five wrong tries', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    const { server } = await start();
    const address = email();
    await post(server, '/api/signup', { email: address, password: 'password1', displayName: 'Alice' });
    const code = await codeFor(server, address);
    for (let i = 0; i < 5; i++) {
      const response = await post(server, '/api/signup/confirm', { email: address, code: '999999' });
      expect(response.status).toBe(400);
    }
    const after = await post(server, '/api/signup/confirm', { email: address, code });
    expect(after.status).toBe(400);
  });

  it('confirms at once and has no reset page without an email provider', async () => {
    delete process.env.EMAIL_PROVIDER;
    const { server } = await start();
    const address = email();
    const signup = await post(server, '/api/signup', { email: address, password: 'password1', displayName: 'Alice' });
    expect(signup.status).toBe(201);
    expect((await post(server, '/api/signin', { email: address, password: 'password1' })).status).toBe(200);
    expect((await post(server, '/api/password/forgot', { email: address })).status).toBe(404);
    expect((await post(server, '/api/password/reset', { email: address, code: '123456', password: 'password2' })).status).toBe(404);
  });

  it('lets 20 people sign up and then sign in at the same moment (R45)', async () => {
    delete process.env.EMAIL_PROVIDER;
    const { server } = await start();
    const people = Array.from({ length: 20 }, (_, i) => ({
      email: `crowd-${i}-${randomUUID()}@example.com`,
      password: 'password1',
      displayName: `Person ${i}`,
    }));
    const started = Date.now();
    const signups = await Promise.all(
      people.map((person) => post(server, '/api/signup', person)),
    );
    for (const response of signups) expect(response.status).toBe(201);
    const signins = await Promise.all(
      people.map((person) => post(server, '/api/signin', { email: person.email, password: person.password })),
    );
    for (const response of signins) expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('checks Turnstile before doing anything else when it is set', async () => {
    process.env.EMAIL_PROVIDER = 'test';
    process.env.TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
    process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
    const realFetch = globalThis.fetch;
    const verify = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    const { server } = await start();
    const address = email();
    try {
      // Missing token: refused before any account work.
      const missing = await post(server, '/api/signup', { email: address, password: 'password1', displayName: 'A' });
      expect(missing.status).toBe(403);
      // A token Cloudflare accepts.
      vi.stubGlobal('fetch', verify);
      const accepted = await realFetch(`http://127.0.0.1:${server.port}/api/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: address,
          password: 'password1',
          displayName: 'A',
          turnstileToken: 'token',
        }),
      });
      expect(accepted.status).toBe(201);
    } finally {
      vi.stubGlobal('fetch', realFetch);
    }
  });
});