import type { AgentSession } from '../../domain/model/agent-session.ts';
import { assertTransition, type AgentState } from '../../domain/model/agent-state.ts';
import { AppError } from '../../domain/model/app-error.ts';
import type { ISessionRepository } from '../../domain/ports/repositories.ts';
import type { IClock, IEventBus } from '../../domain/ports/services.ts';

type Patch = Partial<Omit<AgentSession, 'id' | 'state'>>;

/** Seul point d'écriture des agents : toute transition est vérifiée, enregistrée puis publiée. */
export class AgentStore {
  constructor(
    private readonly sessions: ISessionRepository,
    private readonly bus: IEventBus,
    private readonly clock: IClock,
  ) {}

  find(id: string): AgentSession | null {
    return this.sessions.find(id);
  }

  get(id: string): AgentSession {
    const agent = this.sessions.find(id);
    if (!agent) throw new AppError('NOT_FOUND', `Agent introuvable : ${id}`);
    return agent;
  }

  list(filter?: { states?: readonly AgentState[]; workflowId?: string }): AgentSession[] {
    return this.sessions.list(filter);
  }

  insert(agent: AgentSession): void {
    this.sessions.insert(agent);
    this.bus.publish({ type: 'agent.state', agentId: agent.id, state: agent.state });
  }

  patch(id: string, patch: Patch): AgentSession {
    const agent = { ...this.get(id), ...patch };
    this.sessions.save(agent);
    return agent;
  }

  transition(id: string, state: AgentState, patch: Patch = {}): AgentSession {
    const agent = this.get(id);
    if (agent.state === state) return this.patch(id, patch);
    assertTransition(agent.state, state);
    const next = { ...agent, ...patch, state, lastActivityAt: this.clock.now() };
    this.sessions.save(next);
    this.bus.publish({ type: 'agent.state', agentId: id, state });
    return next;
  }
}
