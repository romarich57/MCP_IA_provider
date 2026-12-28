import type { AgentMessage } from '../../domain/model/agent-message.ts';
import { HOST_ID } from '../../domain/model/agent-message.ts';
import { errorMessage } from '../../domain/model/app-error.ts';
import { classifyProviderError, type ProviderError } from '../../domain/model/provider-error.ts';
import { redact } from '../../domain/model/redact.ts';
import type { AgentEvent, IAgentEventStream } from '../../domain/ports/provider.ts';
import type { IClock, IEventBus } from '../../domain/ports/services.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { AgentStore } from './agent-store.ts';

export type TurnResult = { type: 'completed'; text: string } | { type: 'failed'; error: ProviderError };

/** Lit le flux d'un moteur et met à jour l'agent. La fin de tour est traitée ailleurs. */
export class TurnConsumer {
  constructor(
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly bus: IEventBus,
    private readonly clock: IClock,
  ) {}

  /** `onTimeout` doit arrêter le moteur ; le flux se termine alors par une erreur. */
  async consume(
    agentId: string,
    message: AgentMessage,
    stream: IAgentEventStream,
    idleMs: number,
    onTimeout: () => void,
  ): Promise<TurnResult> {
    const watch: { timer: NodeJS.Timeout | null } = { timer: null };
    const arm = (): void => {
      if (watch.timer) clearTimeout(watch.timer);
      // Une question posée peut attendre la réponse aussi longtemps que nécessaire.
      watch.timer = this.store.get(agentId).state === 'WAITING_INPUT' ? null : setTimeout(onTimeout, idleMs);
    };
    try {
      arm();
      for await (const event of stream) {
        if (event.type === 'completed' || event.type === 'failed') return event;
        this.apply(agentId, message, event);
        arm();
      }
      return { type: 'failed', error: { code: 'PROCESS_CRASH', message: 'Le moteur s’est arrêté sans résultat' } };
    } catch (error) {
      return { type: 'failed', error: classifyProviderError(errorMessage(error)) };
    } finally {
      if (watch.timer) clearTimeout(watch.timer);
    }
  }

  private apply(agentId: string, message: AgentMessage, event: Exclude<AgentEvent, { type: 'completed' | 'failed' }>): void {
    const now = this.clock.now();
    switch (event.type) {
      case 'process':
        this.store.patch(agentId, { pid: event.pid });
        break;
      case 'session':
        this.store.patch(agentId, { nativeSessionId: event.nativeSessionId, needsContext: false });
        this.queue.acknowledge(message.id);
        if (this.store.get(agentId).state === 'STARTING') this.store.transition(agentId, 'WORKING');
        break;
      case 'progress':
        this.store.patch(agentId, { lastActivityAt: now });
        this.bus.publish({ type: 'agent.progress', agentId, text: redact(event.text) });
        break;
      case 'question': {
        const text = redact(event.text);
        const agent = this.store.transition(agentId, 'WAITING_INPUT', {
          pendingQuestion: { text, options: event.options, requestId: event.requestId, askedAt: now },
        });
        this.queue.send({
          senderId: agentId,
          recipientId: HOST_ID,
          type: 'QUESTION',
          content: text,
          workflowId: agent.workflowId,
          correlationId: message.correlationId,
          idempotencyKey: `question:${event.requestId}`,
        });
      }
    }
  }
}
