import pg from 'pg';
import type { CardCode, Rank } from '../rules/cards.js';
import { Match } from '../rules/match.js';
import type { MatchSnapshot } from '../rules/match.js';
import type { SeatConfig, Store, TableRecord, TableSettings } from './store.js';

export interface AccountRow {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  confirmed: boolean;
  rating: number;
  createdAt: number;
}

export interface EmailCodeRow {
  id: number;
  email: string;
  purpose: string;
  code: string;
  expiresAt: number;
  used: boolean;
  tries: number;
  createdAt: number;
}

export interface InvitationRow {
  id: number;
  tableId: string;
  email: string;
  userId: string;
  creatorId: string;
  createdAt: number;
}

export interface MatchSeatRow {
  kind: 'open' | 'user' | 'bot' | 'model';
  userId?: string;
  name?: string;
}

export interface RatingChange {
  userId: string;
  before: number;
  after: number;
}

export interface MatchRow {
  id: string;
  tableId: string;
  status: 'waiting' | 'playing' | 'finished';
  winner: number | null;
  rated: boolean;
  seats: MatchSeatRow[];
  ratingChanges: RatingChange[] | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

interface TableRow {
  id: string;
  match_id: string;
  seats: SeatConfig[];
  settings: TableSettings;
  match_state: MatchSnapshot;
  test: boolean;
  next_deck: CardCode[] | null;
  first_leader: number | null;
  private: boolean;
  creator_id: string | null;
  timeout: { seat: number; action: string } | null;
  created_at: string | number;
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id text PRIMARY KEY,
    email text UNIQUE NOT NULL,
    password_hash text NOT NULL,
    display_name text NOT NULL,
    confirmed boolean NOT NULL DEFAULT true,
    rating integer NOT NULL DEFAULT 1500,
    created_at bigint NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token text PRIMARY KEY,
    user_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS email_codes (
    id bigserial PRIMARY KEY,
    email text NOT NULL,
    purpose text NOT NULL,
    code text NOT NULL,
    expires_at bigint NOT NULL,
    used boolean NOT NULL DEFAULT false,
    tries integer NOT NULL DEFAULT 0,
    created_at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS email_codes_lookup_idx ON email_codes(email, purpose, id DESC)`,
  `CREATE TABLE IF NOT EXISTS invitations (
    id bigserial PRIMARY KEY,
    table_id text NOT NULL,
    email text NOT NULL,
    user_id text NOT NULL,
    creator_id text NOT NULL,
    created_at bigint NOT NULL,
    UNIQUE(table_id, email)
  )`,
  `CREATE INDEX IF NOT EXISTS invitations_user_idx ON invitations(user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS invitation_sends (
    id bigserial PRIMARY KEY,
    user_id text NOT NULL,
    sent_at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS invitation_sends_user_idx ON invitation_sends(user_id, sent_at)`,
  `CREATE TABLE IF NOT EXISTS emails (
    id bigserial PRIMARY KEY,
    recipient text NOT NULL,
    subject text NOT NULL,
    text text NOT NULL,
    created_at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS emails_recipient_idx ON emails(recipient, id)`,
  `CREATE TABLE IF NOT EXISTS counters (
    name text PRIMARY KEY,
    value bigint NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tables (
    id text PRIMARY KEY,
    match_id text NOT NULL,
    seats jsonb NOT NULL,
    settings jsonb NOT NULL,
    match_state jsonb NOT NULL,
    test boolean NOT NULL DEFAULT false,
    next_deck jsonb,
    first_leader integer,
    private boolean NOT NULL DEFAULT false,
    creator_id text,
    timeout jsonb,
    created_at bigint NOT NULL,
    updated_at bigint NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS matches (
    id text PRIMARY KEY,
    table_id text NOT NULL,
    status text NOT NULL,
    winner integer,
    rated boolean NOT NULL DEFAULT false,
    seats jsonb NOT NULL,
    rating_changes jsonb,
    created_at bigint NOT NULL,
    started_at bigint,
    finished_at bigint
  )`,
  `CREATE INDEX IF NOT EXISTS matches_table_idx ON matches(table_id)`,
  `ALTER TABLE tables ADD COLUMN IF NOT EXISTS timeout jsonb`,
];

function now(): number {
  return Date.now();
}

export class Db {
  readonly pool: pg.Pool;
  private migrated: Promise<void> | null = null;

  constructor(connectionString: string, max = 10) {
    this.pool = new pg.Pool({ connectionString, max });
  }

  async migrate(): Promise<void> {
    if (!this.migrated) this.migrated = this.runMigrations();
    return this.migrated;
  }

  private async runMigrations(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(8642073)');
      try {
        for (const statement of MIGRATIONS) await client.query(statement);
      } finally {
        await client.query('SELECT pg_advisory_unlock(8642073)');
      }
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** TEST_MODE helper: empty the platform so browser and integration runs start clean. */
  async reset(): Promise<void> {
    await this.pool.query(
      `TRUNCATE accounts, sessions, email_codes, invitations, invitation_sends, emails, tables, matches, counters RESTART IDENTITY CASCADE`,
    );
  }

  async nextCounter(name: string): Promise<number> {
    const result = await this.pool.query<{ value: string }>(
      `INSERT INTO counters(name, value) VALUES($1, 1)
       ON CONFLICT(name) DO UPDATE SET value = counters.value + 1
       RETURNING value`,
      [name],
    );
    return Number(result.rows[0].value);
  }

  // Accounts -----------------------------------------------------------------

  async createAccount(account: AccountRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO accounts(id, email, password_hash, display_name, confirmed, rating, created_at)
       VALUES($1, $2, $3, $4, $5, $6, $7)`,
      [
        account.id,
        account.email,
        account.passwordHash,
        account.displayName,
        account.confirmed,
        account.rating,
        account.createdAt,
      ],
    );
  }

  async getAccountByEmail(email: string): Promise<AccountRow | undefined> {
    const result = await this.pool.query(
      `SELECT id, email, password_hash, display_name, confirmed, rating, created_at FROM accounts WHERE email = $1`,
      [email],
    );
    return result.rows[0] ? this.mapAccount(result.rows[0]) : undefined;
  }

  async getAccountById(id: string): Promise<AccountRow | undefined> {
    const result = await this.pool.query(
      `SELECT id, email, password_hash, display_name, confirmed, rating, created_at FROM accounts WHERE id = $1`,
      [id],
    );
    return result.rows[0] ? this.mapAccount(result.rows[0]) : undefined;
  }

  private mapAccount(row: Record<string, unknown>): AccountRow {
    return {
      id: row.id as string,
      email: row.email as string,
      passwordHash: row.password_hash as string,
      displayName: row.display_name as string,
      confirmed: row.confirmed as boolean,
      rating: Number(row.rating),
      createdAt: Number(row.created_at),
    };
  }

  async updateAccount(id: string, fields: Partial<Pick<AccountRow, 'passwordHash' | 'displayName' | 'confirmed' | 'rating'>>): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let index = 1;
    if (fields.passwordHash !== undefined) {
      sets.push(`password_hash = $${index++}`);
      values.push(fields.passwordHash);
    }
    if (fields.displayName !== undefined) {
      sets.push(`display_name = $${index++}`);
      values.push(fields.displayName);
    }
    if (fields.confirmed !== undefined) {
      sets.push(`confirmed = $${index++}`);
      values.push(fields.confirmed);
    }
    if (fields.rating !== undefined) {
      sets.push(`rating = $${index++}`);
      values.push(fields.rating);
    }
    if (sets.length === 0) return;
    values.push(id);
    await this.pool.query(`UPDATE accounts SET ${sets.join(', ')} WHERE id = $${index}`, values);
  }

  // Sign-in tokens -----------------------------------------------------------

  async createSession(token: string, userId: string): Promise<void> {
    await this.pool.query(`INSERT INTO sessions(token, user_id, created_at) VALUES($1, $2, $3)`, [
      token,
      userId,
      now(),
    ]);
  }

  async accountForToken(token: string): Promise<AccountRow | undefined> {
    const result = await this.pool.query(
      `SELECT a.id, a.email, a.password_hash, a.display_name, a.confirmed, a.rating, a.created_at
       FROM sessions s JOIN accounts a ON a.id = s.user_id WHERE s.token = $1`,
      [token],
    );
    return result.rows[0] ? this.mapAccount(result.rows[0]) : undefined;
  }

  async deleteSessionsForUser(userId: string): Promise<void> {
    await this.pool.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  }

  // Email codes --------------------------------------------------------------

  async createEmailCode(email: string, purpose: string, code: string, expiresAt: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO email_codes(email, purpose, code, expires_at, used, tries, created_at) VALUES($1, $2, $3, $4, false, 0, $5)`,
      [email, purpose, code, expiresAt, now()],
    );
  }

  async latestEmailCode(email: string, purpose: string): Promise<EmailCodeRow | undefined> {
    const result = await this.pool.query(
      `SELECT id, email, purpose, code, expires_at, used, tries, created_at
       FROM email_codes WHERE email = $1 AND purpose = $2 ORDER BY id DESC LIMIT 1`,
      [email, purpose],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      id: Number(row.id),
      email: row.email,
      purpose: row.purpose,
      code: row.code,
      expiresAt: Number(row.expires_at),
      used: row.used,
      tries: Number(row.tries),
      createdAt: Number(row.created_at),
    };
  }

  async incrementCodeTries(id: number): Promise<void> {
    await this.pool.query(`UPDATE email_codes SET tries = tries + 1 WHERE id = $1`, [id]);
  }

  async markCodeUsed(id: number): Promise<void> {
    await this.pool.query(`UPDATE email_codes SET used = true WHERE id = $1`, [id]);
  }

  // Emails -------------------------------------------------------------------

  async recordEmail(to: string, subject: string, text: string): Promise<void> {
    await this.pool.query(`INSERT INTO emails(recipient, subject, text, created_at) VALUES($1, $2, $3, $4)`, [
      to,
      subject,
      text,
      now(),
    ]);
  }

  async listEmails(to: string): Promise<{ to: string; subject: string; text: string }[]> {
    const result = await this.pool.query(
      `SELECT recipient, subject, text FROM emails WHERE recipient = $1 ORDER BY id`,
      [to],
    );
    return result.rows.map((row) => ({ to: row.recipient, subject: row.subject, text: row.text }));
  }

  // Invitations --------------------------------------------------------------

  async addInvitation(tableId: string, email: string, userId: string, creatorId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO invitations(table_id, email, user_id, creator_id, created_at) VALUES($1, $2, $3, $4, $5)
       ON CONFLICT(table_id, email) DO UPDATE SET created_at = EXCLUDED.created_at, creator_id = EXCLUDED.creator_id`,
      [tableId, email, userId, creatorId, now()],
    );
  }

  async invitationsFor(userId: string): Promise<(InvitationRow & { creatorName: string })[]> {
    const result = await this.pool.query(
      `SELECT i.id, i.table_id, i.email, i.user_id, i.creator_id, i.created_at, a.display_name AS creator_name
       FROM invitations i
       JOIN tables t ON t.id = i.table_id
       JOIN matches m ON m.id = t.match_id
       JOIN accounts a ON a.id = i.creator_id
       WHERE i.user_id = $1 AND m.status = 'waiting'
       ORDER BY i.id DESC`,
      [userId],
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      tableId: row.table_id,
      email: row.email,
      userId: row.user_id,
      creatorId: row.creator_id,
      createdAt: Number(row.created_at),
      creatorName: row.creator_name,
    }));
  }

  async isInvited(tableId: string, userId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM invitations WHERE table_id = $1 AND user_id = $2 LIMIT 1`,
      [tableId, userId],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  async countInvitationSends(userId: string, since: number): Promise<number> {
    const result = await this.pool.query(
      `SELECT count(*)::int AS count FROM invitation_sends WHERE user_id = $1 AND sent_at > $2`,
      [userId, since],
    );
    return Number(result.rows[0].count);
  }

  async recordInvitationSend(userId: string): Promise<void> {
    await this.pool.query(`INSERT INTO invitation_sends(user_id, sent_at) VALUES($1, $2)`, [userId, now()]);
  }

  // Matches and tables -------------------------------------------------------

  async createMatch(match: MatchRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO matches(id, table_id, status, winner, rated, seats, rating_changes, created_at, started_at, finished_at)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT(id) DO NOTHING`,
      [
        match.id,
        match.tableId,
        match.status,
        match.winner,
        match.rated,
        JSON.stringify(match.seats),
        match.ratingChanges ? JSON.stringify(match.ratingChanges) : null,
        match.createdAt,
        match.startedAt,
        match.finishedAt,
      ],
    );
  }

  async getMatch(id: string): Promise<MatchRow | undefined> {
    const result = await this.pool.query(`SELECT * FROM matches WHERE id = $1`, [id]);
    return result.rows[0] ? this.mapMatch(result.rows[0]) : undefined;
  }

  private mapMatch(row: Record<string, unknown>): MatchRow {
    return {
      id: row.id as string,
      tableId: row.table_id as string,
      status: row.status as MatchRow['status'],
      winner: row.winner === null ? null : Number(row.winner),
      rated: row.rated as boolean,
      seats: row.seats as MatchSeatRow[],
      ratingChanges: (row.rating_changes as RatingChange[] | null) ?? null,
      createdAt: Number(row.created_at),
      startedAt: row.started_at === null ? null : Number(row.started_at),
      finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    };
  }

  async markMatchPlaying(id: string, seats: MatchSeatRow[], rated: boolean): Promise<void> {
    await this.pool.query(
      `UPDATE matches SET status = 'playing', seats = $2, rated = $3, started_at = $4 WHERE id = $1 AND status = 'waiting'`,
      [id, JSON.stringify(seats), rated, now()],
    );
  }

  async createTable(record: TableRecord): Promise<void> {
    const timestamp = now();
    await this.pool.query(
      `INSERT INTO tables(id, match_id, seats, settings, match_state, test, next_deck, first_leader, private, creator_id, timeout, created_at, updated_at)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
       ON CONFLICT(id) DO UPDATE SET seats = EXCLUDED.seats, settings = EXCLUDED.settings,
         match_state = EXCLUDED.match_state, next_deck = EXCLUDED.next_deck, timeout = EXCLUDED.timeout,
         updated_at = EXCLUDED.updated_at`,
      [
        record.id,
        record.matchId,
        JSON.stringify(record.seats),
        JSON.stringify(record.settings),
        JSON.stringify(record.match.toJSON()),
        record.test,
        record.nextDeck ? JSON.stringify(record.nextDeck) : null,
        record.firstLeader ?? null,
        record.private ?? false,
        record.creatorId ?? null,
        record.timeout ? JSON.stringify(record.timeout) : null,
        timestamp,
      ],
    );
    await this.createMatch({
      id: record.matchId,
      tableId: record.id,
      status: 'waiting',
      winner: null,
      rated: false,
      seats: record.seats.map((seat) => ({ kind: seat.kind, userId: seat.userId, name: seat.name })),
      ratingChanges: null,
      createdAt: timestamp,
      startedAt: null,
      finishedAt: null,
    });
  }

  /** Persist the table and, when the match is over, apply ratings atomically (R47). */
  async saveTable(record: TableRecord): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE tables SET seats = $2, settings = $3, match_state = $4, next_deck = $5, timeout = $6, updated_at = $7 WHERE id = $1`,
        [
          record.id,
          JSON.stringify(record.seats),
          JSON.stringify(record.settings),
          JSON.stringify(record.match.toJSON()),
          record.nextDeck ? JSON.stringify(record.nextDeck) : null,
          record.timeout ? JSON.stringify(record.timeout) : null,
          now(),
        ],
      );
      if (record.match.phase === 'matchOver') {
        await this.finishMatch(client, record);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async finishMatch(client: pg.PoolClient, record: TableRecord): Promise<void> {
    const result = await client.query(`SELECT * FROM matches WHERE id = $1 FOR UPDATE`, [record.matchId]);
    const row = result.rows[0];
    if (!row) return;
    if (row.status === 'finished') return;
    const winner = record.match.winner;
    if (!row.rated || winner === null) {
      await client.query(
        `UPDATE matches SET status = 'finished', winner = $2, rating_changes = '[]'::jsonb, finished_at = $3 WHERE id = $1`,
        [record.matchId, winner, now()],
      );
      return;
    }
    const seats = row.seats as MatchSeatRow[];
    const winnerSeats = winner === 0 ? [0, 2] : [1, 3];
    const loserSeats = winner === 0 ? [1, 3] : [0, 2];
    const ratings = new Map<string, number>();
    for (const seat of seats) {
      if (!seat.userId) continue;
      const account = await client.query(`SELECT rating FROM accounts WHERE id = $1 FOR UPDATE`, [seat.userId]);
      if (account.rows[0]) ratings.set(seat.userId, Number(account.rows[0].rating));
    }
    const winnerRatings = winnerSeats.map((seat) => ratings.get(seats[seat].userId!) ?? 1500);
    const loserRatings = loserSeats.map((seat) => ratings.get(seats[seat].userId!) ?? 1500);
    const winnersAverage = (winnerRatings[0] + winnerRatings[1]) / 2;
    const losersAverage = (loserRatings[0] + loserRatings[1]) / 2;
    const expected = 1 / (1 + 10 ** ((losersAverage - winnersAverage) / 400));
    const d = Math.floor(32 * (1 - expected) + 0.5);
    const changes: RatingChange[] = [];
    for (let seat = 0; seat < 4; seat++) {
      const userId = seats[seat].userId!;
      const before = ratings.get(userId) ?? 1500;
      const after = winnerSeats.includes(seat) ? before + d : before - d;
      await client.query(`UPDATE accounts SET rating = $2 WHERE id = $1`, [userId, after]);
      changes.push({ userId, before, after });
    }
    await client.query(
      `UPDATE matches SET status = 'finished', winner = $2, rating_changes = $3, finished_at = $4 WHERE id = $1`,
      [record.matchId, winner, JSON.stringify(changes), now()],
    );
  }

  async listTables(): Promise<TableRecord[]> {
    const result = await this.pool.query(`SELECT * FROM tables`);
    return result.rows.map((row) => this.rowToRecord(row));
  }

  async getTable(id: string): Promise<TableRecord | undefined> {
    const result = await this.pool.query(`SELECT * FROM tables WHERE id = $1`, [id]);
    return result.rows[0] ? this.rowToRecord(result.rows[0]) : undefined;
  }

  private rowToRecord(row: TableRow): TableRecord {
    return {
      id: row.id,
      matchId: row.match_id,
      seats: row.seats,
      settings: row.settings,
      match: Match.fromJSON(row.match_state),
      test: row.test,
      nextDeck: row.next_deck,
      firstLeader: row.first_leader ?? undefined,
      private: row.private,
      creatorId: row.creator_id ?? undefined,
      timeout: row.timeout ?? null,
    };
  }

  async deleteTable(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM tables WHERE id = $1`, [id]);
    await this.pool.query(`DELETE FROM matches WHERE table_id = $1`, [id]);
    await this.pool.query(`DELETE FROM invitations WHERE table_id = $1`, [id]);
  }
}

export class PostgresStore implements Store {
  constructor(readonly db: Db) {}

  async create(record: TableRecord): Promise<void> {
    await this.db.createTable(record);
  }

  async get(id: string): Promise<TableRecord | undefined> {
    return this.db.getTable(id);
  }

  async list(): Promise<TableRecord[]> {
    return this.db.listTables();
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteTable(id);
  }

  async save(record: TableRecord): Promise<void> {
    await this.db.saveTable(record);
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}