export const MESSAGE_TYPES = [
  'TASK',
  'QUESTION',
  'RESPONSE',
  'PROGRESS',
  'REVIEW',
  'CORRECTION',
  'RESULT',
  'ERROR',
  'BLOCKED',
  'CANCELLED',
  'ACKNOWLEDGEMENT',
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export type MessageStatus = 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED' | 'DEAD_LETTER';

/** Participants qui ne sont pas des agents. */
export const HOST_ID = 'host';
export const USER_ID = 'user';
export const SYSTEM_ID = 'system';

export interface AgentMessage {
  id: string;
  workflowId: string | null;
  senderId: string;
  recipientId: string;
  correlationId: string;
  idempotencyKey: string;
  type: MessageType;
  content: string;
  createdAt: number;
  attempts: number;
  status: MessageStatus;
  nextAttemptAt: number;
  deliveredAt: number | null;
  error: string | null;
}

export type NewMessage = Pick<AgentMessage, 'senderId' | 'recipientId' | 'type' | 'content'> &
  Partial<Pick<AgentMessage, 'workflowId' | 'correlationId' | 'idempotencyKey'>>;
