import type { AgentState } from './agent-state.ts';
import type { MessageStatus, MessageType } from './agent-message.ts';
import type { WorkflowState } from './workflow-run.ts';

export type DomainEvent =
  | { type: 'agent.state'; agentId: string; state: AgentState }
  | { type: 'agent.progress'; agentId: string; text: string }
  | { type: 'message'; messageId: string; agentId: string; messageType: MessageType; status: MessageStatus }
  | { type: 'workflow'; workflowId: string; state: WorkflowState }
  | { type: 'settings' };

export type StoredEvent = DomainEvent & { seq: number; at: number };
