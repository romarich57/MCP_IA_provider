import type { AgentState } from './agent-state.ts';
import type { ProviderError } from './provider-error.ts';
import type { TurnOutcome } from './turn-outcome.ts';

export type AgentKind = 'coder' | 'reviewer' | 'planner';

export interface AgentTarget {
  provider: string;
  /** null : modèle par défaut du moteur. */
  model: string | null;
}

export interface PendingQuestion {
  text: string;
  options: string[];
  /** Présent si le moteur attend la réponse dans le tour en cours (OpenCode). */
  requestId: string | null;
  askedAt: number;
}

export interface TestResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  output: string;
  commit: string | null;
  at: number;
}

export interface AgentSession extends AgentTarget {
  id: string;
  name: string;
  role: string;
  kind: AgentKind;
  objective: string;
  instructions: string;
  readOnly: boolean;
  allowCommands: boolean;
  /** Preuve de l'application de la lecture seule : par le moteur, ou non garantie. */
  readOnlyGuaranteed: boolean;
  state: AgentState;
  nativeSessionId: string | null;
  fallbacks: AgentTarget[];
  workflowId: string | null;
  repoPath: string;
  /** Dossier de travail : le worktree si l'agent en a un. */
  cwd: string;
  branch: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  mergedCommit: string | null;
  worktreeRemoved: boolean;
  reviewOf: string | null;
  currentMessageId: string | null;
  pendingQuestion: PendingQuestion | null;
  outcome: TurnOutcome | null;
  lastError: ProviderError | null;
  lastTest: TestResult | null;
  /** Demande au prochain tour de reconstruire le contexte (changement de moteur). */
  needsContext: boolean;
  retryAt: number | null;
  pid: number | null;
  turns: number;
  createdAt: number;
  startedAt: number | null;
  lastActivityAt: number;
}
