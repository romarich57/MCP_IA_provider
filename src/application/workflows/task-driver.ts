import { errorMessage } from '../../domain/model/app-error.ts';
import type { StepState, WorkflowTask } from '../../domain/model/workflow-run.ts';
import type { ILogger } from '../../domain/ports/services.ts';
import { StepSuspended } from './agent-steps.ts';
import { evaluateCondition } from './condition.ts';
import { taskSteps, type WorkflowDefinition, type WorkflowStep } from './definition.ts';
import type { StepHandlers } from './step-handlers.ts';
import { newStep, type WorkflowStore } from './workflow-store.ts';

type Step = WorkflowStep & { dependsOn: string[] };

const FINISHED: readonly StepState['status'][] = ['done', 'skipped'];

/** Fait avancer une tâche étape par étape, jusqu'à la validation, un blocage ou une suspension. */
export class TaskDriver {
  constructor(
    private readonly store: WorkflowStore,
    private readonly handlers: StepHandlers,
    private readonly logger: ILogger,
  ) {}

  async drive(runId: string, taskId: string, definition: WorkflowDefinition, maxRounds: number, signal: AbortSignal): Promise<void> {
    const steps = taskSteps(definition);
    this.store.updateTask(runId, taskId, (task) => (task.status = 'running'));
    while (!signal.aborted && this.store.get(runId).state === 'RUNNING') {
      const task = this.store.task(runId, taskId);
      const ready = steps.filter(
        (step) =>
          task.steps[step.id]?.status === 'pending' && step.dependsOn.every((id) => FINISHED.includes(task.steps[id]?.status ?? 'pending')),
      );
      if (ready.length === 0) return;
      const results = await Promise.all(ready.map((step) => this.runStep(runId, taskId, step, definition, maxRounds, signal)));
      if (results.includes(false)) return;
    }
  }

  /** Renvoie false si la tâche doit s'arrêter là. */
  private async runStep(
    runId: string,
    taskId: string,
    step: Step,
    definition: WorkflowDefinition,
    maxRounds: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    const task = this.store.task(runId, taskId);
    if (step.condition && !evaluateCondition(step.condition, scopeOf(task))) {
      this.setStep(runId, taskId, step.id, { status: 'skipped' });
      return true;
    }
    if (step.action === 'correct' && step.repeatFrom && task.round - task.roundBase + 1 >= maxRounds) {
      this.block(runId, taskId, step.id, [`Encore à corriger après ${maxRounds} relecture(s)`, ...reports(task, definition)]);
      return false;
    }
    this.store.updateTask(runId, taskId, (item) => {
      const state = (item.steps[step.id] ??= newStep());
      Object.assign(state, { status: 'running', attempts: state.attempts + 1, error: null });
    });
    try {
      const output = await this.handlers.run({
        run: this.store.get(runId),
        task: this.store.task(runId, taskId),
        step,
        definition,
        signal,
      });
      this.setStep(runId, taskId, step.id, output);
      return this.afterStep(runId, taskId, step, definition);
    } catch (error) {
      if (error instanceof StepSuspended || signal.aborted) {
        this.setStep(runId, taskId, step.id, { status: 'pending' });
        return false;
      }
      this.logger.warn('Étape en échec', { runId, taskId, step: step.id, error: errorMessage(error) });
      this.setStep(runId, taskId, step.id, { status: 'failed', error: errorMessage(error) });
      this.block(runId, taskId, step.id, [`${step.id} : ${errorMessage(error)}`]);
      return false;
    }
  }

  private afterStep(runId: string, taskId: string, step: Step, definition: WorkflowDefinition): boolean {
    const task = this.store.task(runId, taskId);
    const state = task.steps[step.id];
    if (state?.status === 'waiting_approval') {
      this.store.updateTask(runId, taskId, (item) => (item.status = 'waiting_approval'));
      return false;
    }
    if (step.action === 'run-tests' && state?.status === 'skipped') this.note(runId, taskId, 'Non testé : aucune commande de test');
    if (step.action === 'validate') {
      this.store.updateTask(runId, taskId, (item) => {
        item.tested = state?.result.tested === true;
        // Sans test réel, la tâche peut être proposée à la fusion mais n'est pas dite validée.
        if (item.tested) item.status = 'validated';
        item.issues = item.issues.filter((issue) => issue.startsWith('Non testé'));
      });
    }
    if (step.action === 'merge') this.store.updateTask(runId, taskId, (item) => (item.status = 'integrated'));
    if (step.repeatFrom) this.repeat(runId, taskId, step.repeatFrom, step.id, definition);
    return true;
  }

  /** Nouveau tour : les étapes entre `from` et `to` sont rejouées sur la nouvelle version. */
  private repeat(runId: string, taskId: string, from: string, to: string, definition: WorkflowDefinition): void {
    const ids = definition.steps.map((step) => step.id);
    const range = ids.slice(ids.indexOf(from), ids.indexOf(to) + 1);
    this.store.updateTask(runId, taskId, (task) => {
      task.issues = [...task.issues.filter((issue) => issue.startsWith('Non testé')), ...reports(task, definition)];
      task.round++;
      for (const id of range) task.steps[id] = newStep();
    });
  }

  private block(runId: string, taskId: string, stepId: string, issues: string[]): void {
    this.store.updateTask(runId, taskId, (task) => {
      task.status = 'blocked';
      task.issues = [...new Set([...task.issues, ...issues])];
      const state = task.steps[stepId];
      if (state && state.status !== 'failed') Object.assign(state, { status: 'failed', error: issues[0] ?? null });
    });
  }

  private note(runId: string, taskId: string, issue: string): void {
    this.store.updateTask(runId, taskId, (task) => {
      if (!task.issues.includes(issue)) task.issues.push(issue);
    });
  }

  private setStep(runId: string, taskId: string, stepId: string, change: Partial<StepState>): void {
    this.store.updateTask(runId, taskId, (task) => {
      task.steps[stepId] = { ...(task.steps[stepId] ?? newStep()), ...change };
    });
  }
}

function scopeOf(task: WorkflowTask): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(task.steps).map(([id, step]) => [id, { ...step.result, status: step.status }]));
}

function reports(task: WorkflowTask, definition: WorkflowDefinition): string[] {
  return definition.steps.flatMap((step) => {
    const result = task.steps[step.id]?.result ?? {};
    if (step.action === 'review' && result.requiresChanges === true) return [String(result.report).slice(0, 3000)];
    if (step.action === 'run-tests' && result.failed === true) return [`Tests en échec : ${String(result.output).slice(-1000)}`];
    return [];
  });
}
