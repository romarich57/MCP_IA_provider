import { AppError } from '../../domain/model/app-error.ts';
import type { StepState, WorkflowRun, WorkflowTask } from '../../domain/model/workflow-run.ts';
import type { PlannedTask } from '../../domain/model/turn-outcome.ts';
import type { IWorkflowRepository } from '../../domain/ports/repositories.ts';
import type { IClock, IEventBus } from '../../domain/ports/services.ts';
import { taskSteps, type WorkflowDefinition } from './definition.ts';

/** Chaque changement relit puis enregistre l'état : c'est aussi le point de reprise après un arrêt. */
export class WorkflowStore {
  constructor(
    private readonly runs: IWorkflowRepository,
    private readonly bus: IEventBus,
    private readonly clock: IClock,
  ) {}

  insert(run: WorkflowRun): void {
    this.runs.insert(run);
    this.publish(run);
  }

  list(): WorkflowRun[] {
    return this.runs.list();
  }

  get(id: string): WorkflowRun {
    const run = this.runs.find(id);
    if (!run) throw new AppError('NOT_FOUND', `Workflow introuvable : ${id}`);
    return run;
  }

  update(id: string, change: (run: WorkflowRun) => void): WorkflowRun {
    const run = this.get(id);
    change(run);
    run.updatedAt = this.clock.now();
    this.runs.save(run);
    this.publish(run);
    return run;
  }

  task(runId: string, taskId: string): WorkflowTask {
    return findTask(this.get(runId), taskId);
  }

  updateTask(runId: string, taskId: string, change: (task: WorkflowTask) => void): WorkflowTask {
    return findTask(
      this.update(runId, (run) => change(findTask(run, taskId))),
      taskId,
    );
  }

  private publish(run: WorkflowRun): void {
    this.bus.publish({ type: 'workflow', workflowId: run.id, state: run.state });
  }
}

function findTask(run: WorkflowRun, taskId: string): WorkflowTask {
  const task = run.tasks.find((item) => item.id === taskId);
  if (!task) throw new AppError('NOT_FOUND', `Tâche introuvable : ${taskId}`);
  return task;
}

export function newStep(): StepState {
  return { status: 'pending', attempts: 0, result: {}, error: null };
}

export function buildTasks(planned: readonly PlannedTask[], definition: WorkflowDefinition): WorkflowTask[] {
  const ids = new Set<string>();
  return planned.map((task) => {
    if (ids.has(task.id)) throw new AppError('INVALID_INPUT', `Deux tâches ont le même identifiant : ${task.id}`);
    for (const id of task.dependsOn) {
      if (!ids.has(id)) throw new AppError('INVALID_INPUT', `La tâche ${task.id} dépend de « ${id} », qui n'est pas une tâche précédente`);
    }
    ids.add(task.id);
    const steps = Object.fromEntries(taskSteps(definition).map((step) => [step.id, newStep()]));
    return {
      ...task,
      status: 'pending' as const,
      steps,
      round: 1,
      roundBase: 1,
      coderId: null,
      reviewerIds: [],
      issues: [],
      tested: false,
      approvedCommit: null,
    };
  });
}
