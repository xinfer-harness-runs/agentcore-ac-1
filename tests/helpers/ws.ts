import { WebSocket } from 'ws';

export interface StateMessage {
  type: 'state';
  tableId: string;
  matchId: string;
  seat: number;
  hand: string[];
  phase: string;
  pending: number[];
  turn: number | null;
  levels: [string, string];
  handLevel: string | null;
  trick: { leader: number; top: { seat: number; cards: string[] } | null } | null;
  lastPlays: unknown[];
  finished: number[];
  cardsLeft: number[];
  winner: number | null;
  lastFinished: number[] | null;
  tribute: { givers: number[]; refused: boolean; exchanges: { from: number; to: number; card: string; returned: string | null }[] } | null;
  timeout: { seat: number; action: string } | null;
  timeLeft?: Record<string, number>;
  clockSeconds?: number;
  topInfo?: unknown;
  names?: string[];
  firstPlayDone?: boolean;
}

type Message = StateMessage | { type: string; [key: string]: unknown };

export class TestClient {
  readonly ws: WebSocket;
  private queue: Message[] = [];
  private waiters: { predicate: (m: Message) => boolean; resolve: (m: Message) => void }[] = [];
  private listeners: ((m: Message) => void)[] = [];
  private lastState: StateMessage | null = null;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Message;
      if (message.type === 'state') this.lastState = message as StateMessage;
      for (const listener of [...this.listeners]) listener(message);
      const waiter = this.waiters.find((w) => w.predicate(message));
      if (waiter) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      } else {
        this.queue.push(message);
      }
    });
  }

  static async connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
    const client = new TestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return client;
  }

  onState(listener: (state: StateMessage) => void): () => void {
    const wrapped = (message: Message): void => {
      if (message.type === 'state') listener(message as StateMessage);
    };
    this.listeners.push(wrapped);
    if (this.lastState) listener(this.lastState);
    return () => {
      const index = this.listeners.indexOf(wrapped);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  async next(predicate: (m: Message) => boolean = () => true, timeoutMs = 8000): Promise<Message> {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) return this.queue.splice(index, 1)[0];
    return new Promise<Message>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for message')), timeoutMs);
      this.waiters.push({
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  async nextState(timeoutMs = 8000): Promise<StateMessage> {
    return (await this.next((m) => m.type === 'state', timeoutMs)) as StateMessage;
  }

  async nextError(timeoutMs = 8000): Promise<{ type: 'error'; code: string; message: string }> {
    return (await this.next((m) => m.type === 'error', timeoutMs)) as { type: 'error'; code: string; message: string };
  }

  close(): void {
    this.ws.close();
  }
}