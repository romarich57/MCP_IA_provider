import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { ITransactionRunner } from '../../domain/ports/repositories.ts';

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE agents (
     id TEXT PRIMARY KEY, state TEXT NOT NULL, workflow_id TEXT, created_at INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX agents_state ON agents(state);
   CREATE INDEX agents_workflow ON agents(workflow_id);
   CREATE TABLE messages (
     seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, idempotency_key TEXT NOT NULL UNIQUE,
     workflow_id TEXT, sender_id TEXT NOT NULL, recipient_id TEXT NOT NULL, correlation_id TEXT NOT NULL,
     type TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
     status TEXT NOT NULL, next_attempt_at INTEGER NOT NULL, delivered_at INTEGER, error TEXT);
   CREATE INDEX messages_queue ON messages(recipient_id, status, seq);
   CREATE TABLE workflows (
     id TEXT PRIMARY KEY, state TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
];

export class Database implements ITransactionRunner {
  readonly sql: DatabaseSync;
  private depth = 0;

  constructor(path: string) {
    this.sql = new DatabaseSync(path);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    if (path !== ':memory:' && process.platform !== 'win32') chmodSync(path, 0o600);
    this.migrate();
  }

  run<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.sql.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = work();
      this.sql.exec('COMMIT');
      return result;
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    this.sql.close();
  }

  private migrate(): void {
    const row = this.sql.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let version = row.user_version; version < MIGRATIONS.length; version++) {
      this.run(() => {
        this.sql.exec(MIGRATIONS[version] ?? '');
        this.sql.exec(`PRAGMA user_version = ${version + 1}`);
      });
    }
  }
}
