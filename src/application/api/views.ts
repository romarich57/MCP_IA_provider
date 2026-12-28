import type { AgentMessage } from '../../domain/model/agent-message.ts';
import type { AgentSession } from '../../domain/model/agent-session.ts';
import type { WorkflowRun } from '../../domain/model/workflow-run.ts';

const MAX_TEXT = 4000;
const cut = (text: string, max = MAX_TEXT): string => (text.length > max ? `${text.slice(0, max)}… [coupé]` : text);

/** Vue courte d'un agent : elle doit rester lisible sans remplir le contexte du modèle principal. */
export function agentView(agent: AgentSession, progress: readonly string[] = []): Record<string, unknown> {
  const { outcome, lastTest, lastError, pendingQuestion } = agent;
  return {
    agentId: agent.id,
    name: agent.name,
    profile: agent.role,
    provider: agent.provider,
    model: agent.model,
    state: agent.state,
    readOnly: agent.readOnly,
    objective: cut(agent.objective, 300),
    turns: agent.turns,
    question: pendingQuestion ? { text: cut(pendingQuestion.text), options: pendingQuestion.options } : null,
    result: outcome
      ? {
          status: outcome.status,
          summary: cut(outcome.summary),
          requiresChanges: outcome.requiresChanges,
          issues: outcome.issues.slice(0, 30),
          tasks: outcome.tasks,
          structured: outcome.structured,
        }
      : null,
    error: lastError ? { code: lastError.code, message: cut(lastError.message, 600) } : null,
    test: lastTest ? { command: lastTest.command, passed: lastTest.passed, commit: lastTest.commit } : null,
    branch: agent.branch,
    baseCommit: agent.baseCommit,
    commit: agent.headCommit,
    hasChanges: agent.branch !== null && agent.headCommit !== agent.baseCommit,
    mergedCommit: agent.mergedCommit,
    workflowId: agent.workflowId,
    reviewOf: agent.reviewOf,
    retryAt: agent.retryAt,
    lastActivityAt: agent.lastActivityAt,
    recentActivity: progress.slice(-5),
  };
}

export function agentDetail(agent: AgentSession, progress: readonly string[]): Record<string, unknown> {
  return {
    ...agentView(agent, progress),
    objective: agent.objective,
    nativeSessionId: agent.nativeSessionId,
    repoPath: agent.repoPath,
    cwd: agent.cwd,
    worktreeRemoved: agent.worktreeRemoved,
    fallbacks: agent.fallbacks,
    createdAt: agent.createdAt,
    startedAt: agent.startedAt,
    lastTest: agent.lastTest,
    recentActivity: progress,
  };
}

export function messageView(message: AgentMessage): Record<string, unknown> {
  return {
    id: message.id,
    from: message.senderId,
    to: message.recipientId,
    type: message.type,
    content: cut(message.content, 8000),
    status: message.status,
    attempts: message.attempts,
    createdAt: message.createdAt,
    workflowId: message.workflowId,
    correlationId: message.correlationId,
    error: message.error,
  };
}

export function workflowView(run: WorkflowRun): Record<string, unknown> {
  return {
    workflowId: run.id,
    name: run.name,
    state: run.state,
    objective: cut(run.objective, 500),
    repoPath: run.repoPath,
    testCommand: run.testCommand,
    plan: run.plan ? { status: run.plan.status, error: run.plan.error } : null,
    error: run.error,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    tasks: run.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      tested: task.tested,
      round: task.round,
      dependsOn: task.dependsOn,
      coderId: task.coderId,
      reviewerIds: task.reviewerIds,
      issues: task.issues.map((issue) => cut(issue, 1500)),
      steps: Object.entries(task.steps).map(([id, step]) => ({
        id,
        status: step.status,
        error: step.error,
        commit: step.result.commit ?? null,
      })),
    })),
  };
}
