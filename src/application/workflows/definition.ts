import { parse } from 'yaml';
import { z } from 'zod';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import { conditionSteps } from './condition.ts';

const stepSchema = z.strictObject({
  id: z.string().regex(/^[a-z][\w-]{0,39}$/i),
  action: z.enum(['plan', 'execute', 'run-tests', 'review', 'correct', 'validate', 'merge']),
  role: z.string().max(60).optional(),
  dependsOn: z.array(z.string()).optional(),
  condition: z.string().max(500).optional(),
  readOnly: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
  /** Après cette étape, reprendre depuis l'étape indiquée. Nombre de tours borné par maxReviewRounds. */
  repeatFrom: z.string().optional(),
  command: z.string().max(1000).optional(),
  setup: z.string().max(1000).optional(),
  instructions: z.string().max(8000).optional(),
});
export type WorkflowStep = z.infer<typeof stepSchema>;

const definitionSchema = z.strictObject({
  name: z.string().min(1).max(80),
  version: z.literal(1),
  description: z.string().max(500).optional(),
  execution: z
    .strictObject({
      maxConcurrentAgents: z.number().int().min(1).max(20).optional(),
      maxReviewRounds: z.number().int().min(1).max(20).optional(),
      autoMerge: z.boolean().default(false),
      continueOnNonCriticalFailure: z.boolean().default(true),
      preserveFailedWorktrees: z.literal(true).default(true),
    })
    .prefault({}),
  steps: z.array(stepSchema).min(1).max(30),
});
export type WorkflowDefinition = z.infer<typeof definitionSchema>;

export function parseWorkflow(source: string): WorkflowDefinition {
  let raw: unknown;
  try {
    raw = parse(source, { maxAliasCount: 20 });
  } catch (error) {
    throw new AppError('INVALID_INPUT', `YAML illisible : ${errorMessage(error)}`);
  }
  const parsed = definitionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError('INVALID_INPUT', `Workflow invalide, ${issue?.path.join('.') || 'racine'} : ${issue?.message ?? ''}`);
  }
  checkReferences(parsed.data);
  return parsed.data;
}

/** Étapes répétées pour chaque tâche, avec leurs dépendances explicites. Par défaut, chaque étape suit la précédente. */
export function taskSteps(definition: WorkflowDefinition): (WorkflowStep & { dependsOn: string[] })[] {
  const steps = definition.steps.filter((step) => step.action !== 'plan');
  return steps.map((step, index) => {
    const previous = steps[index - 1];
    return {
      ...step,
      dependsOn: (step.dependsOn ?? (previous ? [previous.id] : [])).filter((id) => steps.some((other) => other.id === id)),
    };
  });
}

function checkReferences(definition: WorkflowDefinition): void {
  const ids = definition.steps.map((step) => step.id);
  const fail = (message: string): never => {
    throw new AppError('INVALID_INPUT', message);
  };
  if (new Set(ids).size !== ids.length) fail('Deux étapes ont le même identifiant');
  definition.steps.forEach((step, index) => {
    const earlier = ids.slice(0, index);
    // N'accepter que des étapes précédentes interdit aussi les cycles.
    for (const id of step.dependsOn ?? [])
      if (!earlier.includes(id)) fail(`L'étape ${step.id} dépend de « ${id} », qui n'est pas une étape précédente`);
    for (const id of step.condition ? conditionSteps(step.condition) : [])
      if (!earlier.includes(id)) fail(`La condition de ${step.id} cite « ${id} », qui n'est pas une étape précédente`);
    if (step.repeatFrom && !earlier.includes(step.repeatFrom)) fail(`repeatFrom de ${step.id} doit citer une étape précédente`);
    if (step.action === 'plan' && index > 0) fail('L’étape plan doit être la première');
  });
  const firstWork = definition.steps.find((step) => step.action !== 'plan');
  if (firstWork?.action !== 'execute') fail('La première étape de travail doit être « execute »');
  if (definition.steps.filter((step) => step.action === 'execute').length > 1) fail('Une seule étape « execute » est possible par tâche');
}
