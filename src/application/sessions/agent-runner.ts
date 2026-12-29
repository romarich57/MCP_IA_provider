import type { AgentMessage } from '../../domain/model/agent-message.ts';
import type { AgentSession } from '../../domain/model/agent-session.ts';
import { ACTIVE_STATES } from '../../domain/model/agent-state.ts';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import type { AgentProvider, IProviderRegistry } from '../../domain/ports/provider.ts';
import type { IClock, ILogger, IProcessManager } from '../../domain/ports/services.ts';
import type { IWorktreeManager } from '../../domain/ports/worktree-manager.ts';
import { buildPortableContext } from '../agents/portable-context.ts';
import { composePrompt } from '../agents/prompt-composer.ts';
import type { MessageQueue } from '../messaging/message-queue.ts';
import type { SettingsService } from '../settings/settings-service.ts';
import type { AgentStore } from './agent-store.ts';
import type { TurnConsumer } from './turn-consumer.ts';
import type { TurnFinisher } from './turn-finisher.ts';

type StopReason = 'cancel' | 'timeout' | 'shutdown' | 'redirect';

interface ActiveTurn {
  abort: AbortController;
  reason: StopReason | null;
  done: Promise<void>;
}

const MAX_TIMER_MS = 2 ** 31 - 1;
const RUNNABLE_BLOCKERS = new Set(['PAUSED', 'CANCELLED', 'PAUSING', 'CANCELLING']);

/** Transmet les messages en attente aux agents, un tour à la fois par agent. */
export class AgentRunner {
  private readonly active = new Map<string, ActiveTurn>();
  private wake: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(
    private readonly store: AgentStore,
    private readonly queue: MessageQueue,
    private readonly providers: IProviderRegistry,
    private readonly consumer: TurnConsumer,
    private readonly finisher: TurnFinisher,
    private readonly worktrees: IWorktreeManager,
    private readonly settings: SettingsService,
    private readonly processes: IProcessManager,
    private readonly clock: IClock,
    private readonly logger: ILogger,
  ) {}

  start(): void {
    this.stopped = false;
    this.pump();
  }

  isActive(agentId: string): boolean {
    return this.active.has(agentId);
  }

  pump(): void {
    if (this.stopped) return;
    let nextWake = Infinity;
    const now = this.clock.now();
    for (const recipientId of this.queue.recipientsWithPending()) {
      const agent = this.store.find(recipientId);
      const message = agent ? this.queue.head(agent.id) : null;
      if (!agent || message?.status !== 'PENDING') continue;
      if (this.active.has(agent.id)) {
        if (agent.pendingQuestion?.requestId && agent.state === 'WAITING_INPUT')
          void this.answer(agent, message, agent.pendingQuestion.requestId);
        continue;
      }
      if (RUNNABLE_BLOCKERS.has(agent.state)) continue;
      if (message.nextAttemptAt > now) {
        nextWake = Math.min(nextWake, message.nextAttemptAt);
        continue;
      }
      this.store.transition(agent.id, 'QUEUED', { retryAt: null });
      if (this.busyCount() < this.settings.get().maxConcurrentAgents) this.launch(agent.id, message);
    }
    this.scheduleWake(nextWake - now);
  }

  /** Arrête le tour en cours et attend la fin du processus. */
  async stopTurn(agentId: string, reason: 'cancel' | 'redirect'): Promise<void> {
    const turn = this.active.get(agentId);
    if (!turn) return;
    this.interrupt(turn, reason);
    await turn.done;
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.wake) clearTimeout(this.wake);
    const turns = [...this.active.values()];
    for (const turn of turns) this.interrupt(turn, 'shutdown');
    await Promise.all(turns.map((turn) => turn.done));
  }

  /**
   * Au démarrage : aucun tour ne peut être en cours dans ce daemon. Les moteurs laissés par un arrêt
   * brutal sont arrêtés avant toute reprise, pour ne jamais avoir deux processus dans un même worktree.
   */
  async recover(): Promise<string[]> {
    const interrupted: string[] = [];
    for (const agent of this.store.list({ states: [...ACTIVE_STATES, 'WAITING_INPUT'] })) {
      if (agent.state === 'WAITING_INPUT' && !agent.pendingQuestion?.requestId) continue;
      await this.reconcile(agent);
      await this.finisher.checkpoint(agent.id, 'Travail partiel avant une interruption');
      if (agent.state === 'CANCELLING') this.store.transition(agent.id, 'CANCELLED', { pid: null });
      else {
        this.store.transition(agent.id, 'INTERRUPTED', { pid: null, pendingQuestion: null });
        interrupted.push(agent.id);
      }
      const message = agent.currentMessageId ? this.queue.find(agent.currentMessageId) : null;
      if (message?.status === 'PROCESSING') this.queue.close(message.id, 'FAILED', 'Interrompu avant la confirmation du moteur');
    }
    return interrupted;
  }

  /** Reprend le message interrompu dans la même session, sans créer de seconde tâche. */
  resumeInterrupted(agentId: string): boolean {
    const agent = this.store.get(agentId);
    if (agent.state !== 'INTERRUPTED' || !agent.currentMessageId) return false;
    this.queue.reschedule(agent.currentMessageId, { at: this.clock.now(), error: null });
    this.pump();
    return true;
  }

  private busyCount(): number {
    return [...this.active.keys()].filter((id) => this.store.get(id).state !== 'WAITING_INPUT').length;
  }

  private launch(agentId: string, message: AgentMessage): void {
    const turn: ActiveTurn = { abort: new AbortController(), reason: null, done: Promise.resolve() };
    this.active.set(agentId, turn);
    this.store.transition(agentId, 'STARTING', { currentMessageId: message.id, pendingQuestion: null, startedAt: this.clock.now() });
    const begun = this.queue.begin(message.id);
    turn.done = this.execute(agentId, begun, turn)
      .catch((error: unknown) => this.logger.error('Fin de tour impossible', { agentId, error: errorMessage(error) }))
      .finally(() => {
        this.active.delete(agentId);
        this.pump();
      });
  }

  private async execute(agentId: string, message: AgentMessage, turn: ActiveTurn): Promise<void> {
    const { idleTimeoutMinutes, turnTimeoutMinutes } = this.settings.get();
    const limit = setTimeout(() => this.interrupt(turn, 'timeout'), turnTimeoutMinutes * 60_000);
    try {
      const agent = this.store.get(agentId);
      const stream = await this.openStream(agent, message, turn.abort.signal);
      const result = await this.consumer.consume(agentId, message, stream, idleTimeoutMinutes * 60_000, () =>
        this.interrupt(turn, 'timeout'),
      );
      if (turn.reason && turn.reason !== 'timeout') await this.afterStop(agentId, message, turn.reason);
      else if (turn.reason === 'timeout')
        await this.finisher.fail(agentId, message, { code: 'TIMEOUT', message: 'Le moteur est resté sans activité trop longtemps' });
      else if (result.type === 'completed') await this.finisher.complete(agentId, message, result.text);
      else await this.finisher.fail(agentId, message, result.error);
    } catch (error) {
      const known = error instanceof AppError && error.code === 'PROVIDER_UNAVAILABLE';
      await this.finisher.fail(agentId, message, { code: known ? 'PROCESS_CRASH' : 'UNKNOWN_ERROR', message: errorMessage(error) });
    } finally {
      clearTimeout(limit);
    }
  }

  private async openStream(
    agent: AgentSession,
    message: AgentMessage,
    signal: AbortSignal,
  ): Promise<ReturnType<AgentProvider['executor']['runTurn']>> {
    const provider = this.providers.get(agent.provider);
    if (agent.readOnly && !provider.capabilities.supportsReadOnlyMode) {
      throw new AppError('PERMISSION_DENIED', `${provider.displayName} ne garantit pas la lecture seule`);
    }
    const first = agent.nativeSessionId === null;
    let context: string | null = null;
    if (agent.needsContext) {
      const diff = agent.branch && agent.baseCommit ? await this.worktrees.diff(agent.cwd, agent.baseCommit, { maxBytes: 1000 }) : null;
      context = buildPortableContext(agent, this.queue.list({ participantId: agent.id }), diff, message.id);
    }
    const continuation = !first && message.deliveredAt !== null;
    const prompt = composePrompt({ agent, message, first: first || (continuation && agent.turns === 0), continuation, context });
    return provider.executor.runTurn({
      agentId: agent.id,
      nativeSessionId: agent.nativeSessionId,
      prompt,
      cwd: agent.cwd,
      model: agent.model,
      readOnly: agent.readOnly,
      allowCommands: agent.allowCommands,
      signal,
    });
  }

  private async afterStop(agentId: string, message: AgentMessage, reason: Exclude<StopReason, 'timeout'>): Promise<void> {
    await this.finisher.checkpoint(agentId, 'Travail partiel avant un arrêt');
    if (reason === 'cancel') {
      this.queue.close(message.id, 'FAILED', 'Annulé');
      this.store.transition(agentId, 'CANCELLING');
      this.store.transition(agentId, 'CANCELLED', { pid: null, pendingQuestion: null });
    } else if (reason === 'redirect') {
      this.queue.close(message.id, 'FAILED', 'Remplacé par une nouvelle consigne');
      this.store.transition(agentId, 'QUEUED', { pid: null, pendingQuestion: null });
    } else {
      this.store.transition(agentId, 'INTERRUPTED', { pid: null, pendingQuestion: null });
    }
  }

  private async answer(agent: AgentSession, message: AgentMessage, requestId: string): Promise<void> {
    const { interactive } = this.providers.get(agent.provider);
    if (!interactive) return;
    this.queue.begin(message.id);
    try {
      await interactive.answer(requestId, message.content, agent.cwd);
      this.queue.acknowledge(message.id);
      if (this.store.get(agent.id).state === 'WAITING_INPUT') this.store.transition(agent.id, 'WORKING', { pendingQuestion: null });
    } catch (error) {
      this.queue.reschedule(message.id, { at: this.clock.now() + 2000, error: errorMessage(error) });
      this.scheduleWake(2000);
    }
  }

  private interrupt(turn: ActiveTurn, reason: StopReason): void {
    turn.reason ??= reason;
    turn.abort.abort(new Error(reason));
  }

  private async reconcile(agent: AgentSession): Promise<void> {
    if (agent.pid !== null) await this.processes.killOrphan(agent.pid, agent.provider);
    const { sessions } = this.providers.get(agent.provider);
    if (!sessions || !agent.nativeSessionId) return;
    try {
      const status = await sessions.status(agent.nativeSessionId, agent.cwd);
      if (status === 'running') await sessions.abort(agent.nativeSessionId, agent.cwd);
      if (status === 'missing') this.store.patch(agent.id, { nativeSessionId: null, needsContext: true });
    } catch (error) {
      this.logger.warn('Session native non vérifiée', { agentId: agent.id, error: errorMessage(error) });
    }
  }

  private scheduleWake(delay: number): void {
    if (this.wake) clearTimeout(this.wake);
    this.wake = Number.isFinite(delay) ? setTimeout(() => this.pump(), Math.min(Math.max(delay, 0), MAX_TIMER_MS)) : null;
  }
}
