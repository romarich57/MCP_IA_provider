import { AppError } from '../../domain/model/app-error.ts';
import { HOST_ID, USER_ID } from '../../domain/model/agent-message.ts';
import { ACTIVE_STATES } from '../../domain/model/agent-state.ts';
import type { WorkflowRun } from '../../domain/model/workflow-run.ts';
import { agentDetail, agentView, messageView, workflowView } from '../../application/api/views.ts';
import type { Services } from '../../bootstrap/services.ts';
import { schemas, type ApiMethod, type ApiParams } from './schemas.ts';

/** Qui appelle : le modèle principal par MCP, ou la personne par le tableau de bord. */
export type Caller = 'host' | 'dashboard';

interface CallContext {
  caller: Caller;
  signal: AbortSignal;
}

type Handlers = { [M in ApiMethod]: (params: ApiParams<M>, context: CallContext) => unknown };

/** Point d'entrée unique vers l'application : valide les entrées, puis délègue. */
export class ApiDispatcher {
  private readonly handlers: Handlers;

  constructor(private readonly services: Services) {
    this.handlers = { ...this.agentHandlers(), ...this.workflowHandlers(), ...this.systemHandlers() };
  }

  async call(method: ApiMethod, input: unknown, context: CallContext): Promise<unknown> {
    const parsed = schemas[method].safeParse(input ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AppError('INVALID_INPUT', `${issue?.path.join('.') || 'entrée'} : ${issue?.message ?? 'invalide'}`);
    }
    const handler = this.handlers[method] as (params: unknown, context: CallContext) => unknown;
    return handler(parsed.data, context);
  }

  private agentHandlers(): Pick<Handlers, Extract<ApiMethod, `agents.${string}` | `messages.${string}`>> {
    const { agents, agentStore, waiter, changes, tests, queue, progress, workflows, workflowStore } = this.services;
    const view = (id: string): Record<string, unknown> => agentView(agentStore.get(id), progress.get(id));
    return {
      'agents.list': ({ activeOnly, workflowId, limit }) => {
        const states = activeOnly ? { states: [...ACTIVE_STATES, 'QUEUED', 'WAITING_INPUT', 'WAITING_PROVIDER'] as const } : {};
        return {
          agents: agentStore
            .list({ ...states, ...(workflowId ? { workflowId } : {}) })
            .slice(0, limit)
            .map((agent) => agentView(agent, progress.get(agent.id))),
        };
      },
      'agents.spawn': async ({ provider, model, readOnly, reviewOf, idempotencyKey, ...params }, { caller }) => {
        const existing = idempotencyKey ? queue.findByKey(idempotencyKey) : null;
        if (existing) return { ...view(existing.recipientId), warnings: ['Agent déjà lancé avec cette clé'] };
        const { agent, warnings } = await agents.spawn({
          ...params,
          senderId: senderOf(caller),
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(readOnly !== undefined ? { readOnly } : {}),
          ...(reviewOf ? { reviewOf } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        return { ...agentView(agent), warnings };
      },
      'agents.send': async ({ agentId, message, interrupt, idempotencyKey }, { caller }) => {
        const sent = await agents.send(agentId, message, senderOf(caller), { interrupt, ...(idempotencyKey ? { idempotencyKey } : {}) });
        return { messageId: sent.id, messageStatus: sent.status, ...view(agentId) };
      },
      'agents.status': ({ agentId }) => agentDetail(agentStore.get(agentId), progress.get(agentId)),
      'agents.wait': async ({ agentIds, timeoutSeconds }, { signal }) => {
        const settled = await waiter.waitForAny(agentIds, { timeoutMs: timeoutSeconds * 1000, signal });
        const ids = new Set(settled.map((agent) => agent.id));
        return { done: settled.length > 0, settled: [...ids], agents: agentIds.map(view) };
      },
      'agents.cancel': async ({ agentId }) => {
        await agents.cancel(agentId);
        return view(agentId);
      },
      'agents.pause': ({ agentId }) => agentView(agents.pause(agentId)),
      'agents.resume': ({ agentId }) => agentView(agents.resume(agentId)),
      'agents.diff': ({ agentId, file, maxBytes }) => changes.diff(agentId, { maxBytes, ...(file ? { file } : {}) }),
      'agents.merge': async ({ agentId, expectedCommit }, { caller }) => {
        const source = caller === 'host' ? 'chat' : 'dashboard';
        const { workflowId } = agentStore.get(agentId);
        const task = workflowId ? workflowStore.get(workflowId).tasks.find((item) => item.coderId === agentId) : undefined;
        if (!workflowId || !task) return changes.merge({ agentId, expectedCommit, source });
        // Passer par le workflow garde son état à jour.
        return { merged: true, commit: await workflows.approveMerge(workflowId, task.id, expectedCommit, source) };
      },
      'agents.test': ({ agentId, command }, { signal }) => tests.run(agentId, command, signal),
      'messages.list': ({ agentId, workflowId, limit }) => ({
        messages: queue
          .list({ limit, ...(agentId ? { participantId: agentId } : {}), ...(workflowId ? { workflowId } : {}) })
          .map(messageView),
      }),
      'messages.inbox': ({ limit }) => ({ messages: queue.readHostInbox(limit).map(messageView) }),
    };
  }

  private workflowHandlers(): Pick<Handlers, Extract<ApiMethod, `workflows.${string}`>> {
    const { workflows, workflowStore, catalog, worktrees } = this.services;
    return {
      'workflows.catalog': async ({ repoPath }) => ({
        workflows: catalog
          .list(repoPath ? await worktrees.resolveRepo(repoPath) : null)
          .map(({ name, description, origin, error }) => ({ name, description, origin, error })),
      }),
      'workflows.list': ({ limit }) => ({ workflows: workflowStore.list().slice(0, limit).map(workflowView) }),
      'workflows.start': async (params) => workflowView(await workflows.start(params)),
      'workflows.status': async ({ workflowId, waitSeconds }, { signal }) => {
        const run = await this.waitForWorkflow(workflowId, waitSeconds * 1000, signal);
        return { ...workflowView(run), questions: this.questionsOf(workflowId) };
      },
      'workflows.pause': ({ workflowId }) => workflowView(workflows.pause(workflowId)),
      'workflows.resume': ({ workflowId }) => workflowView(workflows.resume(workflowId)),
      'workflows.cancel': async ({ workflowId }) => workflowView(await workflows.cancel(workflowId)),
    };
  }

  private systemHandlers(): Pick<
    Handlers,
    Extract<ApiMethod, `providers.${string}` | `settings.${string}` | `commands.${string}` | `system.${string}`>
  > {
    const { monitor, settings, approvals, worktrees, processes, info } = this.services;
    return {
      'providers.list': async ({ refresh }) => ({ providers: await monitor.reports(refresh) }),
      'settings.get': () => settings.get(),
      'settings.update': ({ patch }) => settings.update(patch),
      'commands.list': () => ({ commands: approvals.list() }),
      'commands.approve': async ({ repoPath, command }) => {
        approvals.approve(await worktrees.resolveRepo(repoPath), command);
        return { commands: approvals.list() };
      },
      'commands.revoke': ({ repoPath, command }) => {
        approvals.revoke(repoPath, command);
        return { commands: approvals.list() };
      },
      'system.health': () => ({
        ...info,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1_048_576),
      }),
      'system.nested': ({ ancestors }) => {
        const managed = new Set(processes.managedPids());
        return { nested: ancestors.some((pid) => managed.has(pid)) };
      },
    };
  }

  private questionsOf(workflowId: string): unknown[] {
    return this.services.agentStore.list({ workflowId, states: ['WAITING_INPUT'] }).map((agent) => ({
      agentId: agent.id,
      name: agent.name,
      question: agent.pendingQuestion?.text ?? '',
      options: agent.pendingQuestion?.options ?? [],
    }));
  }

  /** Rend la main dès que le workflow demande une décision, se termine, ou à l'échéance. */
  private waitForWorkflow(id: string, timeoutMs: number, signal: AbortSignal): Promise<WorkflowRun> {
    const { workflowStore, bus } = this.services;
    const pending = (): boolean => workflowStore.get(id).state === 'RUNNING' && this.questionsOf(id).length === 0;
    if (timeoutMs === 0 || !pending()) return Promise.resolve(workflowStore.get(id));
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener('abort', finish);
        resolve(workflowStore.get(id));
      };
      const timer = setTimeout(finish, timeoutMs);
      const unsubscribe = bus.subscribe((event) => {
        if ((event.type === 'workflow' || event.type === 'agent.state') && !pending()) finish();
      });
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}

function senderOf(caller: Caller): string {
  return caller === 'host' ? HOST_ID : USER_ID;
}
