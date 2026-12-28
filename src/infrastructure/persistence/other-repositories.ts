import type { DomainEvent, StoredEvent } from '../../domain/model/domain-event.ts';
import type { WorkflowRun } from '../../domain/model/workflow-run.ts';
import type { IEventRepository, IKeyValueStore, IWorkflowRepository } from '../../domain/ports/repositories.ts';
import type { Database } from './database.ts';

export class SqliteWorkflowRepository implements IWorkflowRepository {
  constructor(private readonly db: Database) {}

  insert(run: WorkflowRun): void {
    this.db.sql
      .prepare('INSERT INTO workflows (id, state, created_at, data) VALUES (?, ?, ?, ?)')
      .run(run.id, run.state, run.createdAt, JSON.stringify(run));
  }

  save(run: WorkflowRun): void {
    this.db.sql.prepare('UPDATE workflows SET state = ?, data = ? WHERE id = ?').run(run.state, JSON.stringify(run), run.id);
  }

  find(id: string): WorkflowRun | null {
    const row = this.db.sql.prepare('SELECT data FROM workflows WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as WorkflowRun) : null;
  }

  list(): WorkflowRun[] {
    return this.db.sql
      .prepare('SELECT data FROM workflows ORDER BY created_at DESC, rowid DESC')
      .all()
      .map((row) => JSON.parse((row as { data: string }).data) as WorkflowRun);
  }
}

export class SqliteEventRepository implements IEventRepository {
  constructor(private readonly db: Database) {}

  append(event: DomainEvent, at: number): StoredEvent {
    const result = this.db.sql.prepare('INSERT INTO events (at, data) VALUES (?, ?)').run(at, JSON.stringify(event));
    return { ...event, seq: Number(result.lastInsertRowid), at };
  }

  since(seq: number, limit: number): StoredEvent[] {
    return this.db.sql
      .prepare('SELECT seq, at, data FROM events WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(seq, limit)
      .map((raw) => {
        const row = raw as { seq: number; at: number; data: string };
        return { ...(JSON.parse(row.data) as DomainEvent), seq: row.seq, at: row.at };
      });
  }

  prune(before: number): number {
    return Number(this.db.sql.prepare('DELETE FROM events WHERE at < ?').run(before).changes);
  }
}

export class SqliteKeyValueStore implements IKeyValueStore {
  constructor(private readonly db: Database) {}

  get(key: string): unknown {
    const row = this.db.sql.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as unknown) : undefined;
  }

  set(key: string, value: unknown): void {
    this.db.sql
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  delete(key: string): void {
    this.db.sql.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }
}
