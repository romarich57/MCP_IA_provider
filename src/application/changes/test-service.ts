import { AppError } from '../../domain/model/app-error.ts';
import type { TestResult } from '../../domain/model/agent-session.ts';
import { redact } from '../../domain/model/redact.ts';
import type { IClock, IProcessManager } from '../../domain/ports/services.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { SettingsService } from '../settings/settings-service.ts';
import type { CommandApprovals } from './command-approvals.ts';
import { parseCommandLine } from './command-line.ts';

const MAX_OUTPUT = 12_000;

/** Exécute réellement une commande de test dans le worktree d'un agent. */
export class TestService {
  constructor(
    private readonly store: AgentStore,
    private readonly processes: IProcessManager,
    private readonly approvals: CommandApprovals,
    private readonly settings: SettingsService,
    private readonly clock: IClock,
  ) {}

  assertApproved(repoPath: string, command: string): void {
    parseCommandLine(command);
    if (!this.approvals.isApproved(repoPath, command)) {
      throw new AppError('APPROVAL_REQUIRED', `La commande « ${command} » n'est pas encore autorisée pour ce dépôt`, {
        kind: 'command',
        command,
        repoPath,
      });
    }
  }

  async run(agentId: string, command: string, signal?: AbortSignal): Promise<TestResult> {
    const agent = this.store.get(agentId);
    this.assertApproved(agent.repoPath, command);
    if (agent.worktreeRemoved) throw new AppError('INVALID_STATE', 'Le worktree de cet agent a été supprimé');
    const [file, ...args] = parseCommandLine(command);
    const result = await this.processes.run({
      file,
      args,
      cwd: agent.cwd,
      timeoutMs: this.settings.get().testTimeoutMinutes * 60_000,
      env: { CI: '1' },
      ...(signal ? { signal } : {}),
    });
    const output = redact(`${result.stdout}\n${result.stderr}`.trim()).slice(-MAX_OUTPUT);
    const test: TestResult = {
      command,
      passed: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      output: result.timedOut ? `${output}\n[Arrêté : durée maximale atteinte]` : output,
      commit: agent.headCommit,
      at: this.clock.now(),
    };
    this.store.patch(agentId, { lastTest: test });
    return test;
  }
}
