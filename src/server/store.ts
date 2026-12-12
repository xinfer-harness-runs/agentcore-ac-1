import type { CardCode, Rank } from '../rules/cards.js';
import { Match } from '../rules/match.js';

export type SeatKind = 'open' | 'bot' | 'model' | 'user';

export interface SeatConfig {
  kind: SeatKind;
  name: string;
  token: string;
  userId?: string;
}

export interface TableSettings {
  clockSeconds: number;
  botDelayMs: number;
  aiModel?: string;
}

export interface TableRecord {
  id: string;
  matchId: string;
  seats: SeatConfig[];
  settings: TableSettings;
  match: Match;
  test: boolean;
  nextDeck: CardCode[] | null;
  firstLeader?: number;
  private?: boolean;
  creatorId?: string;
  timeout?: { seat: number; action: string } | null;
}

/** All game state sits behind this interface (R14). Group 1 uses memory. */
export interface Store {
  create(record: TableRecord): Promise<void>;
  get(id: string): Promise<TableRecord | undefined>;
  list(): Promise<TableRecord[]>;
  delete(id: string): Promise<void>;
}

export class MemoryStore implements Store {
  private readonly records = new Map<string, TableRecord>();

  async create(record: TableRecord): Promise<void> {
    this.records.set(record.id, record);
  }

  async get(id: string): Promise<TableRecord | undefined> {
    return this.records.get(id);
  }

  async list(): Promise<TableRecord[]> {
    return [...this.records.values()];
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }
}

export function initialMatch(levels: [Rank, Rank], levelTeam: 0 | 1, firstLeader?: number): Match {
  return new Match({ levels, levelTeam, firstLeader });
}