import type { AgentMessage, NewMessage } from '../../domain/model/agent-message.ts';
import { HOST_ID } from '../../domain/model/agent-message.ts';
import { AppError } from '../../domain/model/app-error.ts';
import { newId } from '../../domain/model/ids.ts';
import type { IMessageRepository, MessageFilter } from '../../domain/ports/repositories.ts';
import type { IClock, IEventBus } from '../../domain/ports/services.ts';

export const MAX_MESSAGE_CHARS = 200_000;

/** File persistante. Un message est toujours enregistré avant d'être transmis. */
export class MessageQueue {
  constructor(
    private readonly messages: IMessageRepository,
    private readonly bus: IEventBus,
    private readonly clock: IClock,
  ) {}

  send(input: NewMessage): AgentMessage {
    if (input.content.length > MAX_MESSAGE_CHARS)
      throw new AppError('LIMIT_EXCEEDED', `Message trop long (maximum ${MAX_MESSAGE_CHARS} caractères)`);
    const id = newId('msg');
    const now = this.clock.now();
    const stored = this.messages.insert({
      id,
      workflowId: input.workflowId ?? null,
      senderId: input.senderId,
      recipientId: input.recipientId,
      correlationId: input.correlationId ?? id,
      idempotencyKey: input.idempotencyKey ?? id,
      type: input.type,
      content: input.content,
      createdAt: now,
      attempts: 0,
      status: 'PENDING',
      nextAttemptAt: now,
      deliveredAt: null,
      error: null,
    });
    if (stored.id === id) this.publish(stored);
    return stored;
  }

  find(id: string): AgentMessage | null {
    return this.messages.find(id);
  }

  findByKey(idempotencyKey: string): AgentMessage | null {
    return this.messages.findByKey(idempotencyKey);
  }

  list(filter: MessageFilter): AgentMessage[] {
    return this.messages.list(filter);
  }

  head(recipientId: string): AgentMessage | null {
    return this.messages.head(recipientId);
  }

  recipientsWithPending(): string[] {
    return this.messages.recipientsWithPending();
  }

  begin(id: string): AgentMessage {
    const message = this.require(id);
    return this.save({ ...message, status: 'PROCESSING', attempts: message.attempts + 1 });
  }

  /** Le destinataire a reçu le message. Cela ne dit pas que la tâche est finie. */
  acknowledge(id: string): void {
    const message = this.require(id);
    if (message.status !== 'DELIVERED')
      this.save({ ...message, status: 'DELIVERED', deliveredAt: message.deliveredAt ?? this.clock.now(), error: null });
  }

  reschedule(id: string, options: { at: number; error: string | null; resetAttempts?: boolean }): void {
    const message = this.require(id);
    this.save({
      ...message,
      status: 'PENDING',
      nextAttemptAt: options.at,
      error: options.error,
      attempts: options.resetAttempts ? 0 : message.attempts,
    });
  }

  close(id: string, status: 'FAILED' | 'DEAD_LETTER', error: string): void {
    this.save({ ...this.require(id), status, error });
  }

  /** Remet les messages destinés à l'hôte et les marque comme lus. */
  readHostInbox(limit: number): AgentMessage[] {
    const pending = this.messages.list({ recipientId: HOST_ID, statuses: ['PENDING'], limit });
    for (const message of pending) this.acknowledge(message.id);
    return pending;
  }

  dropPending(recipientId: string, reason: string): void {
    for (const message of this.messages.list({ recipientId, statuses: ['PENDING', 'PROCESSING'], limit: 1000 }))
      this.close(message.id, 'FAILED', reason);
  }

  private require(id: string): AgentMessage {
    const message = this.messages.find(id);
    if (!message) throw new AppError('NOT_FOUND', `Message introuvable : ${id}`);
    return message;
  }

  private save(message: AgentMessage): AgentMessage {
    this.messages.save(message);
    this.publish(message);
    return message;
  }

  private publish(message: AgentMessage): void {
    const agentId = [message.senderId, message.recipientId].find((id) => id.startsWith('agent-')) ?? '';
    this.bus.publish({ type: 'message', messageId: message.id, agentId, messageType: message.type, status: message.status });
  }
}
