import type { AgentMessage, MessageStatus } from '../model/agent-message.ts';
import type { AgentSession } from '../model/agent-session.ts';
import type { AgentState } from '../model/agent-state.ts';
import type { DomainEvent, StoredEvent } from '../model/domain-event.ts';
import type { WorkflowRun } from '../model/workflow-run.ts';

export interface ISessionRepository {
  insert(agent: AgentSession): void;
  save(agent: AgentSession): void;
  find(id: string): AgentSession | null;
  list(filter?: { states?: readonly AgentState[]; workflowId?: string }): AgentSession[];
}

export interface MessageFilter {
  participantId?: string;
  recipientId?: string;
  workflowId?: string;
  statuses?: readonly MessageStatus[];
  limit?: number;
}

export interface IMessageRepository {
  /** Renvoie le message existant si la clé d'idempotence est déjà connue. */
  insert(message: AgentMessage): AgentMessage;
  save(message: AgentMessage): void;
  find(id: string): AgentMessage | null;
  findByKey(idempotencyKey: string): AgentMessage | null;
  list(filter: MessageFilter): AgentMessage[];
  /** Plus ancien message non terminé d'un destinataire : garantit l'ordre par session. */
  head(recipientId: string): AgentMessage | null;
  recipientsWithPending(): string[];
}

export interface IWorkflowRepository {
  insert(run: WorkflowRun): void;
  save(run: WorkflowRun): void;
  find(id: string): WorkflowRun | null;
  list(): WorkflowRun[];
}

export interface IEventRepository {
  append(event: DomainEvent, at: number): StoredEvent;
  since(seq: number, limit: number): StoredEvent[];
  prune(before: number): number;
}

export interface IKeyValueStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

export interface ITransactionRunner {
  run<T>(work: () => T): T;
}
