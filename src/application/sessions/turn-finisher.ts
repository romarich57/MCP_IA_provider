import type { AgentMessage, MessageType } from '../../domain/model/agent-message.ts';
import { HOST_ID } from '../../domain/model/agent-message.ts';
import type { AgentSession } from '../../domain/model/agent-session.ts';
import type { AgentState } from '../../domain/model/agent-state.ts';
import { errorMessage } from '../../domain/model/app-error.ts';
import { isWaitable, type ProviderError } from '../../domain/model/provider-error.ts';
import { parseResetTime } from '../../domain/model/reset-time.ts';
import { redact } from '../../domain/model/redact.ts';
import type { TurnOutcome } from '../../domain/model/turn-outcome.ts';
import type { IClock, ILogger } from '../../domain/ports/services.ts';
import type { IWorktreeManager } from '../../domain/ports/worktree-manager.ts';
import { decideFailure } from '../agents/failure-policy.ts';
import { parseOutcome } from '../agents/outcome-parser.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { SettingsService } from '../settings/settings-service.ts';
import type { AgentStore } from './agent-store.ts';

const NEXT_STATE: Record<TurnOutcome['status'], AgentState> = { done: 'COMPLETED', question: 'WAITING_INPUT', blocked: 'BLOCKED' };

/** Applique la fin d'un tour : point de contrôle Git, résultat, ou décision après un échec. */
export class TurnFinisher {
  constructor(
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly worktrees: IWorktreeManager,
    private readonly settings: SettingsService,
    private readonly clock: IClock,
    private readonly logger: ILogger,
  ) {}

  async complete(agentId: string, message: AgentMessage, text: string): Promise<void> {
    const outcome = parseOutcome(redact(text), message.id, this.clock.now());
    const violation = await this.checkReadOnly(this.store.get(agentId));
    if (violation) {
      await this.fail(agentId, message, { code: 'PERMISSION_DENIED', message: violation });
      return;
    }
    await this.checkpoint(agentId, outcome.summary);
    this.queue.acknowledge(message.id);
    const agent = this.store.get(agentId);
    const question =
      outcome.status === 'question'
        ? { text: outcome.question ?? outcome.summary, options: [], requestId: null, askedAt: this.clock.now() }
        : null;
    const state = agent.state === 'PAUSING' ? 'PAUSED' : NEXT_STATE[outcome.status];
    this.store.transition(agentId, state, {
      outcome: { ...outcome, commit: agent.headCommit },
      pendingQuestion: question,
      lastError: null,
      pid: null,
      turns: agent.turns + 1,
      retryAt: null,
    });
    this.report(agent, message, resultType(agent, outcome), question?.text ?? describe(outcome));
  }

  async fail(agentId: string, message: AgentMessage, failure: ProviderError): Promise<void> {
    const resetAt = failure.resetAt ?? (isWaitable(failure.code) ? parseResetTime(failure.message, this.clock.now()) : undefined);
    const error: ProviderError = resetAt === undefined ? failure : { ...failure, resetAt };
    // Le travail déjà fait est gardé, quel que soit le moteur qui reprendra.
    await this.checkpoint(agentId, 'Travail partiel avant une erreur');
    const agent = this.store.get(agentId);
    const settings = this.settings.get();
    const now = this.clock.now();
    const attempts = this.queue.find(message.id)?.attempts ?? message.attempts;
    const cleared = { lastError: { ...error, message: redact(error.message) }, pid: null, pendingQuestion: null };
    const decision = decideFailure({
      error,
      attempts,
      maxRetries: settings.maxRetries,
      fallbacks: agent.fallbacks,
      quotaRetryMs: settings.quotaRetryMinutes * 60_000,
      now,
    });
    this.logger.warn('Tour en échec', { agentId, code: error.code, decision: decision.action });
    if (decision.action === 'fail' || agent.state === 'PAUSING') {
      this.queue.close(message.id, 'DEAD_LETTER', error.message);
      this.store.transition(agentId, 'FAILED', cleared);
      this.report(agent, message, 'ERROR', `${error.code} : ${redact(error.message)}`);
      return;
    }
    const at = decision.action === 'retry' ? now + decision.delayMs : decision.action === 'wait' ? decision.until : now;
    this.queue.reschedule(message.id, { at, error: error.message, resetAttempts: decision.action !== 'retry' });
    const change =
      decision.action === 'fallback'
        ? {
            provider: decision.target.provider,
            model: decision.target.model,
            fallbacks: decision.remaining,
            nativeSessionId: null,
            needsContext: true,
          }
        : {};
    this.store.transition(agentId, 'WAITING_PROVIDER', { ...cleared, ...change, retryAt: at });
    if (decision.action === 'fallback')
      this.report(agent, message, 'PROGRESS', `${error.code} chez ${agent.provider} : reprise par ${decision.target.provider}`);
  }

  async checkpoint(agentId: string, summary: string): Promise<void> {
    const agent = this.store.get(agentId);
    if (!agent.branch || agent.worktreeRemoved) return;
    try {
      const title = summary.trim().split('\n', 1)[0]?.slice(0, 72) || 'Point de contrôle';
      const commit = await this.worktrees.checkpoint(agent.cwd, `${agent.name} : ${title}`);
      if (commit) this.store.patch(agentId, { headCommit: commit });
    } catch (error) {
      this.logger.error('Point de contrôle impossible', { agentId, error: errorMessage(error) });
    }
  }

  /** Vérifie après coup qu'un relecteur n'a rien modifié dans son propre worktree. */
  private async checkReadOnly(agent: AgentSession): Promise<string | null> {
    if (!agent.readOnly || agent.cwd === agent.repoPath) return null;
    return (await this.worktrees.hasUncommittedChanges(agent.cwd))
      ? 'Un agent en lecture seule a modifié des fichiers. Son résultat est rejeté.'
      : null;
  }

  private report(agent: AgentSession, message: AgentMessage, type: MessageType, content: string): void {
    this.queue.send({
      senderId: agent.id,
      recipientId: HOST_ID,
      type,
      content: content || '(aucun texte)',
      workflowId: agent.workflowId,
      correlationId: message.correlationId,
    });
  }
}

function resultType(agent: AgentSession, outcome: TurnOutcome): MessageType {
  if (outcome.status === 'question') return 'QUESTION';
  if (outcome.status === 'blocked') return 'BLOCKED';
  return agent.kind === 'reviewer' ? 'REVIEW' : 'RESULT';
}

export function describe(outcome: TurnOutcome): string {
  const issues = outcome.issues.map((issue) => {
    const where = issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ''})` : '';
    return `- [${issue.severity}] ${issue.description}${where}`;
  });
  return [outcome.summary, ...issues].join('\n').trim();
}
