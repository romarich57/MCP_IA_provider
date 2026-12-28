import { AppError } from './app-error.ts';

export const AGENT_STATES = [
  'CREATED',
  'QUEUED',
  'STARTING',
  'WORKING',
  'WAITING_INPUT',
  'WAITING_PROVIDER',
  'PAUSING',
  'PAUSED',
  'COMPLETED',
  'FAILED',
  'BLOCKED',
  'CANCELLING',
  'CANCELLED',
  'INTERRUPTED',
] as const;
export type AgentState = (typeof AGENT_STATES)[number];

/**
 * COMPLETED, FAILED, BLOCKED et INTERRUPTED restent ouverts : un nouveau message y rouvre
 * la session. Seul CANCELLED est définitif.
 */
const TRANSITIONS: Record<AgentState, readonly AgentState[]> = {
  CREATED: ['QUEUED', 'PAUSED', 'CANCELLED'],
  QUEUED: ['STARTING', 'PAUSED', 'CANCELLED', 'INTERRUPTED'],
  STARTING: ['WORKING', 'WAITING_PROVIDER', 'QUEUED', 'PAUSING', 'FAILED', 'CANCELLING', 'INTERRUPTED'],
  WORKING: ['WAITING_INPUT', 'WAITING_PROVIDER', 'QUEUED', 'PAUSING', 'COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLING', 'INTERRUPTED'],
  WAITING_INPUT: [
    'WORKING',
    'QUEUED',
    'PAUSING',
    'PAUSED',
    'FAILED',
    'WAITING_PROVIDER',
    'CANCELLING',
    'CANCELLED',
    'INTERRUPTED',
    'COMPLETED',
    'BLOCKED',
  ],
  WAITING_PROVIDER: ['QUEUED', 'PAUSED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  PAUSING: ['PAUSED', 'CANCELLING', 'FAILED', 'INTERRUPTED'],
  PAUSED: ['QUEUED', 'COMPLETED', 'WAITING_INPUT', 'CANCELLED', 'INTERRUPTED'],
  COMPLETED: ['QUEUED', 'PAUSED', 'CANCELLED'],
  FAILED: ['QUEUED', 'CANCELLED'],
  BLOCKED: ['QUEUED', 'PAUSED', 'CANCELLED'],
  CANCELLING: ['CANCELLED', 'INTERRUPTED'],
  CANCELLED: [],
  INTERRUPTED: ['QUEUED', 'CANCELLED', 'FAILED'],
};

export const ACTIVE_STATES: readonly AgentState[] = ['STARTING', 'WORKING', 'PAUSING', 'CANCELLING'];

/** États où l'hôte a quelque chose à lire ou à décider. */
export const SETTLED_STATES: readonly AgentState[] = [
  'WAITING_INPUT',
  'COMPLETED',
  'FAILED',
  'BLOCKED',
  'CANCELLED',
  'INTERRUPTED',
  'PAUSED',
];

export function canTransition(from: AgentState, to: AgentState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: AgentState, to: AgentState): void {
  if (!canTransition(from, to)) {
    throw new AppError('INVALID_STATE', `Transition d'agent interdite : ${from} → ${to}`);
  }
}
