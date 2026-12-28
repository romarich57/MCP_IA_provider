import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AppError } from '../../domain/model/app-error.ts';
import { schemas } from '../api/schemas.ts';
import { repoOf } from './agent-tools.ts';
import type { McpServerOptions } from './api-port.ts';
import { askUser, commandRequest } from './approval.ts';
import type { ToolRegistrar } from './server.ts';

const workflowId = schemas['workflows.pause'].shape.workflowId.describe('Workflow id returned by run_workflow');
const output = z.looseObject({ workflowId: z.string(), state: z.string() });

export function registerWorkflowTools(tool: ToolRegistrar, server: McpServer, api: McpServerOptions): void {
  /** Une commande inconnue demande l'accord de la personne, une fois par dépôt. */
  const withCommandApproval = async (action: () => Promise<unknown>, signal: AbortSignal, attempts = 3): Promise<unknown> => {
    try {
      return await action();
    } catch (error) {
      const request = commandRequest(error);
      if (!request || attempts === 0) throw error;
      const approval = await askUser(
        server,
        `Autoriser l'orchestrateur à exécuter cette commande dans ${request.repoPath} ?\n\n${request.command}`,
        'Autoriser',
        signal,
      );
      if (approval === 'approved') {
        await api.call('commands.approve', request, signal);
        return withCommandApproval(action, signal, attempts - 1);
      }
      if (approval === 'refused') throw new AppError('APPROVAL_REQUIRED', `L'utilisateur a refusé la commande « ${request.command} »`);
      throw new AppError(
        'APPROVAL_REQUIRED',
        `Demande à l'utilisateur d'autoriser cette commande dans le tableau de bord, ou de lancer : npx mcp-agent-orchestrator approve "${request.command.replaceAll('"', '\\"')}" --repo "${request.repoPath}"`,
      );
    }
  };

  const start = schemas['workflows.start'].shape;
  tool(
    'run_workflow',
    {
      title: 'Lancer un workflow',
      description:
        'Run a full loop in the background: plan, code, test, review, correct, validate. It continues even if this session closes. "full-cycle" plans first; "code-and-review" does one task. Give testCommand (for example "npm test"): without it, nothing is reported as tested. setupCommand (for example "npm ci") runs before tests, because a new worktree has no installed dependencies. Nothing is merged without the user.',
      inputSchema: {
        workflow: start.workflow,
        objective: start.objective,
        tasks: start.tasks,
        repoPath: z.string().optional().describe('Absolute path of the Git repository. Default: current project.'),
        testCommand: z.string().max(1000).optional(),
        setupCommand: z.string().max(1000).optional(),
      },
      outputSchema: output,
    },
    async (input, signal) =>
      withCommandApproval(
        () =>
          api.call(
            'workflows.start',
            {
              ...input,
              repoPath: repoOf(input.repoPath, api),
              testCommand: input.testCommand ?? null,
              setupCommand: input.setupCommand ?? null,
            },
            signal,
          ),
        signal,
      ),
  );
  tool(
    'get_workflow_status',
    {
      title: 'État d’un workflow',
      description:
        'State of each task and step, pending questions, unresolved issues. waitSeconds (max 45 advised) waits for a decision or the end. When a task is "waiting_approval", read get_diff of its coderId, ask the user, then call merge_agent.',
      inputSchema: schemas['workflows.status'].shape,
      outputSchema: output,
      readOnly: true,
    },
    async (input, signal) => api.call('workflows.status', input, signal),
  );
  tool(
    'pause_workflow',
    {
      title: 'Suspendre un workflow',
      description: 'Stop starting new steps. Steps already running finish normally.',
      inputSchema: { workflowId },
      outputSchema: output,
    },
    async (input, signal) => api.call('workflows.pause', input, signal),
  );
  tool(
    'resume_workflow',
    {
      title: 'Reprendre un workflow',
      description: 'Resume a paused workflow, or retry the blocked tasks of a finished one.',
      inputSchema: { workflowId },
      outputSchema: output,
    },
    async (input, signal) => api.call('workflows.resume', input, signal),
  );
  tool(
    'cancel_workflow',
    {
      title: 'Annuler un workflow',
      description: 'Stop a workflow and its agents. Branches and finished work are kept.',
      inputSchema: { workflowId },
      outputSchema: output,
      destructive: true,
    },
    async (input, signal) => api.call('workflows.cancel', input, signal),
  );
  tool(
    'run_tests',
    {
      title: 'Lancer les tests',
      description:
        'Really run a test command in the worktree of a coder and return its output. The user approves each new command once. No shell operators.',
      inputSchema: schemas['agents.test'].shape,
      outputSchema: z.looseObject({ passed: z.boolean() }),
    },
    async (input, signal) => withCommandApproval(() => api.call('agents.test', input, signal), signal),
  );
}
