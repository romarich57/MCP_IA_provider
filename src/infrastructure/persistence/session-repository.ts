import type { AgentSession } from '../../domain/model/agent-session.ts';
import type { AgentState } from '../../domain/model/agent-state.ts';
import type { ISessionRepository } from '../../domain/ports/repositories.ts';
import type { Database } from './database.ts';

const parse = (row: unknown): AgentSession => JSON.parse((row as { data: string }).data) as AgentSession;

export class SqliteSessionRepository implements ISessionRepository {
  constructor(private readonly db: Database) {}

  insert(agent: AgentSession): void {
    this.db.sql
      .prepare('INSERT INTO agents (id, state, workflow_id, created_at, data) VALUES (?, ?, ?, ?, ?)')
      .run(agent.id, agent.state, agent.workflowId, agent.createdAt, JSON.stringify(agent));
  }

  save(agent: AgentSession): void {
    this.db.sql.prepare('UPDATE agents SET state = ?, data = ? WHERE id = ?').run(agent.state, JSON.stringify(agent), agent.id);
  }

  find(id: string): AgentSession | null {
    const row = this.db.sql.prepare('SELECT data FROM agents WHERE id = ?').get(id);
    return row ? parse(row) : null;
  }

  list(filter: { states?: readonly AgentState[]; workflowId?: string } = {}): AgentSession[] {
    const where: string[] = [];
    const values: string[] = [];
    if (filter.states) {
      where.push(`state IN (${filter.states.map(() => '?').join(',')})`);
      values.push(...filter.states);
    }
    if (filter.workflowId) {
      where.push('workflow_id = ?');
      values.push(filter.workflowId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.sql
      .prepare(`SELECT data FROM agents ${clause} ORDER BY created_at DESC, rowid DESC`)
      .all(...values)
      .map(parse);
  }
}
