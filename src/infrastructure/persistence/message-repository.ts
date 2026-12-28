import type { AgentMessage, MessageStatus, MessageType } from '../../domain/model/agent-message.ts';
import type { IMessageRepository, MessageFilter } from '../../domain/ports/repositories.ts';
import type { Database } from './database.ts';

interface Row {
  id: string;
  idempotency_key: string;
  workflow_id: string | null;
  sender_id: string;
  recipient_id: string;
  correlation_id: string;
  type: string;
  content: string;
  created_at: number;
  attempts: number;
  status: string;
  next_attempt_at: number;
  delivered_at: number | null;
  error: string | null;
}

function toMessage(raw: unknown): AgentMessage {
  const row = raw as Row;
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    workflowId: row.workflow_id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    correlationId: row.correlation_id,
    type: row.type as MessageType,
    content: row.content,
    createdAt: row.created_at,
    attempts: row.attempts,
    status: row.status as MessageStatus,
    nextAttemptAt: row.next_attempt_at,
    deliveredAt: row.delivered_at,
    error: row.error,
  };
}

export class SqliteMessageRepository implements IMessageRepository {
  constructor(private readonly db: Database) {}

  insert(m: AgentMessage): AgentMessage {
    this.db.sql
      .prepare(
        `INSERT INTO messages (id, idempotency_key, workflow_id, sender_id, recipient_id, correlation_id, type,
           content, created_at, attempts, status, next_attempt_at, delivered_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`,
      )
      .run(
        m.id,
        m.idempotencyKey,
        m.workflowId,
        m.senderId,
        m.recipientId,
        m.correlationId,
        m.type,
        m.content,
        m.createdAt,
        m.attempts,
        m.status,
        m.nextAttemptAt,
        m.deliveredAt,
        m.error,
      );
    return toMessage(this.db.sql.prepare('SELECT * FROM messages WHERE idempotency_key = ?').get(m.idempotencyKey));
  }

  save(m: AgentMessage): void {
    this.db.sql
      .prepare('UPDATE messages SET attempts = ?, status = ?, next_attempt_at = ?, delivered_at = ?, error = ? WHERE id = ?')
      .run(m.attempts, m.status, m.nextAttemptAt, m.deliveredAt, m.error, m.id);
  }

  find(id: string): AgentMessage | null {
    const row = this.db.sql.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    return row ? toMessage(row) : null;
  }

  findByKey(idempotencyKey: string): AgentMessage | null {
    const row = this.db.sql.prepare('SELECT * FROM messages WHERE idempotency_key = ?').get(idempotencyKey);
    return row ? toMessage(row) : null;
  }

  list(filter: MessageFilter): AgentMessage[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (filter.participantId) {
      where.push('(sender_id = ? OR recipient_id = ?)');
      values.push(filter.participantId, filter.participantId);
    }
    if (filter.recipientId) {
      where.push('recipient_id = ?');
      values.push(filter.recipientId);
    }
    if (filter.workflowId) {
      where.push('workflow_id = ?');
      values.push(filter.workflowId);
    }
    if (filter.statuses) {
      where.push(`status IN (${filter.statuses.map(() => '?').join(',')})`);
      values.push(...filter.statuses);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    values.push(filter.limit ?? 100);
    return this.db.sql
      .prepare(`SELECT * FROM (SELECT * FROM messages ${clause} ORDER BY seq DESC LIMIT ?) ORDER BY seq`)
      .all(...values)
      .map(toMessage);
  }

  head(recipientId: string): AgentMessage | null {
    const row = this.db.sql
      .prepare("SELECT * FROM messages WHERE recipient_id = ? AND status IN ('PENDING', 'PROCESSING') ORDER BY seq LIMIT 1")
      .get(recipientId);
    return row ? toMessage(row) : null;
  }

  recipientsWithPending(): string[] {
    return this.db.sql
      .prepare("SELECT recipient_id FROM messages WHERE status = 'PENDING' GROUP BY recipient_id ORDER BY MIN(seq)")
      .all()
      .map((row) => (row as { recipient_id: string }).recipient_id);
  }
}
