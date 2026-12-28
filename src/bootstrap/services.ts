import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentService } from '../application/agents/agent-service.ts';
import { ProviderMonitor } from '../application/agents/provider-monitor.ts';
import { ProgressLog } from '../application/api/progress-log.ts';
import { ChangeService } from '../application/changes/change-service.ts';
import { CommandApprovals } from '../application/changes/command-approvals.ts';
import { TestService } from '../application/changes/test-service.ts';
import { Housekeeping } from '../application/maintenance/housekeeping.ts';
import { MessageQueue } from '../application/messaging/message-queue.ts';
import { AgentRunner } from '../application/sessions/agent-runner.ts';
import { AgentStore } from '../application/sessions/agent-store.ts';
import { AgentWaiter } from '../application/sessions/agent-waiter.ts';
import { TurnConsumer } from '../application/sessions/turn-consumer.ts';
import { TurnFinisher } from '../application/sessions/turn-finisher.ts';
import { SettingsService } from '../application/settings/settings-service.ts';
import { AgentSteps } from '../application/workflows/agent-steps.ts';
import { StepHandlers } from '../application/workflows/step-handlers.ts';
import { TaskDriver } from '../application/workflows/task-driver.ts';
import { WorkflowEngine } from '../application/workflows/workflow-engine.ts';
import { WorkflowStore } from '../application/workflows/workflow-store.ts';
import type { AgentProvider } from '../domain/ports/provider.ts';
import type { IKeyValueStore } from '../domain/ports/repositories.ts';
import type { ILogger, IProcessManager } from '../domain/ports/services.ts';
import { PersistentEventBus } from '../infrastructure/event-bus.ts';
import { GitClient } from '../infrastructure/git/git-client.ts';
import { GitWorktreeManager } from '../infrastructure/git/worktree-manager.ts';
import { FileLogger } from '../infrastructure/logger.ts';
import { Database } from '../infrastructure/persistence/database.ts';
import { SqliteMessageRepository } from '../infrastructure/persistence/message-repository.ts';
import { SqliteEventRepository, SqliteKeyValueStore, SqliteWorkflowRepository } from '../infrastructure/persistence/other-repositories.ts';
import { SqliteSessionRepository } from '../infrastructure/persistence/session-repository.ts';
import { NodeProcessManager } from '../infrastructure/processes/process-manager.ts';
import { ClaudeProvider } from '../infrastructure/providers/claude/claude-provider.ts';
import { CodexProvider } from '../infrastructure/providers/codex/codex-provider.ts';
import { OpenCodeProvider } from '../infrastructure/providers/opencode/opencode-provider.ts';
import { OpenCodeServer } from '../infrastructure/providers/opencode/opencode-server.ts';
import { ProviderRegistry } from '../infrastructure/providers/registry.ts';
import { FileWorkflowCatalog } from '../infrastructure/workflows/file-catalog.ts';
import { LAUNCH_COMMAND } from './launch-command.ts';
import { VERSION } from './version.ts';

const BUILTIN_WORKFLOWS = fileURLToPath(new URL('../../workflows', import.meta.url));

interface ProviderDependencies {
  processes: IProcessManager;
  store: IKeyValueStore;
  settings: SettingsService;
  logger: ILogger;
}

/** Ajouter un moteur se fait ici, sans toucher à l'orchestration. */
export function defaultProviders({ processes, store, settings, logger }: ProviderDependencies): AgentProvider[] {
  const opencode = (): { executable: string; url: string | null } => settings.get().providers.opencode;
  return [
    new OpenCodeProvider(processes, new OpenCodeServer(processes, store, opencode, logger), opencode),
    new CodexProvider(processes, () => settings.get().providers.codex.executable),
    new ClaudeProvider(processes, () => settings.get().providers.claude.executable),
  ];
}

export interface ServiceOptions {
  dataDir: string;
  providers?: (dependencies: ProviderDependencies) => AgentProvider[];
}

/** Composition root : seul endroit où les implémentations concrètes sont choisies. */
export function createServices({ dataDir, providers = defaultProviders }: ServiceOptions) {
  const clock = { now: () => Date.now() };
  const logger = new FileLogger(join(dataDir, 'daemon.log'));
  const database = new Database(join(dataDir, 'orchestrator.db'));
  const events = new SqliteEventRepository(database);
  const store = new SqliteKeyValueStore(database);
  const bus = new PersistentEventBus(events, clock, logger);
  const settings = new SettingsService(store, bus);
  const processes = new NodeProcessManager();
  const worktrees = new GitWorktreeManager(new GitClient(processes), () => join(dataDir, 'worktrees'));
  const registry = new ProviderRegistry(providers({ processes, store, settings, logger }));

  const queue = new MessageQueue(new SqliteMessageRepository(database), bus, clock);
  const agentStore = new AgentStore(new SqliteSessionRepository(database), bus, clock);
  const consumer = new TurnConsumer(agentStore, queue, bus, clock);
  const finisher = new TurnFinisher(agentStore, queue, worktrees, settings, clock, logger);
  const runner = new AgentRunner(agentStore, queue, registry, consumer, finisher, worktrees, settings, processes, clock, logger);
  const waiter = new AgentWaiter(agentStore, queue, runner, bus);
  const monitor = new ProviderMonitor(registry, settings, clock);
  const agents = new AgentService(agentStore, queue, runner, worktrees, monitor, registry, settings, database, clock);

  const approvals = new CommandApprovals(store, clock);
  const tests = new TestService(agentStore, processes, approvals, settings, clock);
  const changes = new ChangeService(agentStore, runner, worktrees, settings, logger);
  const housekeeping = new Housekeeping(agentStore, changes, events, settings, clock);

  const catalog = new FileWorkflowCatalog(BUILTIN_WORKFLOWS);
  const workflowStore = new WorkflowStore(new SqliteWorkflowRepository(database), bus, clock);
  const steps = new AgentSteps(agents, agentStore, queue, waiter);
  const handlers = new StepHandlers(steps, workflowStore, agentStore, tests, changes, worktrees, settings);
  const driver = new TaskDriver(workflowStore, handlers, logger);
  const workflows = new WorkflowEngine(
    workflowStore,
    catalog,
    driver,
    steps,
    agentStore,
    agents,
    runner,
    tests,
    changes,
    worktrees,
    settings,
    clock,
    logger,
  );
  const info = {
    name: 'mcp-agent-orchestrator',
    version: VERSION,
    pid: process.pid,
    dataDir,
    node: process.version,
    launch: LAUNCH_COMMAND,
  };

  return {
    info,
    logger,
    database,
    events,
    bus,
    settings,
    processes,
    worktrees,
    registry,
    queue,
    agentStore,
    runner,
    waiter,
    monitor,
    agents,
    approvals,
    tests,
    changes,
    housekeeping,
    catalog,
    workflowStore,
    workflows,
    progress: new ProgressLog(bus),
    async start(): Promise<void> {
      const interrupted = await runner.recover();
      runner.start();
      const resumed = workflows.recover();
      if (interrupted.length > 0 || resumed > 0) logger.info('Reprise après un arrêt', { interrupted, workflows: resumed });
    },
    async stop(): Promise<void> {
      await workflows.shutdown();
      await runner.shutdown();
      await Promise.all(registry.list().map(async (provider) => provider.dispose?.()));
      await processes.killAll();
      database.close();
    },
  };
}

export type Services = ReturnType<typeof createServices>;
