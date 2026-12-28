import { z } from 'zod';

const agentId = z.string().regex(/^agent-[0-9a-f]{10}$/, 'Identifiant d’agent invalide');
const workflowId = z.string().regex(/^wf-[0-9a-f]{10}$/, 'Identifiant de workflow invalide');
const commit = z.string().regex(/^[0-9a-f]{40,64}$/, 'Commit complet attendu');
const text = z.string().trim().min(1).max(100_000);
const path = z.string().min(1).max(4096);
const command = z.string().trim().min(1).max(1000);
const taskId = z.string().regex(/^[\w-]{1,40}$/);

export const plannedTask = z.object({
  id: taskId,
  title: z.string().min(1).max(200),
  description: z.string().max(20_000).default(''),
  dependsOn: z.array(taskId).max(50).default([]),
});

/** Contrat unique, partagé par l'IPC, les outils MCP et le tableau de bord. */
export const schemas = {
  'agents.list': z.object({
    activeOnly: z.boolean().default(false),
    workflowId: workflowId.optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  'agents.spawn': z.object({
    profile: z.string().min(1).max(60).default('coder'),
    task: text,
    repoPath: path,
    provider: z.string().max(40).optional(),
    model: z.string().max(200).optional(),
    readOnly: z.boolean().optional(),
    reviewOf: agentId.optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  }),
  'agents.send': z.object({
    agentId,
    message: text,
    interrupt: z.boolean().default(false),
    idempotencyKey: z.string().min(1).max(200).optional(),
  }),
  'agents.status': z.object({ agentId }),
  'agents.wait': z.object({ agentIds: z.array(agentId).min(1).max(20), timeoutSeconds: z.number().min(0).max(300).default(45) }),
  'agents.cancel': z.object({ agentId }),
  'agents.pause': z.object({ agentId }),
  'agents.resume': z.object({ agentId }),
  'agents.diff': z.object({ agentId, file: path.optional(), maxBytes: z.number().int().min(0).max(1_000_000).default(60_000) }),
  'agents.merge': z.object({ agentId, expectedCommit: commit }),
  'agents.test': z.object({ agentId, command }),
  'messages.list': z.object({
    agentId: agentId.optional(),
    workflowId: workflowId.optional(),
    limit: z.number().int().min(1).max(200).default(30),
  }),
  'messages.inbox': z.object({ limit: z.number().int().min(1).max(100).default(30) }),
  'workflows.catalog': z.object({ repoPath: path.optional() }),
  'workflows.list': z.object({ limit: z.number().int().min(1).max(100).default(20) }),
  'workflows.start': z.object({
    workflow: z.string().min(1).max(80).default('full-cycle'),
    objective: text,
    tasks: z.array(plannedTask).max(50).default([]),
    repoPath: path,
    testCommand: command.nullable().default(null),
    setupCommand: command.nullable().default(null),
  }),
  'workflows.status': z.object({ workflowId, waitSeconds: z.number().min(0).max(300).default(0) }),
  'workflows.pause': z.object({ workflowId }),
  'workflows.resume': z.object({ workflowId }),
  'workflows.cancel': z.object({ workflowId }),
  'providers.list': z.object({ refresh: z.boolean().default(false) }),
  'settings.get': z.object({}),
  'settings.update': z.object({ patch: z.record(z.string(), z.unknown()) }),
  'commands.list': z.object({}),
  'commands.approve': z.object({ repoPath: path, command }),
  'commands.revoke': z.object({ repoPath: path, command }),
  'system.health': z.object({}),
  'system.nested': z.object({ ancestors: z.array(z.number().int().positive()).max(50) }),
} as const;

export type ApiMethod = keyof typeof schemas;
export type ApiInput<M extends ApiMethod> = z.input<(typeof schemas)[M]>;
export type ApiParams<M extends ApiMethod> = z.output<(typeof schemas)[M]>;

export function isApiMethod(value: string): value is ApiMethod {
  return Object.hasOwn(schemas, value);
}
