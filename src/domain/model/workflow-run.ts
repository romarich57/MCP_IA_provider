import type { PlannedTask } from './turn-outcome.ts';

export type WorkflowState =
  | 'PENDING' | 'RUNNING' | 'PAUSED' | 'WAITING_APPROVAL' | 'COMPLETED' | 'COMPLETED_WITH_ISSUES' | 'FAILED'
  | 'CANCELLED';

export const FINAL_WORKFLOW_STATES: readonly WorkflowState[] = ['COMPLETED', 'COMPLETED_WITH_ISSUES', 'FAILED', 'CANCELLED'];

export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'waiting_approval';

export interface StepState {
  status: StepStatus;
  attempts: number;
  /** Données exposées aux conditions, par exemple `requiresChanges`. */
  result: Record<string, unknown>;
  error: string | null;
}

export type TaskStatus = 'pending' | 'running' | 'waiting_approval' | 'validated' | 'integrated' | 'blocked' | 'failed' | 'skipped';

export interface WorkflowTask extends PlannedTask {
  status: TaskStatus;
  steps: Record<string, StepState>;
  round: number;
  /** Premier tour compté dans la limite : une reprise manuelle redonne des tours. */
  roundBase: number;
  coderId: string | null;
  reviewerIds: string[];
  issues: string[];
  /** true seulement si des tests ont vraiment tourné et réussi sur la version validée. */
  tested: boolean;
  /** Validation humaine donnée pour ce commit précis. */
  approvedCommit: string | null;
}

export interface WorkflowRun {
  id: string;
  name: string;
  objective: string;
  repoPath: string;
  baseCommit: string;
  definition: string;
  testCommand: string | null;
  setupCommand: string | null;
  state: WorkflowState;
  tasks: WorkflowTask[];
  plan: StepState | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}
