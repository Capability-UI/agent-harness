import './sqlite-warning.js';
import {
  GRANTBOUND_SQLITE_SCHEMA,
  SqliteGrantboundPersistence,
  openNodeSqlite,
  subject as makeSubject,
  type Grantbound,
  type GrantboundPersistence,
  type Receipt,
  type ReceiptQuery,
  type ReceiptSink,
  type SqlClient,
} from '@grantbound/core';
import type { FileCheckpoint } from './checkpoints.js';
import { memoryResourceId, registerMemoryResource, registerSessionResource, sessionResourceId } from './resources.js';
import type { Workspace } from './workspace.js';

export const CODER_SUBJECT_ID = 'agent:coder';

const APP_SCHEMA = `
create table if not exists harness_memory (
  subject text not null,
  kind text not null,
  content text not null,
  updated_at text not null,
  primary key(subject, kind)
);
create table if not exists harness_sessions (
  subject text not null,
  run_id text not null,
  seq integer not null,
  event text not null,
  at text not null,
  primary key(subject, run_id, seq)
);
create table if not exists harness_checkpoints (
  id text primary key,
  receipt_id text,
  path text not null,
  existed integer not null,
  previous_content text,
  created_at text not null
);
create index if not exists harness_checkpoints_receipt on harness_checkpoints(receipt_id);
`;

export interface SessionSummary {
  subject: string;
  runId: string;
  eventCount: number;
  firstAt: string;
  lastAt: string;
}

export interface GrantboundStore {
  readonly client: SqlClient;
  readonly persistence: GrantboundPersistence;
  readonly receiptSink: ReceiptSink;
  readonly ready: Promise<void>;
  attachCup(grantbound: Grantbound): void;
  /** Raw storage reads used internally by Grantbound resource `read` handlers. */
  readProgressRaw(owner: string): Promise<string>;
  readMemoryJsonRaw(owner: string): Promise<unknown>;
  readSessionRaw(owner: string, runId: string): Promise<unknown[]>;
  /** Grantbound-governed reads (route through grantbound.read when Grantbound is attached). */
  readProgress(requester: string, owner: string): Promise<string>;
  appendProgress(subject: string, text: string): Promise<void>;
  readMemoryJson(requester: string, owner: string): Promise<unknown>;
  writeMemoryJson(subject: string, value: unknown): Promise<void>;
  appendSessionEvent(subject: string, runId: string, event: unknown): Promise<void>;
  readSession(requester: string, owner: string, runId: string): Promise<unknown[]>;
  listSessions(subject?: string): Promise<SessionSummary[]>;
  forkSession(owner: string, sourceRunId: string, newRunId: string): Promise<number>;
  saveCheckpoint(cp: FileCheckpoint): Promise<void>;
  bindCheckpointReceipt(requestId: string, receiptId: string): Promise<void>;
  getCheckpoint(receiptOrRequestId: string): Promise<FileCheckpoint | undefined>;
  close(): void;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** A ReceiptSink that durably persists each receipt through Grantbound persistence and
 * keeps an in-memory mirror so `all()`/`find()` stay synchronous. */
function createPersistentReceiptSink(persistence: GrantboundPersistence): {
  sink: ReceiptSink;
  hydrate(): Promise<void>;
} {
  const mirror: Receipt[] = [];
  const seen = new Set<string>();
  const sink: ReceiptSink = {
    async append(receipt: Receipt): Promise<void> {
      await persistence.appendReceipt(receipt);
      if (!seen.has(receipt.id)) {
        seen.add(receipt.id);
        mirror.push(receipt);
      }
    },
    all(): Receipt[] {
      return [...mirror];
    },
    find(query: ReceiptQuery): Receipt[] {
      return mirror.filter(receipt => {
        if (query.actorId !== undefined && receipt.actor.id !== query.actorId) return false;
        if (query.capability !== undefined && receipt.capability !== query.capability) return false;
        if (query.status !== undefined && receipt.status !== query.status) return false;
        if (query.requestId !== undefined && receipt.decision.requestId !== query.requestId) return false;
        return true;
      });
    },
  };
  const hydrate = async (): Promise<void> => {
    const existing = await persistence.receipts();
    for (const receipt of existing) {
      if (seen.has(receipt.id)) continue;
      seen.add(receipt.id);
      mirror.push(receipt);
    }
  };
  return { sink, hydrate };
}

/** Open (and lazily create) the harness Grantbound database at `.harness/grantbound.db`,
 * apply the Grantbound core schema plus the harness app schema, and return the store. */
export function openGrantboundStore(workspace: Workspace): GrantboundStore {
  const handle = openNodeSqlite(workspace.join('.harness', 'grantbound.db'));
  handle.exec(GRANTBOUND_SQLITE_SCHEMA);
  handle.exec(APP_SCHEMA);
  // Idempotently ensure v0.4 provenance/delegation columns exist on pre-existing DBs synchronously
  for (const ddl of [
    'alter table gb_receipts add column on_behalf_of text',
    'alter table gb_receipts add column delegation_chain text',
    'alter table gb_receipts add column approved_by text',
    'alter table gb_receipts add column taint text',
    'alter table gb_receipts add column reversible_by text',
    'alter table gb_delegation_grants add column parent_grant_id text',
    'alter table gb_delegation_grants add column max_depth integer not null default 0',
  ]) {
    try { handle.exec(ddl); } catch { /* column already exists */ }
  }
  const client = handle.client;
  const persistence = new SqliteGrantboundPersistence(client);
  const { sink, hydrate } = createPersistentReceiptSink(persistence);
  const ready = hydrate().catch(() => {});
  let attachedCup: Grantbound | undefined;

  async function readMemoryRow(subject: string, kind: string): Promise<string | undefined> {
    const { rows } = await client.query<{ content: string }>(
      'select content from harness_memory where subject = ? and kind = ? limit 1',
      [subject, kind],
    );
    return rows[0]?.content;
  }

  async function upsertMemoryRow(subject: string, kind: string, content: string): Promise<void> {
    await client.query(
      `insert into harness_memory(subject, kind, content, updated_at) values(?, ?, ?, ?)
       on conflict(subject, kind) do update set content = excluded.content, updated_at = excluded.updated_at`,
      [subject, kind, content, nowIso()],
    );
  }

  const store: GrantboundStore = {
    client,
    persistence,
    receiptSink: sink,
    ready,

    attachCup(grantbound: Grantbound): void {
      attachedCup = grantbound;
      registerMemoryResource(grantbound, store, CODER_SUBJECT_ID);
    },

    async readProgressRaw(owner: string): Promise<string> {
      return (await readMemoryRow(owner, 'progress')) ?? '';
    },

    async readMemoryJsonRaw(owner: string): Promise<unknown> {
      const raw = await readMemoryRow(owner, 'memory_json');
      if (raw === undefined) return undefined;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return { error: 'invalid_json' };
      }
    },

    async readSessionRaw(owner: string, runId: string): Promise<unknown[]> {
      const { rows } = await client.query<{ event: string }>(
        'select event from harness_sessions where subject = ? and run_id = ? order by seq asc',
        [owner, runId],
      );
      return rows.map(row => JSON.parse(row.event) as unknown);
    },

    async readProgress(requester: string, owner: string): Promise<string> {
      if (attachedCup) {
        const resId = memoryResourceId(owner);
        if (!attachedCup.getResource(resId)) registerMemoryResource(attachedCup, store, owner);
        const { items } = await attachedCup.read({
          subject: makeSubject(requester),
          resource: resId,
          purpose: 'memory_read',
          context: { channel: 'engine' },
        });
        const first = items[0] as { progress?: string } | undefined;
        return first?.progress ?? '';
      }
      if (requester !== owner && requester !== CODER_SUBJECT_ID) {
        throw new Error('GB_NOT_AUTHORIZED:NO_MATCHING_ALLOW');
      }
      return store.readProgressRaw(owner);
    },

    async appendProgress(subject: string, text: string): Promise<void> {
      const prev = (await readMemoryRow(subject, 'progress')) ?? '';
      const next = `${prev.trim()}\n\n${text.trim()}\n`.replace(/^\n+/, '');
      await upsertMemoryRow(subject, 'progress', next);
      if (attachedCup && !attachedCup.getResource(memoryResourceId(subject))) {
        registerMemoryResource(attachedCup, store, subject);
      }
    },

    async readMemoryJson(requester: string, owner: string): Promise<unknown> {
      if (attachedCup) {
        const resId = memoryResourceId(owner);
        if (!attachedCup.getResource(resId)) registerMemoryResource(attachedCup, store, owner);
        const { items } = await attachedCup.read({
          subject: makeSubject(requester),
          resource: resId,
          purpose: 'memory_read',
          context: { channel: 'engine' },
        });
        const first = items[0] as { memory?: unknown } | undefined;
        return first?.memory;
      }
      if (requester !== owner && requester !== CODER_SUBJECT_ID) {
        throw new Error('GB_NOT_AUTHORIZED:NO_MATCHING_ALLOW');
      }
      return store.readMemoryJsonRaw(owner);
    },

    async writeMemoryJson(subject: string, value: unknown): Promise<void> {
      await upsertMemoryRow(subject, 'memory_json', JSON.stringify(value ?? {}));
      if (attachedCup && !attachedCup.getResource(memoryResourceId(subject))) {
        registerMemoryResource(attachedCup, store, subject);
      }
    },

    async appendSessionEvent(subject: string, runId: string, event: unknown): Promise<void> {
      await client.query(
        `insert into harness_sessions(subject, run_id, seq, event, at)
         values(?, ?, coalesce((select max(seq) from harness_sessions where subject = ? and run_id = ?), 0) + 1, ?, ?)`,
        [subject, runId, subject, runId, JSON.stringify(event), nowIso()],
      );
      if (attachedCup && !attachedCup.getResource(sessionResourceId(subject, runId))) {
        registerSessionResource(attachedCup, store, subject, runId);
      }
    },

    async readSession(requester: string, owner: string, runId: string): Promise<unknown[]> {
      if (attachedCup) {
        const resId = sessionResourceId(owner, runId);
        if (!attachedCup.getResource(resId)) registerSessionResource(attachedCup, store, owner, runId);
        const { items } = await attachedCup.read({
          subject: makeSubject(requester),
          resource: resId,
          purpose: 'session_read',
          context: { channel: 'engine' },
        });
        const first = items[0] as { events?: unknown[] } | undefined;
        return first?.events ?? [];
      }
      if (requester !== owner && requester !== CODER_SUBJECT_ID) {
        throw new Error('GB_NOT_AUTHORIZED:NO_MATCHING_ALLOW');
      }
      return store.readSessionRaw(owner, runId);
    },

    async listSessions(subject?: string): Promise<SessionSummary[]> {
      const sql = subject
        ? 'select subject, run_id, count(*) as cnt, min(at) as first_at, max(at) as last_at from harness_sessions where subject = ? group by subject, run_id order by last_at desc'
        : 'select subject, run_id, count(*) as cnt, min(at) as first_at, max(at) as last_at from harness_sessions group by subject, run_id order by last_at desc';
      const { rows } = await client.query<{ subject: string; run_id: string; cnt: number | bigint; first_at: string; last_at: string }>(
        sql,
        subject ? [subject] : [],
      );
      return rows.map(row => ({
        subject: row.subject,
        runId: row.run_id,
        eventCount: Number(row.cnt),
        firstAt: row.first_at,
        lastAt: row.last_at,
      }));
    },

    async forkSession(owner: string, sourceRunId: string, newRunId: string): Promise<number> {
      const events = await store.readSessionRaw(owner, sourceRunId);
      for (const ev of events) {
        await store.appendSessionEvent(owner, newRunId, ev);
      }
      return events.length;
    },

    async saveCheckpoint(cp: FileCheckpoint): Promise<void> {
      await client.query(
        `insert into harness_checkpoints(id, receipt_id, path, existed, previous_content, created_at)
         values(?, ?, ?, ?, ?, ?)
         on conflict(id) do update set receipt_id = excluded.receipt_id, previous_content = excluded.previous_content`,
        [cp.id, cp.receiptId ?? null, cp.path, cp.existed ? 1 : 0, cp.previousContent ?? null, cp.createdAt],
      );
    },

    async bindCheckpointReceipt(requestId: string, receiptId: string): Promise<void> {
      await client.query('update harness_checkpoints set receipt_id = ? where id = ?', [receiptId, requestId]);
    },

    async getCheckpoint(receiptOrRequestId: string): Promise<FileCheckpoint | undefined> {
      const { rows } = await client.query<{ id: string; receipt_id: string | null; path: string; existed: number | bigint; previous_content: string | null; created_at: string }>(
        'select id, receipt_id, path, existed, previous_content, created_at from harness_checkpoints where receipt_id = ? or id = ? limit 1',
        [receiptOrRequestId, receiptOrRequestId],
      );
      const row = rows[0];
      if (!row) return undefined;
      return {
        id: row.id,
        receiptId: row.receipt_id ?? undefined,
        path: row.path,
        existed: Number(row.existed) === 1,
        previousContent: row.previous_content ?? undefined,
        createdAt: row.created_at,
      };
    },

    close(): void {
      handle.close();
    },
  };

  return store;
}
