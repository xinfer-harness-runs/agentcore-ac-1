import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import type { CardCode, Rank } from '../rules/cards.js';
import { RANKS, countCards, createDeck, parseCard, shuffle } from '../rules/cards.js';
import { Match } from '../rules/match.js';
import { BOT_NAMES, Table } from './table.js';
import type { SeatTransport } from './table.js';
import { MemoryStore } from './store.js';
import type { SeatConfig, Store, TableRecord, TableSettings } from './store.js';
import { Db, PostgresStore } from './db.js';
import type { AccountRow } from './db.js';
import {
  createMailer,
  emailProviderEnabled,
  generateCode,
  hashPassword,
  invitationEmail,
  newToken,
  normalizeEmail,
  resetCodeEmail,
  signupCodeEmail,
  turnstileSecret,
  turnstileSiteKey,
  verifyPassword,
  verifyTurnstile,
} from './auth.js';
import type { Mailer } from './auth.js';

export interface GameServerOptions {
  port?: number;
  testMode?: boolean;
  buildLabel?: string;
  store?: Store;
  db?: Db;
}

interface TokenEntry {
  table: Table;
  seat: number;
}

const LEVEL_SET = new Set<string>(RANKS);

function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  response.end(text);
}

function notFound(response: ServerResponse): void {
  json(response, 404, { error: 'not found' });
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function validDeck(deck: unknown): deck is CardCode[] {
  if (!Array.isArray(deck) || deck.length !== 108) return false;
  const counts = countCards(deck as CardCode[]);
  for (const [card, count] of counts) {
    if (!parseCard(card) || count > 2) return false;
  }
  return true;
}

export class GameServer {
  readonly store: Store;
  readonly testMode: boolean;
  readonly buildLabel: string;
  readonly db: Db | null;
  readonly mailer: Mailer;
  port: number;
  private readonly httpServer = createHttpServer();
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly tables = new Map<string, Table>();
  private readonly tokens = new Map<string, TokenEntry>();
  private tableCounter = 0;
  private matchCounter = 0;
  private listening = false;
  private shuttingDown = false;
  private ownsDb = false;
  private readonly lastPong = new Map<WebSocket, number>();
  private readonly pingTimer: ReturnType<typeof setInterval>;

  constructor(options: GameServerOptions = {}) {
    this.port = options.port ?? 3000;
    this.testMode = options.testMode ?? process.env.TEST_MODE === '1';
    this.buildLabel = options.buildLabel ?? process.env.BUILD_LABEL ?? '';
    if (options.db) {
      this.db = options.db;
    } else {
      this.db = null;
    }
    this.store = options.store ?? (this.db ? new PostgresStore(this.db) : new MemoryStore());
    this.store = options.store ?? (this.db ? new PostgresStore(this.db) : new MemoryStore());
    this.mailer = createMailer(this.db ?? undefined);
    this.pingTimer = setInterval(() => this.pingSeats(), 15_000);
    this.pingTimer.unref?.();
    this.httpServer.on('request', (request, response) => {
      void this.handleHttp(request, response).catch(() => {
        if (!response.headersSent) json(response, 500, { error: 'server error' });
        else response.end();
      });
    });
    this.httpServer.on('upgrade', (request, socket, head) => this.handleUpgrade(request, socket, head));
  }

  async listen(): Promise<void> {
    if (this.listening) return;
    if (this.db) {
      await this.db.migrate();
      await this.restoreTables();
    }
    await new Promise<void>((resolve) => {
      this.httpServer.listen(this.port, '0.0.0.0', () => resolve());
    });
    const address = this.httpServer.address();
    if (address && typeof address === 'object') this.port = address.port;
    this.listening = true;
  }

  private async restoreTables(): Promise<void> {
    const records = await this.store.list();
    for (const record of records) {
      const table = new Table({
        id: record.id,
        matchId: record.matchId,
        seats: record.seats,
        settings: record.settings,
        match: record.match,
        test: record.test,
        nextDeck: record.nextDeck,
        isPrivate: record.private ?? false,
        creatorId: record.creatorId ?? null,
        timeout: record.timeout ?? null,
        onChange: (changed) => this.persistTable(changed),
      });
      this.tables.set(table.id, table);
      for (let seat = 0; seat < 4; seat++) {
        this.tokens.set(table.seats[seat].token, { table, seat });
      }
      table.resume();
    }
  }

  private pingSeats(): void {
    const now = Date.now();
    for (const ws of this.wss.clients) {
      const last = this.lastPong.get(ws) ?? now;
      if (now - last >= 60_000) {
        this.lastPong.delete(ws);
        ws.terminate();
        continue;
      }
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }

  /** R46: /health answers 503 from SIGTERM until the server stops. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await this.close();
  }

  async close(): Promise<void> {
    clearInterval(this.pingTimer);
    for (const table of this.tables.values()) table.close();
    this.tables.clear();
    this.tokens.clear();
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    if (!this.listening) return;
    await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
    this.listening = false;
    if (this.ownsDb && this.db) await this.db.close();
  }

  private newToken(): string {
    return `st_${randomBytes(18).toString('base64url')}`;
  }

  private async createTable(options: {
    seats: { kind: 'open' | 'bot' | 'model' | 'user'; name: string; userId?: string }[];
    levels?: [Rank, Rank];
    levelTeam?: 0 | 1;
    firstLeader?: number;
    clockSeconds?: number;
    botDelayMs?: number;
    aiModel?: string;
    test: boolean;
    deck?: CardCode[];
    autoStart: boolean;
    isPrivate?: boolean;
    creatorId?: string;
  }): Promise<Table> {
    const tableNumber = this.db ? await this.db.nextCounter('table') : ++this.tableCounter;
    const matchNumber = this.db ? await this.db.nextCounter('match') : ++this.matchCounter;
    const id = `t${tableNumber}`;
    const matchId = `m${matchNumber}`;
    const seatConfigs: SeatConfig[] = options.seats.map((seat) => ({
      kind: seat.kind,
      name: seat.name,
      userId: seat.userId,
      token: this.newToken(),
    }));
    const settings: TableSettings = {
      clockSeconds: options.clockSeconds ?? 30,
      botDelayMs: options.botDelayMs ?? 800,
      aiModel: options.aiModel,
    };
    const match = new Match({
      levels: options.levels ?? ['2', '2'],
      levelTeam: options.levelTeam ?? 0,
      firstLeader: options.firstLeader,
    });
    const table = new Table({
      id,
      matchId,
      seats: seatConfigs,
      settings,
      match,
      test: options.test,
      nextDeck: options.deck ?? null,
      isPrivate: options.isPrivate ?? false,
      creatorId: options.creatorId ?? null,
      onChange: (changed) => this.persistTable(changed),
    });
    this.tables.set(id, table);
    await this.store.create({
      id,
      matchId,
      seats: seatConfigs,
      settings,
      match,
      test: options.test,
      nextDeck: options.deck ?? null,
      firstLeader: options.firstLeader,
      private: options.isPrivate ?? false,
      creatorId: options.creatorId,
    });
    for (let seat = 0; seat < 4; seat++) {
      this.tokens.set(seatConfigs[seat].token, { table, seat });
    }
    if (options.autoStart) {
      await table.startFirstHand(options.deck, options.firstLeader);
      await this.persistTable(table);
    }
    return table;
  }

  private tableRecord(table: Table): TableRecord {
    return {
      id: table.id,
      matchId: table.matchId,
      seats: table.seats,
      settings: table.settings,
      match: table.match,
      test: table.test,
      nextDeck: table.nextDeck,
      firstLeader: table.match.stateFor(0).turn ?? undefined,
      private: table.isPrivate,
      creatorId: table.creatorId ?? undefined,
      timeout: table.timeout,
    };
  }

  private async persistTable(table: Table): Promise<void> {
    if (this.store instanceof PostgresStore) {
      await this.store.save(this.tableRecord(table));
    }
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token') ?? '';
    const entry = this.tokens.get(token);
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      if (!entry) {
        ws.close(4000, 'unknown token');
        return;
      }
      const { table, seat } = entry;
      this.lastPong.set(ws, Date.now());
      ws.on('pong', () => this.lastPong.set(ws, Date.now()));
      const transport: SeatTransport = {
        send: (data) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > 8 * 1024 * 1024) {
            ws.terminate();
            return;
          }
          try {
            ws.send(data);
          } catch {
            ws.terminate();
          }
        },
        close: (code, reason) => ws.close(code, reason),
      };
      ws.on('message', (data) => table.handleMessage(seat, data.toString()));
      ws.on('close', () => {
        this.lastPong.delete(ws);
        table.detach(seat, transport);
      });
      ws.on('error', () => {
        this.lastPong.delete(ws);
        table.detach(seat, transport);
      });
      table.attach(seat, transport);
    });
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (path === '/health' && request.method === 'GET') {
      if (this.shuttingDown) {
        json(response, 503, { ok: false });
      } else {
        json(response, 200, { ok: true });
      }
      return;
    }

    if (path.startsWith('/test/')) {
      if (!this.testMode) {
        notFound(response);
        return;
      }
      await this.handleTest(request, response, path);
      return;
    }

    if (path.startsWith('/api/')) {
      const handled = await this.handleApi(request, response, path);
      if (handled) return;
    }

    if (path === '/api/quick-table' && request.method === 'POST') {
      const body = (await readBody(request).catch(() => null)) as { displayName?: unknown } | null;
      if (!body || typeof body !== 'object') {
        json(response, 400, { error: 'bad request' });
        return;
      }
      const displayName =
        typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim().slice(0, 40) : 'Player';
      const account = await this.requireAccount(request);
      const table = await this.createTable({
        seats: [
          account
            ? { kind: 'user', name: account.displayName, userId: account.id }
            : { kind: 'open', name: displayName },
          { kind: 'bot', name: 'bot' },
          { kind: 'bot', name: 'bot' },
          { kind: 'bot', name: 'bot' },
        ],
        test: false,
        autoStart: true,
        botDelayMs: 400,
      });
      json(response, 200, {
        tableId: table.id,
        matchId: table.matchId,
        seat: 0,
        seatToken: table.seats[0].token,
      });
      return;
    }

    if (request.method === 'GET') {
      this.serveWeb(path, response);
      return;
    }
    notFound(response);
  }

  private async requireAccount(request: IncomingMessage): Promise<AccountRow | null> {
    if (!this.db) return null;
    const header = request.headers.authorization ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (!match) return null;
    return (await this.db.accountForToken(match[1])) ?? null;
  }

  private async handleApi(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<boolean> {
    if (!this.db) {
      if (path === '/api/quick-table') return false;
      json(response, 503, { error: 'database not configured' });
      return true;
    }
    if (path === '/api/me' && request.method === 'GET') {
      const account = await this.requireAccount(request);
      if (!account) {
        json(response, 401, { error: 'sign in required' });
        return true;
      }
      json(response, 200, {
        userId: account.id,
        email: account.email,
        displayName: account.displayName,
        rating: account.rating,
      });
      return true;
    }
    if (request.method === 'GET') {
      const userMatch = /^\/api\/users\/([^/]+)$/.exec(path);
      if (userMatch) {
        const account = await this.db.getAccountById(userMatch[1]);
        if (!account) {
          json(response, 404, { error: 'no such user' });
          return true;
        }
        json(response, 200, { userId: account.id, displayName: account.displayName, rating: account.rating });
        return true;
      }
      const matchMatch = /^\/api\/matches\/([^/]+)$/.exec(path);
      if (matchMatch) {
        const match = await this.db.getMatch(matchMatch[1]);
        if (!match) {
          json(response, 404, { error: 'no such match' });
          return true;
        }
        json(response, 200, {
          matchId: match.id,
          tableId: match.tableId,
          status: match.status,
          winner: match.winner,
          rated: match.rated,
          seats: match.seats,
          ratingChanges: match.ratingChanges ?? [],
        });
        return true;
      }
      if (path === '/api/invitations') {
        const account = await this.requireAccount(request);
        if (!account) {
          json(response, 401, { error: 'sign in required' });
          return true;
        }
        const invitations = await this.db.invitationsFor(account.id);
        json(
          response,
          200,
          invitations.map((invitation) => ({
            tableId: invitation.tableId,
            creatorId: invitation.creatorId,
            creatorName: invitation.creatorName,
          })),
        );
        return true;
      }
      const tableMatch = /^\/api\/tables\/([^/]+)$/.exec(path);
      if (tableMatch) {
        const account = await this.requireAccount(request);
        if (!account) {
          json(response, 401, { error: 'sign in required' });
          return true;
        }
        const table = this.tables.get(tableMatch[1]);
        if (!table || !table.isPrivate) {
          json(response, 404, { error: 'no such table' });
          return true;
        }
        const invited = await this.db.isInvited(table.id, account.id);
        const seat = table.seats.findIndex((entry) => entry.userId === account.id);
        if (!invited && seat < 0 && table.creatorId !== account.id) {
          json(response, 403, { error: 'not invited' });
          return true;
        }
        const match = await this.db.getMatch(table.matchId);
        json(response, 200, {
          tableId: table.id,
          matchId: table.matchId,
          creatorId: table.creatorId,
          status: match?.status ?? 'waiting',
          seat: seat >= 0 ? seat : null,
          seatToken: seat >= 0 ? table.seats[seat].token : null,
          seats: table.seats.map((entry) => ({
            kind: entry.kind,
            name: entry.name,
            userId: entry.userId ?? null,
          })),
        });
        return true;
      }
      return false;
    }
    if (request.method !== 'POST') return false;

    if (path === '/api/signup' || path === '/api/signin' || path === '/api/password/forgot') {
      const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
      const secret = turnstileSecret();
      if (secret) {
        const token = typeof body?.turnstileToken === 'string' ? body.turnstileToken : '';
        if (!(await verifyTurnstile(secret, token))) {
          json(response, 403, { error: 'human check failed' });
          return true;
        }
      }
      if (path === '/api/signup') {
        await this.handleSignup(response, body);
        return true;
      }
      if (path === '/api/signin') {
        await this.handleSignin(response, body);
        return true;
      }
      await this.handleForgot(response, body);
      return true;
    }
    if (path === '/api/signup/confirm') {
      const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
      await this.handleSignupConfirm(response, body);
      return true;
    }
    if (path === '/api/password/reset') {
      const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
      await this.handlePasswordReset(response, body);
      return true;
    }
    if (path === '/api/tables' && request.method === 'POST') {
      await this.handleCreatePrivateTable(request, response);
      return true;
    }
    const inviteMatch = /^\/api\/tables\/([^/]+)\/invite$/.exec(path);
    if (inviteMatch) {
      await this.handleInvite(request, response, inviteMatch[1]);
      return true;
    }
    const joinMatch = /^\/api\/tables\/([^/]+)\/join$/.exec(path);
    if (joinMatch) {
      await this.handleJoin(request, response, joinMatch[1]);
      return true;
    }
    const aiMatch = /^\/api\/tables\/([^/]+)\/seats\/([0-3])\/ai$/.exec(path);
    if (aiMatch) {
      await this.handleAiSeat(request, response, aiMatch[1], Number(aiMatch[2]));
      return true;
    }
    const startMatch = /^\/api\/tables\/([^/]+)\/start$/.exec(path);
    if (startMatch) {
      await this.handleStartTable(request, response, startMatch[1]);
      return true;
    }
    return false;
  }

  private bodyFields(body: Record<string, unknown> | null): {
    email: string;
    password: string;
    displayName: string;
  } {
    return {
      email: normalizeEmail(typeof body?.email === 'string' ? body.email : ''),
      password: typeof body?.password === 'string' ? body.password : '',
      displayName: typeof body?.displayName === 'string' ? body.displayName.trim().slice(0, 40) : '',
    };
  }

  private validEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+$/.test(email);
  }

  private async handleSignup(
    response: ServerResponse,
    body: Record<string, unknown> | null,
  ): Promise<void> {
    const { email, password, displayName } = this.bodyFields(body);
    if (!this.validEmail(email) || password.length < 8) {
      json(response, 400, { error: 'email and a password of at least 8 characters are needed' });
      return;
    }
    const provider = emailProviderEnabled();
    const existing = await this.db!.getAccountByEmail(email);
    if (existing?.confirmed) {
      json(response, 409, { error: 'email is taken' });
      return;
    }
    let userId: string;
    if (existing) {
      userId = existing.id;
      await this.db!.updateAccount(userId, {
        passwordHash: hashPassword(password),
        displayName: displayName || existing.displayName,
        confirmed: !provider,
      });
    } else {
      userId = `u${await this.db!.nextCounter('account')}`;
      await this.db!.createAccount({
        id: userId,
        email,
        passwordHash: hashPassword(password),
        displayName: displayName || email.split('@')[0] || 'Player',
        confirmed: !provider,
        rating: 1500,
        createdAt: Date.now(),
      });
    }
    if (provider) await this.sendCode(email, 'signup');
    json(response, 201, { userId });
  }

  private async sendCode(email: string, purpose: 'signup' | 'reset'): Promise<void> {
    const code = generateCode();
    await this.db!.createEmailCode(email, purpose, code, Date.now() + 10 * 60 * 1000);
    const message = purpose === 'signup' ? signupCodeEmail(code) : resetCodeEmail(code);
    await this.mailer.send(email, message.subject, message.text);
  }

  private async consumeCode(
    email: string,
    purpose: 'signup' | 'reset',
    code: string,
  ): Promise<boolean> {
    const record = await this.db!.latestEmailCode(email, purpose);
    if (!record || record.used || record.expiresAt <= Date.now() || record.tries >= 5) return false;
    if (record.code !== code) {
      await this.db!.incrementCodeTries(record.id);
      return false;
    }
    await this.db!.markCodeUsed(record.id);
    return true;
  }

  private async handleSignupConfirm(
    response: ServerResponse,
    body: Record<string, unknown> | null,
  ): Promise<void> {
    if (!emailProviderEnabled()) {
      json(response, 404, { error: 'no email provider' });
      return;
    }
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const code = typeof body?.code === 'string' ? body.code : '';
    if (!(await this.consumeCode(email, 'signup', code))) {
      json(response, 400, { error: 'invalid code' });
      return;
    }
    const account = await this.db!.getAccountByEmail(email);
    if (!account) {
      json(response, 400, { error: 'invalid code' });
      return;
    }
    await this.db!.updateAccount(account.id, { confirmed: true });
    json(response, 200, { ok: true });
  }

  private async handleSignin(
    response: ServerResponse,
    body: Record<string, unknown> | null,
  ): Promise<void> {
    const { email, password } = this.bodyFields(body);
    const account = await this.db!.getAccountByEmail(email);
    if (!account || !verifyPassword(password, account.passwordHash)) {
      json(response, 401, { error: 'email or password is wrong' });
      return;
    }
    if (!account.confirmed) {
      json(response, 403, { error: 'account is not confirmed' });
      return;
    }
    const token = newToken('at');
    await this.db!.createSession(token, account.id);
    json(response, 200, { token, userId: account.id });
  }

  private async handleForgot(
    response: ServerResponse,
    body: Record<string, unknown> | null,
  ): Promise<void> {
    if (!emailProviderEnabled()) {
      json(response, 404, { error: 'no email provider' });
      return;
    }
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const account = await this.db!.getAccountByEmail(email);
    if (account) await this.sendCode(email, 'reset');
    json(response, 200, { ok: true });
  }

  private async handlePasswordReset(
    response: ServerResponse,
    body: Record<string, unknown> | null,
  ): Promise<void> {
    if (!emailProviderEnabled()) {
      json(response, 404, { error: 'no email provider' });
      return;
    }
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const code = typeof body?.code === 'string' ? body.code : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (password.length < 8) {
      json(response, 400, { error: 'password is too short' });
      return;
    }
    if (!(await this.consumeCode(email, 'reset', code))) {
      json(response, 400, { error: 'invalid code' });
      return;
    }
    const account = await this.db!.getAccountByEmail(email);
    if (!account) {
      json(response, 400, { error: 'invalid code' });
      return;
    }
    await this.db!.updateAccount(account.id, { passwordHash: hashPassword(password) });
    await this.db!.deleteSessionsForUser(account.id);
    json(response, 200, { ok: true });
  }

  private async handleCreatePrivateTable(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const account = await this.requireAccount(request);
    if (!account) {
      json(response, 401, { error: 'sign in required' });
      return;
    }
    const table = await this.createTable({
      seats: [
        { kind: 'user', name: account.displayName, userId: account.id },
        { kind: 'open', name: '' },
        { kind: 'open', name: '' },
        { kind: 'open', name: '' },
      ],
      test: false,
      autoStart: false,
      isPrivate: true,
      creatorId: account.id,
    });
    json(response, 201, { tableId: table.id, seat: 0, seatToken: table.seats[0].token });
  }

  private async privateTableFor(
    request: IncomingMessage,
    response: ServerResponse,
    tableId: string,
    creatorOnly: boolean,
  ): Promise<{ table: Table; account: AccountRow } | null> {
    const account = await this.requireAccount(request);
    if (!account) {
      json(response, 401, { error: 'sign in required' });
      return null;
    }
    const table = this.tables.get(tableId);
    if (!table || !table.isPrivate) {
      json(response, 404, { error: 'no such table' });
      return null;
    }
    if (creatorOnly && table.creatorId !== account.id) {
      json(response, 403, { error: 'only the creator may do that' });
      return null;
    }
    return { table, account };
  }

  private async handleInvite(
    request: IncomingMessage,
    response: ServerResponse,
    tableId: string,
  ): Promise<void> {
    const account = await this.requireAccount(request);
    if (!account) {
      json(response, 401, { error: 'sign in required' });
      return;
    }
    const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
    const provider = emailProviderEnabled();
    const secret = turnstileSecret();
    if (provider && secret) {
      const token = typeof body?.turnstileToken === 'string' ? body.turnstileToken : '';
      if (!(await verifyTurnstile(secret, token))) {
        json(response, 403, { error: 'human check failed' });
        return;
      }
    }
    const found = await this.privateTableFor(request, response, tableId, true);
    if (!found) return;
    const { table } = found;
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const invitee = await this.db!.getAccountByEmail(email);
    if (!invitee) {
      json(response, 404, { error: 'no account with that email' });
      return;
    }
    if (provider) {
      const sent = await this.db!.countInvitationSends(account.id, Date.now() - 60 * 60 * 1000);
      if (sent >= 16) {
        json(response, 429, { error: 'invitation limit reached' });
        return;
      }
    }
    await this.db!.addInvitation(table.id, email, invitee.id, account.id);
    if (provider) {
      await this.db!.recordInvitationSend(account.id);
      const host = request.headers.host ?? `127.0.0.1:${this.port}`;
      const message = invitationEmail(account.displayName, table.id, `http://${host}`);
      await this.mailer.send(email, message.subject, message.text);
    }
    json(response, 200, { ok: true });
  }

  private async handleJoin(
    request: IncomingMessage,
    response: ServerResponse,
    tableId: string,
  ): Promise<void> {
    const found = await this.privateTableFor(request, response, tableId, false);
    if (!found) return;
    const { table, account } = found;
    const already = table.seats.findIndex((seat) => seat.userId === account.id);
    if (already >= 0) {
      json(response, 200, { seat: already, seatToken: table.seats[already].token });
      return;
    }
    if (!(await this.db!.isInvited(table.id, account.id))) {
      json(response, 403, { error: 'not invited' });
      return;
    }
    const seat = table.seats.findIndex((entry) => entry.kind === 'open');
    if (seat < 0) {
      json(response, 409, { error: 'table is full' });
      return;
    }
    const config: SeatConfig = {
      kind: 'user',
      name: account.displayName,
      userId: account.id,
      token: table.seats[seat].token,
    };
    table.setSeat(seat, config);
    await this.persistTable(table);
    json(response, 200, { seat, seatToken: config.token });
  }

  private async handleAiSeat(
    request: IncomingMessage,
    response: ServerResponse,
    tableId: string,
    seat: number,
  ): Promise<void> {
    const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
    const found = await this.privateTableFor(request, response, tableId, true);
    if (!found) return;
    const { table } = found;
    if (table.seats[seat].kind !== 'open') {
      json(response, 409, { error: 'seat is taken' });
      return;
    }
    const kind = body?.kind === 'model' ? 'model' : body?.kind === 'bot' ? 'bot' : null;
    if (!kind) {
      json(response, 400, { error: 'kind must be bot or model' });
      return;
    }
    table.setSeat(seat, {
      kind,
      name: kind === 'model' ? 'AI player' : 'bot',
      token: table.seats[seat].token,
    });
    await this.persistTable(table);
    json(response, 200, { ok: true });
  }

  private async handleStartTable(
    request: IncomingMessage,
    response: ServerResponse,
    tableId: string,
  ): Promise<void> {
    const found = await this.privateTableFor(request, response, tableId, true);
    if (!found) return;
    const { table } = found;
    if (table.seats.some((seat) => seat.kind === 'open')) {
      json(response, 409, { error: 'all four seats must be filled' });
      return;
    }
    const match = await this.db!.getMatch(table.matchId);
    if (match && match.status === 'finished') {
      json(response, 409, { error: 'match has already started' });
      return;
    }
    if (table.match.phase !== 'waiting') {
      json(response, 409, { error: 'match has already started' });
      return;
    }
    const rated = table.seats.every((seat) => seat.kind === 'user' && Boolean(seat.userId));
    await this.db!.markMatchPlaying(
      table.matchId,
      table.seats.map((seat) => ({ kind: seat.kind, userId: seat.userId, name: seat.name })),
      rated,
    );
    await table.startFirstHand();
    await this.persistTable(table);
    json(response, 200, { matchId: table.matchId });
  }

  private async handleTest(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (path === '/test/reset' && request.method === 'POST') {
      for (const table of this.tables.values()) table.close();
      this.tables.clear();
      this.tokens.clear();
      if (this.db) await this.db.reset();
      json(response, 200, { ok: true });
      return;
    }
    if (path === '/test/emails' && request.method === 'GET') {
      if (process.env.EMAIL_PROVIDER !== 'test' || !this.db) {
        notFound(response);
        return;
      }
      const url = new URL(request.url ?? '/', 'http://localhost');
      const to = normalizeEmail(url.searchParams.get('to') ?? '');
      json(response, 200, await this.db.listEmails(to));
      return;
    }
    if (path === '/test/tables' && request.method === 'POST') {
      const body = (await readBody(request).catch(() => null)) as Record<string, unknown> | null;
      if (!body || !Array.isArray(body.seats) || body.seats.length !== 4) {
        json(response, 400, { error: 'seats are required' });
        return;
      }
      const seats: { kind: 'open' | 'bot' | 'model' | 'user'; name: string; userId?: string }[] = [];
      for (const entry of body.seats) {
        if (entry === 'open') seats.push({ kind: 'open', name: 'Player' });
        else if (entry === 'bot') seats.push({ kind: 'bot', name: 'bot' });
        else if (entry === 'model') seats.push({ kind: 'model', name: 'AI player' });
        else if (entry && typeof entry === 'object' && typeof (entry as { userId?: unknown }).userId === 'string') {
          seats.push({ kind: 'user', name: (entry as { userId: string }).userId, userId: (entry as { userId: string }).userId });
        } else {
          json(response, 400, { error: 'bad seat' });
          return;
        }
      }
      let levels: [Rank, Rank] | undefined;
      if (body.levels !== undefined) {
        if (
          !Array.isArray(body.levels) ||
          body.levels.length !== 2 ||
          !LEVEL_SET.has(body.levels[0] as string) ||
          !LEVEL_SET.has(body.levels[1] as string)
        ) {
          json(response, 400, { error: 'bad levels' });
          return;
        }
        levels = [body.levels[0] as Rank, body.levels[1] as Rank];
      }
      const levelTeam = body.levelTeam === 1 ? 1 : 0;
      if (body.deck !== undefined && !validDeck(body.deck)) {
        json(response, 400, { error: 'bad deck' });
        return;
      }
      const firstLeader =
        typeof body.firstLeader === 'number' && Number.isInteger(body.firstLeader) && body.firstLeader >= 0 && body.firstLeader <= 3
          ? body.firstLeader
          : undefined;
      const clockSeconds =
        typeof body.clockSeconds === 'number' && body.clockSeconds > 0 ? body.clockSeconds : undefined;
      const botDelayMs =
        typeof body.botDelayMs === 'number' && body.botDelayMs >= 0 ? body.botDelayMs : undefined;
      const table = await this.createTable({
        seats,
        levels,
        levelTeam,
        firstLeader,
        clockSeconds,
        botDelayMs,
        aiModel: typeof body.aiModel === 'string' ? body.aiModel : undefined,
        test: true,
        deck: body.deck as CardCode[] | undefined,
        autoStart: false,
      });
      const seatTokens = table.seats.map((seat) => (seat.kind === 'bot' || seat.kind === 'model' ? null : seat.token));
      json(response, 200, { tableId: table.id, matchId: table.matchId, seatTokens });
      return;
    }

    const deckMatch = /^\/test\/tables\/([^/]+)\/deck$/.exec(path);
    if (deckMatch && request.method === 'POST') {
      const table = this.tables.get(deckMatch[1]);
      if (!table) {
        notFound(response);
        return;
      }
      const body = (await readBody(request).catch(() => null)) as { deck?: unknown } | null;
      if (!body || !validDeck(body.deck)) {
        json(response, 400, { error: 'bad deck' });
        return;
      }
      table.nextDeck = [...(body.deck as CardCode[])];
      await this.persistTable(table);
      json(response, 200, { ok: true });
      return;
    }

    const startMatch = /^\/test\/tables\/([^/]+)\/start$/.exec(path);
    if (startMatch && request.method === 'POST') {
      const table = this.tables.get(startMatch[1]);
      if (!table) {
        notFound(response);
        return;
      }
      if (table.match.phase !== 'waiting' && table.match.phase !== 'handOver') {
        json(response, 409, { error: 'hand in progress' });
        return;
      }
      try {
        if (this.db) {
          const rated = table.seats.every((seat) => seat.kind === 'user' && Boolean(seat.userId));
          await this.db.markMatchPlaying(
            table.matchId,
            table.seats.map((seat) => ({ kind: seat.kind, userId: seat.userId, name: seat.name })),
            rated,
          );
        }
        await table.startNextHand();
        await this.persistTable(table);
        json(response, 200, { ok: true });
      } catch {
        json(response, 409, { error: 'cannot start' });
      }
      return;
    }

    const getMatch = /^\/test\/tables\/([^/]+)$/.exec(path);
    if (getMatch && request.method === 'GET') {
      if (!this.tables.has(getMatch[1])) {
        notFound(response);
        return;
      }
      json(response, 200, { copy: hostname() });
      return;
    }

    notFound(response);
  }

  private serveWeb(path: string, response: ServerResponse): void {
    const root = webRoot();
    let file: string;
    let type = 'text/html; charset=utf-8';
    if (path === '/') file = 'home.html';
    else if (path === '/about') file = 'about.html';
    else if (path === '/signup') file = 'signup.html';
    else if (path === '/signin') file = 'signin.html';
    else if (path === '/forgot-password') file = 'forgot-password.html';
    else if (/^\/tables\/[^/]+$/.test(path)) file = 'private.html';
    else if (/^\/play\/[^/]+$/.test(path)) file = 'table.html';
    else if (/^\/[a-z0-9-]+\.(css|js|svg|png)$/.test(path)) {
      file = path.slice(1);
      type = file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    } else {
      notFound(response);
      return;
    }
    let content: string;
    try {
      content = readFileSync(join(root, file), 'utf8');
    } catch {
      notFound(response);
      return;
    }
    if (file.endsWith('.html')) {
      const config = `<script>window.__BUILD_LABEL__=${JSON.stringify(this.buildLabel)};window.__EMAIL_PROVIDER__=${emailProviderEnabled()};window.__TURNSTILE_SITE_KEY__=${JSON.stringify(turnstileSiteKey() ?? '')};</script>`;
      content = content.includes('</head>') ? content.replace('</head>', `${config}</head>`) : config + content;
    }
    response.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(content) });
    response.end(content);
  }
}

function webRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, '..', 'web'), join(here, '..', 'src', 'web')];
  for (const candidate of candidates) {
    try {
      readFileSync(join(candidate, 'home.html'));
      return candidate;
    } catch {
      // try next
    }
  }
  return candidates[0];
}

export function createGameServer(options: GameServerOptions = {}): GameServer {
  return new GameServer(options);
}

export type { SeatConfig };