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
import type { SeatConfig, Store, TableSettings } from './store.js';

export interface GameServerOptions {
  port?: number;
  testMode?: boolean;
  buildLabel?: string;
  store?: Store;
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
  port: number;
  private readonly httpServer = createHttpServer();
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly tables = new Map<string, Table>();
  private readonly tokens = new Map<string, TokenEntry>();
  private tableCounter = 0;
  private matchCounter = 0;
  private listening = false;

  constructor(options: GameServerOptions = {}) {
    this.port = options.port ?? 3000;
    this.testMode = options.testMode ?? process.env.TEST_MODE === '1';
    this.buildLabel = options.buildLabel ?? process.env.BUILD_LABEL ?? '';
    this.store = options.store ?? new MemoryStore();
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
    await new Promise<void>((resolve) => {
      this.httpServer.listen(this.port, '0.0.0.0', () => resolve());
    });
    const address = this.httpServer.address();
    if (address && typeof address === 'object') this.port = address.port;
    this.listening = true;
  }

  async close(): Promise<void> {
    for (const table of this.tables.values()) table.close();
    this.tables.clear();
    this.tokens.clear();
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    if (!this.listening) return;
    await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
    this.listening = false;
  }

  private newToken(): string {
    return `st_${randomBytes(18).toString('base64url')}`;
  }

  private createTable(options: {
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
  }): Table {
    const id = `t${++this.tableCounter}`;
    const matchId = `m${++this.matchCounter}`;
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
    });
    this.tables.set(id, table);
    void this.store.create({
      id,
      matchId,
      seats: seatConfigs,
      settings,
      match,
      test: options.test,
      nextDeck: null,
      firstLeader: options.firstLeader,
    });
    for (let seat = 0; seat < 4; seat++) {
      this.tokens.set(seatConfigs[seat].token, { table, seat });
    }
    if (options.autoStart) table.startFirstHand(options.deck, options.firstLeader);
    return table;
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
      const transport: SeatTransport = {
        send: (data) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(data);
        },
        close: (code, reason) => ws.close(code, reason),
      };
      ws.on('message', (data) => table.handleMessage(seat, data.toString()));
      ws.on('close', () => table.detach(seat, transport));
      ws.on('error', () => table.detach(seat, transport));
      table.attach(seat, transport);
    });
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (path === '/health' && request.method === 'GET') {
      json(response, 200, { ok: true });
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

    if (path === '/api/quick-table' && request.method === 'POST') {
      const body = (await readBody(request).catch(() => null)) as { displayName?: unknown } | null;
      if (!body || typeof body !== 'object') {
        json(response, 400, { error: 'bad request' });
        return;
      }
      const displayName =
        typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim().slice(0, 40) : 'Player';
      const table = this.createTable({
        seats: [
          { kind: 'open', name: displayName },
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

  private async handleTest(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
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
      const table = this.createTable({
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
        table.startNextHand();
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
      const config = `<script>window.__BUILD_LABEL__=${JSON.stringify(this.buildLabel)};</script>`;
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