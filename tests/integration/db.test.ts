import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { Match } from '../../src/rules/match.js';
import type { TableRecord } from '../../src/server/store.js';
import { Db, PostgresStore } from '../../src/server/db.js';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Postgres store', () => {
  const db = new Db(url!, 10);
  const store = new PostgresStore(db);

  afterAll(async () => {
    await db.close();
  });

  it('migrates and hands out durable counters', async () => {
    await db.migrate();
    const a = await db.nextCounter('unit-test-counter');
    const b = await db.nextCounter('unit-test-counter');
    expect(b).toBe(a + 1);
  });

  it('stores a table and its match so a new store reads it back', async () => {
    await db.migrate();
    const id = `t-${randomUUID()}`;
    const matchId = `m-${randomUUID()}`;
    const match = new Match({ levels: ['2', '2'], firstLeader: 0 });
    match.startHand(undefined, 0);
    const record: TableRecord = {
      id,
      matchId,
      seats: [
        { kind: 'user', name: 'Alice', token: 'token-a', userId: 'u1' },
        { kind: 'bot', name: 'bot', token: 'token-b' },
        { kind: 'bot', name: 'bot', token: 'token-c' },
        { kind: 'bot', name: 'bot', token: 'token-d' },
      ],
      settings: { clockSeconds: 30, botDelayMs: 800 },
      match,
      test: false,
      nextDeck: null,
      firstLeader: 0,
      private: true,
      creatorId: 'u1',
    };
    await store.create(record);
    const fresh = new PostgresStore(new Db(url!, 10));
    const loaded = await fresh.get(id);
    expect(loaded).toBeDefined();
    expect(loaded!.matchId).toBe(matchId);
    expect(loaded!.match.stateFor(0)).toEqual(match.stateFor(0));
    expect(loaded!.seats).toEqual(record.seats);
    expect(loaded!.private).toBe(true);
    expect(loaded!.creatorId).toBe('u1');
    await fresh.delete(id);
    await fresh.close();
    expect(await store.get(id)).toBeUndefined();
  });
});