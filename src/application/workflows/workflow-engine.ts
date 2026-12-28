import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import { newId } from '../../domain/model/ids.ts';
import type { PlannedTask } from '../../domain/model/turn-outcome.ts';
import {
  FINAL_WORKFLOW_STATES,
  type TaskStatus,
  type WorkflowRun,
  type WorkflowState,
  type WorkflowTask,
} from '../../domain/model/workflow-run.ts';
import type { IClock, ILogger } from '../../domain/ports/services.ts';
import type { IWorktreeManager } from '../../domain/ports/worktree-manager.ts';
import type { AgentService } from '../agents/agent-service.ts';
import type { ChangeService, MergeApprovalSource } from '../changes/change-service.ts';
import type { TestService } from '../changes/test-service.ts';
import type { AgentRunner } from '../sessions/agent-runner.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { SettingsService } from '../settings/settings-service.ts';
import { StepSuspended, type AgentSteps } from './agent-steps.ts';
import type { IWorkflowCatalog } from './catalog.ts';
import { parseWorkflow, type WorkflowDefinition } from './definition.ts';
import type { TaskDriver } from './task-driver.ts';
import { buildTasks, newStep, type WorkflowStore } from './workflow-store.ts';

export interface StartWorkflowInput {
  workflow: string;
  objective: string;
  tasks: PlannedTask[];
  repoPath: string;
  testCommand: string | null;
  setupCommand: string | null;
}

const READY: readonly TaskStatus[] = ['validated', 'waiting_approval', 'integrated'];
const DEAD: readonly TaskStatus[] = ['blocked', 'failed', 'skipped'];

/** Exécute les workflows dans le daemon, indépendamment du harnais qui les a lancés. */
export class WorkflowEngine {
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();

  constructor(
    private readonly store: WorkflowStore,
    private readonly catalog: IWorkflowCatalog,
    private readonly driver: TaskDriver,
    private readonly steps: AgentSteps,
    private readonly agents: AgentStore,
    private readonly agentService: AgentService,
    private readonly runner: AgentRunner,
    private readonly tests: TestService,
    private readonly changes: ChangeService,
    private readonly worktrees: IWorktreeManager,
    private readonly settings: SettingsService,
    private readonly clock: IClock,
    private readonly logger: ILogger,
  ) {}

  async start(input: StartWorkflowInput): Promise<WorkflowRun> {
    const repoPath = await this.worktrees.resolveRepo(input.repoPath);
    const { definition, source } = this.catalog.get(input.workflow, repoPath);
    const commands = [input.testCommand, input.setupCommand, ...definition.steps.flatMap((step) => [step.command, step.setup])];
    for (const command of commands) if (command) this.tests.assertApproved(repoPath, command);
    const hasPlan = definition.steps[0]?.action === 'plan';
    const tasks =
      input.tasks.length > 0
        ? input.tasks
        : hasPlan
          ? []
          : [
              {
                id: 'task',
                title: input.objective.split('\n', 1)[0]?.slice(0, 120) ?? 'Tâche',
                description: input.objective,
                dependsOn: [],
              },
            ];
    const now = this.clock.now();
    const run: WorkflowRun = {
      id: newId('wf'),
      name: definition.name,
      objective: input.objective,
      repoPath,
      baseCommit: await this.worktrees.headCommit(repoPath),
      definition: source,
      testCommand: input.testCommand,
      setupCommand: input.setupCommand,
      state: 'RUNNING',
      tasks: buildTasks(tasks, definition),
      plan: tasks.length === 0 ? newStep() : null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.insert(run);
    this.launch(run.id);
    return run;
  }

  /** Au démarrage du daemon : reprend les workflows là où ils s'étaient arrêtés. */
  recover(): number {
    const running = this.store.list().filter((run) => run.state === 'RUNNING' || run.state === 'PENDING');
    for (const run of running) this.restart(run.id);
    return running.length;
  }

  pause(id: string): WorkflowRun {
    this.requireState(id, ['RUNNING']);
    return this.store.update(id, (run) => (run.state = 'PAUSED'));
  }

  resume(id: string): WorkflowRun {
    this.requireState(id, ['PAUSED', 'FAILED', 'COMPLETED_WITH_ISSUES']);
    this.store.update(id, (run) => {
      run.state = 'RUNNING';
      run.error = null;
      if (run.plan?.status === 'failed') run.plan = newStep();
      for (const task of run.tasks) if (DEAD.includes(task.status)) reopen(task);
    });
    if (!this.active.has(id)) this.restart(id);
    return this.store.get(id);
  }

  async cancel(id: string): Promise<WorkflowRun> {
    const run = this.store.get(id);
    if (FINAL_WORKFLOW_STATES.includes(run.state)) return run;
    this.store.update(id, (item) => (item.state = 'CANCELLED'));
    const current = this.active.get(id);
    current?.abort.abort();
    for (const agent of this.agents.list({ workflowId: id })) {
      if (this.runner.isActive(agent.id) || agent.state === 'QUEUED' || agent.state === 'WAITING_PROVIDER')
        await this.agentService.cancel(agent.id);
    }
    await current?.done;
    return this.store.get(id);
  }

  /** Accord humain pour fusionner une tâche, sur le commit que la personne a vu. */
  async approveMerge(id: string, taskId: string, expectedCommit: string, source: MergeApprovalSource): Promise<string> {
    const task = this.store.task(id, taskId);
    if (task.status !== 'waiting_approval' || !task.coderId)
      throw new AppError('INVALID_STATE', `La tâche ${taskId} n'attend pas de validation (${task.status})`);
    const result = await this.changes.merge({ agentId: task.coderId, expectedCommit, source });
    if (!result.merged) throw new AppError('CONFLICT', `Fusion impossible : ${result.reason}`, { conflicts: result.conflicts });
    this.store.updateTask(id, taskId, (item) => {
      item.status = 'integrated';
      item.approvedCommit = expectedCommit;
      for (const step of Object.values(item.steps))
        if (step.status === 'waiting_approval') Object.assign(step, { status: 'done', result: { commit: result.commit, merged: true } });
    });
    if (this.store.get(id).state === 'WAITING_APPROVAL') this.finish(id);
    return result.commit;
  }

  async shutdown(): Promise<void> {
    const runs = [...this.active.values()];
    for (const run of runs) run.abort.abort();
    await Promise.all(runs.map((run) => run.done));
  }

  private restart(id: string): void {
    this.store.update(id, (run) => {
      if (run.plan?.status === 'running') run.plan.status = 'pending';
      for (const task of run.tasks) {
        if (task.status === 'running') task.status = 'pending';
        // Les clés d'idempotence retrouvent l'agent déjà lancé : rien n'est créé en double.
        for (const step of Object.values(task.steps)) if (step.status === 'running') step.status = 'pending';
      }
    });
    for (const agent of this.agents.list({ workflowId: id, states: ['INTERRUPTED'] })) this.runner.resumeInterrupted(agent.id);
    this.launch(id);
  }

  private launch(id: string): void {
    const abort = new AbortController();
    const done = this.drive(id, abort.signal)
      .catch((error: unknown) => {
        if (error instanceof StepSuspended || abort.signal.aborted) return;
        this.logger.error('Workflow en échec', { id, error: errorMessage(error) });
        this.store.update(id, (run) => Object.assign(run, { state: 'FAILED', error: errorMessage(error) }));
      })
      .finally(() => {
        this.active.delete(id);
        // Repris pendant que la dernière étape se terminait.
        if (!abort.signal.aborted && this.store.get(id).state === 'RUNNING') this.restart(id);
      });
    this.active.set(id, { abort, done });
  }

  private async drive(id: string, signal: AbortSignal): Promise<void> {
    const run = this.store.get(id);
    const definition = parseWorkflow(run.definition);
    if (run.plan && run.plan.status !== 'done') await this.plan(run, definition, signal);
    const { maxConcurrentAgents, maxReviewRounds } = this.settings.get();
    const slots = Math.min(definition.execution.maxConcurrentAgents ?? maxConcurrentAgents, maxConcurrentAgents);
    const rounds = definition.execution.maxReviewRounds ?? maxReviewRounds;
    const running = new Map<string, Promise<void>>();
    while (!signal.aborted) {
      const current = this.store.get(id);
      if (current.state === 'RUNNING') this.skipOrphans(current, definition);
      for (const task of this.readyTasks(this.store.get(id))) {
        if (running.size >= slots || running.has(task.id)) continue;
        running.set(
          task.id,
          this.driver.drive(id, task.id, definition, rounds, signal).finally(() => running.delete(task.id)),
        );
      }
      if (running.size === 0) break;
      await Promise.race(running.values());
    }
    await Promise.all(running.values());
    if (!signal.aborted && this.store.get(id).state === 'RUNNING') this.finish(id);
  }

  private async plan(run: WorkflowRun, definition: WorkflowDefinition, signal: AbortSignal): Promise<void> {
    const step = definition.steps[0];
    this.store.update(run.id, (item) => (item.plan = { ...newStep(), status: 'running', attempts: (item.plan?.attempts ?? 0) + 1 }));
    try {
      const { outcome } = await this.steps.spawn(
        {
          profile: step?.role ?? 'planner',
          task: run.objective,
          repoPath: run.repoPath,
          workflowId: run.id,
          readOnly: true,
          idempotencyKey: `${run.id}:plan:${run.plan?.attempts ?? 0}`,
        },
        () => undefined,
        signal,
      );
      if (outcome.tasks.length === 0)
        throw new AppError('INVALID_STATE', `Le planificateur n'a renvoyé aucune tâche exploitable : ${outcome.summary.slice(0, 500)}`);
      const tasks = buildTasks(outcome.tasks, definition);
      this.store.update(run.id, (item) =>
        Object.assign(item, { tasks, plan: { ...newStep(), status: 'done', result: { count: tasks.length } } }),
      );
    } catch (error) {
      const suspended = error instanceof StepSuspended || signal.aborted;
      this.store.update(
        run.id,
        (item) =>
          (item.plan = {
            ...newStep(),
            attempts: item.plan?.attempts ?? 1,
            status: suspended ? 'pending' : 'failed',
            error: suspended ? null : errorMessage(error),
          }),
      );
      throw error;
    }
  }

  private readyTasks(run: WorkflowRun): WorkflowTask[] {
    if (run.state !== 'RUNNING') return [];
    return run.tasks.filter(
      (task) =>
        task.status === 'pending' &&
        task.dependsOn.every((id) => READY.includes(run.tasks.find((other) => other.id === id)?.status ?? 'failed')),
    );
  }

  /** Une tâche dont une dépendance est bloquée ne peut pas être faite proprement ; les autres continuent. */
  private skipOrphans(run: WorkflowRun, definition: WorkflowDefinition): void {
    const stopAll = !definition.execution.continueOnNonCriticalFailure && run.tasks.some((task) => DEAD.includes(task.status));
    for (const task of run.tasks) {
      if (task.status !== 'pending') continue;
      const blocker = this.store.get(run.id).tasks.find((other) => task.dependsOn.includes(other.id) && DEAD.includes(other.status));
      if (!blocker && !stopAll) continue;
      this.store.updateTask(run.id, task.id, (item) => {
        item.status = 'skipped';
        item.issues.push(blocker ? `Dépend de « ${blocker.title} », qui n'a pas abouti` : 'Arrêté après l’échec d’une autre tâche');
      });
    }
  }

  private finish(id: string): void {
    this.store.update(id, (run) => (run.state = finalState(run)));
  }

  private requireState(id: string, states: readonly WorkflowState[]): void {
    const { state } = this.store.get(id);
    if (!states.includes(state)) throw new AppError('INVALID_STATE', `Action impossible : le workflow est ${state}`);
  }
}

function reopen(task: WorkflowTask): void {
  task.status = 'pending';
  task.issues = [];
  // Un nouveau tour donne de nouvelles clés d'idempotence aux étapes rejouées.
  task.round++;
  task.roundBase = task.round;
  for (const step of Object.values(task.steps)) if (step.status === 'failed') Object.assign(step, newStep());
}

export function finalState(run: WorkflowRun): WorkflowState {
  if (run.tasks.some((task) => task.status === 'waiting_approval')) return 'WAITING_APPROVAL';
  if (run.tasks.every((task) => DEAD.includes(task.status))) return 'FAILED';
  return run.tasks.some((task) => DEAD.includes(task.status) || !task.tested) ? 'COMPLETED_WITH_ISSUES' : 'COMPLETED';
}
