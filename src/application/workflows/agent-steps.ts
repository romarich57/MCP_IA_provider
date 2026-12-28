import type { AgentSession } from '../../domain/model/agent-session.ts';
import { AppError } from '../../domain/model/app-error.ts';
import { SYSTEM_ID } from '../../domain/model/agent-message.ts';
import type { TurnOutcome } from '../../domain/model/turn-outcome.ts';
import type { AgentService, SpawnInput } from '../agents/agent-service.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { AgentWaiter } from '../sessions/agent-waiter.ts';

/** Arrêt du daemon ou pause : l'étape reste à reprendre, ce n'est pas un échec. */
export class StepSuspended extends Error {}

/** Lance un agent ou lui écrit pour le compte d'un workflow, sans jamais créer de doublon après une reprise. */
export class AgentSteps {
  constructor(
    private readonly agents: AgentService,
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly waiter: AgentWaiter,
  ) {}

  async spawn(
    input: Omit<SpawnInput, 'senderId'> & { idempotencyKey: string },
    onCreated: (agentId: string) => void,
    signal: AbortSignal,
  ): Promise<{ agent: AgentSession; outcome: TurnOutcome }> {
    const existing = this.queue.findByKey(input.idempotencyKey);
    const spawned = existing ? null : await this.agents.spawn({ ...input, senderId: SYSTEM_ID });
    const agentId = spawned?.agent.id ?? existing?.recipientId ?? '';
    onCreated(agentId);
    return this.settle(agentId, spawned?.messageId ?? existing?.id ?? '', signal);
  }

  async send(
    agentId: string,
    content: string,
    idempotencyKey: string,
    signal: AbortSignal,
  ): Promise<{ agent: AgentSession; outcome: TurnOutcome }> {
    const message =
      this.queue.findByKey(idempotencyKey) ?? (await this.agents.send(agentId, content, SYSTEM_ID, { correction: true, idempotencyKey }));
    return this.settle(agentId, message.id, signal);
  }

  /** Une question laisse l'étape en attente : l'hôte ou l'utilisateur y répond, puis le workflow continue. */
  private async settle(agentId: string, messageId: string, signal: AbortSignal): Promise<{ agent: AgentSession; outcome: TurnOutcome }> {
    const [agent] = await this.waiter.waitForAny([agentId], {
      signal,
      predicate: ({ state }) => state !== 'WAITING_INPUT' && state !== 'PAUSED' && state !== 'INTERRUPTED',
    });
    if (!agent || signal.aborted) throw new StepSuspended();
    if (agent.state === 'FAILED')
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        `${agent.name} a échoué : ${agent.lastError?.code ?? ''} ${agent.lastError?.message ?? ''}`.trim(),
      );
    if (agent.state === 'CANCELLED') throw new AppError('INVALID_STATE', `${agent.name} a été annulé`);
    if (!agent.outcome) throw new AppError('INVALID_STATE', `${agent.name} n'a donné aucun résultat pour ${messageId}`);
    if (agent.state === 'BLOCKED') throw new AppError('INVALID_STATE', `${agent.name} est bloqué : ${agent.outcome.summary}`);
    return { agent: this.store.get(agentId), outcome: agent.outcome };
  }
}
