import type { AgentMessage } from '../../domain/model/agent-message.ts';
import type { AgentSession, AgentTarget } from '../../domain/model/agent-session.ts';
import { AppError } from '../../domain/model/app-error.ts';
import { newId } from '../../domain/model/ids.ts';
import type { ITransactionRunner } from '../../domain/ports/repositories.ts';
import type { IProviderRegistry } from '../../domain/ports/provider.ts';
import type { IClock } from '../../domain/ports/services.ts';
import type { IWorktreeManager, WorktreeInfo } from '../../domain/ports/worktree-manager.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { AgentRunner } from '../sessions/agent-runner.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { Profile } from '../settings/settings.ts';
import type { SettingsService } from '../settings/settings-service.ts';
import type { ProviderMonitor } from './provider-monitor.ts';
import { buildReviewTask } from './review-task.ts';

export interface SpawnInput {
  profile: string;
  task: string;
  repoPath: string;
  provider?: string;
  model?: string;
  readOnly?: boolean;
  reviewOf?: string;
  senderId: string;
  workflowId?: string;
  /** Commit de départ, sinon le dernier commit du dépôt. */
  base?: string;
  idempotencyKey?: string;
}

export interface SpawnResult {
  agent: AgentSession;
  messageId: string;
  warnings: string[];
}

export class AgentService {
  constructor(
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly runner: AgentRunner,
    private readonly worktrees: IWorktreeManager,
    private readonly monitor: ProviderMonitor,
    private readonly providers: IProviderRegistry,
    private readonly settings: SettingsService,
    private readonly transactions: ITransactionRunner,
    private readonly clock: IClock,
  ) {}

  async spawn(input: SpawnInput): Promise<SpawnResult> {
    const { key, profile } = this.settings.profile(input.profile);
    const readOnly = profile.kind !== 'coder' || input.readOnly === true;
    const reviewed = input.reviewOf ? this.store.get(input.reviewOf) : null;
    const requested: AgentTarget | null = input.provider ? { provider: input.provider, model: input.model ?? null } : profile.primary;
    const target = await this.monitor.resolve(requested, reviewed?.provider ?? null);
    const { capabilities, displayName } = this.providers.get(target.provider);
    if (readOnly && !capabilities.supportsReadOnlyMode)
      throw new AppError('PERMISSION_DENIED', `${displayName} ne garantit pas la lecture seule`);

    const repoPath = await this.worktrees.resolveRepo(reviewed?.repoPath ?? input.repoPath);
    const base = input.base ?? (await this.worktrees.headCommit(repoPath));
    const warnings: string[] = [];
    if (!readOnly && !input.workflowId && (await this.worktrees.hasUncommittedChanges(repoPath))) {
      warnings.push('Le dépôt contient des modifications non enregistrées. L’agent part du dernier commit et ne les voit pas.');
    }
    const id = newId('agent');
    const task = reviewed ? await buildReviewTask(input.task, reviewed, this.worktrees) : input.task;
    const worktree = await this.openWorktree(repoPath, id, readOnly, base, reviewed);
    const agent = this.buildAgent(
      id,
      key,
      profile,
      input,
      { ...target, model: input.model ?? target.model },
      readOnly,
      repoPath,
      base,
      worktree,
    );
    const message = this.transactions.run(() => {
      this.store.insert(agent);
      return this.queue.send({
        senderId: input.senderId,
        recipientId: id,
        type: 'TASK',
        content: task,
        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      });
    });
    this.runner.pump();
    return { agent: this.store.get(id), messageId: message.id, warnings };
  }

  /** `interrupt` coupe le tour en cours au lieu d'attendre qu'il se termine. */
  async send(
    agentId: string,
    content: string,
    senderId: string,
    options: { correction?: boolean; interrupt?: boolean; idempotencyKey?: string } = {},
  ): Promise<AgentMessage> {
    const agent = this.store.get(agentId);
    if (agent.state === 'CANCELLED') throw new AppError('INVALID_STATE', 'Cet agent est annulé. Lances-en un nouveau.');
    if (agent.worktreeRemoved)
      throw new AppError('INVALID_STATE', 'Le worktree de cet agent a été supprimé après la fusion. Lance un nouvel agent.');
    const type = agent.pendingQuestion ? 'RESPONSE' : options.correction || agent.outcome ? 'CORRECTION' : 'TASK';
    const message = this.queue.send({
      senderId,
      recipientId: agentId,
      type,
      content,
      workflowId: agent.workflowId,
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    if (options.interrupt) await this.runner.stopTurn(agentId, 'redirect');
    this.runner.pump();
    return this.queue.find(message.id) ?? message;
  }

  async cancel(agentId: string): Promise<AgentSession> {
    const agent = this.store.get(agentId);
    if (agent.state === 'CANCELLED') return agent;
    if (this.runner.isActive(agentId)) await this.runner.stopTurn(agentId, 'cancel');
    if (this.store.get(agentId).state !== 'CANCELLED')
      this.store.transition(agentId, 'CANCELLED', { pendingQuestion: null, retryAt: null });
    this.queue.dropPending(agentId, 'Agent annulé');
    return this.store.get(agentId);
  }

  /** Le tour en cours se termine normalement ; les messages suivants attendent. */
  pause(agentId: string): AgentSession {
    return this.store.transition(agentId, this.runner.isActive(agentId) ? 'PAUSING' : 'PAUSED');
  }

  resume(agentId: string): AgentSession {
    const agent = this.store.get(agentId);
    if (agent.state === 'INTERRUPTED') this.runner.resumeInterrupted(agentId);
    else if (agent.state === 'PAUSED') {
      this.store.transition(agentId, this.queue.head(agentId) ? 'QUEUED' : agent.pendingQuestion ? 'WAITING_INPUT' : 'COMPLETED');
      this.runner.pump();
    } else throw new AppError('INVALID_STATE', `Cet agent n'est ni en pause ni interrompu (${agent.state})`);
    return this.store.get(agentId);
  }

  private async openWorktree(
    repo: string,
    id: string,
    readOnly: boolean,
    base: string,
    reviewed: AgentSession | null,
  ): Promise<WorktreeInfo | null> {
    if (reviewed) {
      const commit = reviewed.headCommit ?? reviewed.baseCommit;
      if (!commit) throw new AppError('INVALID_STATE', "L'agent à relire n'a pas de version enregistrée");
      return this.worktrees.createDetached(repo, id, commit);
    }
    if (readOnly) return null;
    const { maxWorktreesMb } = this.settings.get();
    if ((await this.worktrees.diskUsageMb()) > maxWorktreesMb) {
      throw new AppError('LIMIT_EXCEEDED', `Les worktrees dépassent ${maxWorktreesMb} Mo. Fusionne ou nettoie d'anciens agents.`);
    }
    return this.worktrees.create(repo, id, base);
  }

  private buildAgent(
    id: string,
    role: string,
    profile: Profile,
    input: SpawnInput,
    target: AgentTarget,
    readOnly: boolean,
    repoPath: string,
    base: string,
    worktree: WorktreeInfo | null,
  ): AgentSession {
    const now = this.clock.now();
    return {
      id,
      name: profile.label,
      role,
      kind: profile.kind,
      objective: input.task,
      instructions: profile.instructions,
      ...target,
      readOnly,
      allowCommands: profile.allowCommands && !readOnly,
      state: 'CREATED',
      nativeSessionId: null,
      fallbacks: input.provider ? [] : profile.fallback,
      workflowId: input.workflowId ?? null,
      repoPath,
      cwd: worktree?.path ?? repoPath,
      branch: worktree?.branch ?? null,
      baseCommit: worktree?.baseCommit ?? base,
      headCommit: worktree?.baseCommit ?? null,
      mergedCommit: null,
      worktreeRemoved: false,
      reviewOf: input.reviewOf ?? null,
      currentMessageId: null,
      pendingQuestion: null,
      outcome: null,
      lastError: null,
      lastTest: null,
      needsContext: false,
      retryAt: null,
      pid: null,
      turns: 0,
      createdAt: now,
      startedAt: null,
      lastActivityAt: now,
    };
  }
}
