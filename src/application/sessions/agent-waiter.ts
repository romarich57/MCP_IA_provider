import type { AgentSession } from '../../domain/model/agent-session.ts';
import { SETTLED_STATES } from '../../domain/model/agent-state.ts';
import type { IEventBus } from '../../domain/ports/services.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { AgentRunner } from './agent-runner.ts';
import type { AgentStore } from './agent-store.ts';

export type AgentPredicate = (agent: AgentSession) => boolean;

/** Attente fondée sur les événements, sans interrogation périodique. */
export class AgentWaiter {
  constructor(
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly runner: AgentRunner,
    private readonly bus: IEventBus,
  ) {}

  /** Vrai si l'agent a un résultat, une question ou une erreur, et plus rien en attente. */
  isSettled(agent: AgentSession): boolean {
    if (!SETTLED_STATES.includes(agent.state)) return false;
    if (this.runner.isActive(agent.id) && agent.state !== 'WAITING_INPUT') return false;
    return agent.state === 'PAUSED' || agent.state === 'CANCELLED' || this.queue.head(agent.id) === null;
  }

  /** Renvoie les agents qui satisfont la condition, ou une liste vide à l'échéance ou en cas d'annulation. */
  waitForAny(
    agentIds: readonly string[],
    options: { timeoutMs?: number; signal?: AbortSignal; predicate?: AgentPredicate } = {},
  ): Promise<AgentSession[]> {
    const { timeoutMs, signal, predicate = () => true } = options;
    const matching = (): AgentSession[] =>
      agentIds.map((id) => this.store.get(id)).filter((agent) => this.isSettled(agent) && predicate(agent));
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener('abort', finish);
        try {
          resolve(matching());
        } catch (error) {
          reject(toError(error));
        }
      };
      const check = (): void => {
        if (!finished && matching().length > 0) finish();
      };
      const timer = timeoutMs === undefined ? null : setTimeout(finish, timeoutMs);
      const unsubscribe = this.bus.subscribe((event) => {
        // Différé : l'événement part juste avant que le tour quitte la liste des tours actifs.
        if ((event.type === 'agent.state' || event.type === 'message') && agentIds.includes(event.agentId)) setTimeout(check, 5);
      });
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
      else {
        try {
          check();
        } catch (error) {
          finished = true;
          unsubscribe();
          reject(toError(error));
        }
      }
    });
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
